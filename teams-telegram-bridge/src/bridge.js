import { createServer } from 'node:http';
import { TelegramClient, describeTelegramMessage } from './telegram.js';
import { verifyTeamsSignature, teamsHtmlToText, postToTeams } from './teams.js';

const MAX_BODY_BYTES = 1024 * 1024;
// Teams drops an Outgoing Webhook call that is not answered within a few seconds.
const TEAMS_REPLY_BUDGET_MS = 4000;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

export function createBridge(config, { fetchImpl = fetch, log = console } = {}) {
  const telegram = new TelegramClient(config.telegramToken, { apiBase: config.telegramApiBase, fetchImpl });
  const byId = new Map(config.bridges.map((b) => [b.id, b]));
  const stopController = new AbortController();
  let pollPromise = null;

  // ---- Telegram -> Teams ----
  async function handleTelegramUpdate(update) {
    const msg = update.message;
    if (!msg?.chat) return;
    const chatId = String(msg.chat.id);

    // Setup helper: tells the user which chat id to put in the config.
    if (/^\/chatid(@\w+)?\s*$/.test(msg.text ?? '')) {
      await telegram.sendMessage(chatId, `Chat ID: ${chatId}`);
      return;
    }

    const targets = config.bridges.filter((b) => b.telegramChatId === chatId && b.teamsIncomingWebhookUrl);
    if (targets.length === 0) return;
    const described = describeTelegramMessage(msg);
    if (!described) return;

    await Promise.all(targets.map(async (b) => {
      try {
        await postToTeams(b.teamsIncomingWebhookUrl, described, fetchImpl);
      } catch (err) {
        log.error(`[${b.id}] Telegram -> Teams failed: ${err.message}`);
      }
    }));
  }

  async function pollLoop() {
    let offset;
    let backoffMs = 1000;
    while (!stopController.signal.aborted) {
      try {
        const updates = await telegram.getUpdates(offset, config.pollTimeoutSec ?? 30, stopController.signal);
        backoffMs = 1000;
        for (const update of updates) {
          offset = update.update_id + 1;
          try {
            await handleTelegramUpdate(update);
          } catch (err) {
            log.error(`Failed to handle Telegram update ${update.update_id}: ${err.message}`);
          }
        }
      } catch (err) {
        if (stopController.signal.aborted) break;
        const waitMs = err.retryAfter ? err.retryAfter * 1000 : backoffMs;
        log.error(`Telegram polling error: ${err.message} (retrying in ${Math.round(waitMs / 1000)}s)`);
        await new Promise((r) => {
          const t = setTimeout(r, waitMs);
          stopController.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
        });
        backoffMs = Math.min(backoffMs * 2, 30000);
      }
    }
  }

  // ---- Teams -> Telegram ----
  async function handleTeamsWebhook(req, res, bridge) {
    const raw = await readBody(req);
    if (!verifyTeamsSignature(raw, req.headers.authorization, bridge.teamsOutgoingSecret)) {
      sendJson(res, 401, { error: 'invalid signature' });
      return;
    }
    let activity;
    try {
      activity = JSON.parse(raw.toString('utf8'));
    } catch {
      sendJson(res, 400, { error: 'invalid JSON' });
      return;
    }

    const text = teamsHtmlToText(activity.text);
    const files = (activity.attachments ?? []).filter((a) => a.contentType !== 'text/html').length;
    const body = [text, files ? `[附件 ×${files}]` : ''].filter(Boolean).join(' ');
    if (!body) {
      sendJson(res, 200, { type: 'message', text: '沒有可轉發的內容。' });
      return;
    }
    const sender = activity.from?.name || 'Teams 使用者';

    try {
      await telegram.sendMessage(bridge.telegramChatId, `${sender} · Teams\n${body}`, { timeoutMs: TEAMS_REPLY_BUDGET_MS });
      sendJson(res, 200, { type: 'message', text: config.ackText });
    } catch (err) {
      log.error(`[${bridge.id}] Teams -> Telegram failed: ${err.message}`);
      sendJson(res, 200, { type: 'message', text: '⚠️ 轉發到 Telegram 失敗，請稍後再試。' });
    }
  }

  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/healthz') {
      sendJson(res, 200, { ok: true, bridges: config.bridges.length });
      return;
    }
    const match = /^\/teams\/([A-Za-z0-9_-]+)$/.exec(path);
    const bridge = match && byId.get(match[1]);
    if (req.method !== 'POST' || !bridge?.teamsOutgoingSecret) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    handleTeamsWebhook(req, res, bridge).catch((err) => {
      log.error(`Teams webhook error: ${err.message}`);
      if (!res.headersSent) sendJson(res, err.status ?? 500, { error: 'request failed' });
    });
  });

  return {
    server,
    handleTelegramUpdate,
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, resolve);
      });
      pollPromise = pollLoop();
      return server.address().port;
    },
    async stop() {
      stopController.abort();
      await new Promise((resolve) => server.close(resolve));
      await pollPromise;
    },
  };
}
