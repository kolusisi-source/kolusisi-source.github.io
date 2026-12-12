import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';

import { loadConfig } from '../src/config.js';
import { createBridge } from '../src/bridge.js';
import { teamsHtmlToText, verifyTeamsSignature } from '../src/teams.js';
import { describeTelegramMessage } from '../src/telegram.js';

const SECRET = Buffer.from('super-secret-key').toString('base64');
const sign = (body, secret = SECRET) =>
  `HMAC ${createHmac('sha256', Buffer.from(secret, 'base64')).update(body).digest('base64')}`;

// One fake upstream stands in for both the Telegram Bot API and the Teams incoming webhook.
let upstream, upstreamUrl, bridge, bridgeUrl;
let telegramCalls, teamsPosts, pendingUpdates, failSendMessage;
const silentLog = { error() {} };

before(async () => {
  upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/teams-hook') {
      teamsPosts.push(body);
      res.end('{}');
    } else if (req.url.endsWith('/getUpdates')) {
      const result = pendingUpdates.splice(0);
      // Behave like long polling: hold the request briefly when idle.
      setTimeout(() => res.end(JSON.stringify({ ok: true, result })), result.length ? 0 : 50);
    } else if (req.url.endsWith('/sendMessage')) {
      telegramCalls.push(body);
      if (failSendMessage) {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' }));
      } else {
        res.end(JSON.stringify({ ok: true, result: { message_id: 1 } }));
      }
    } else {
      res.statusCode = 404;
      res.end('{"ok":false}');
    }
  });
  upstream.listen(0);
  await once(upstream, 'listening');
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

  const config = loadConfig({
    TELEGRAM_BOT_TOKEN: '123:abc',
    TELEGRAM_API_BASE: upstreamUrl,
    TELEGRAM_CHAT_ID: '-1001',
    TEAMS_INCOMING_WEBHOOK_URL: `${upstreamUrl}/teams-hook`,
    TEAMS_OUTGOING_SECRET: SECRET,
    ALLOW_INSECURE_WEBHOOK: '1',
    PORT: '0',
  });
  config.pollTimeoutSec = 0;
  bridge = createBridge(config, { log: silentLog });
  bridgeUrl = `http://127.0.0.1:${await bridge.start()}`;
});

after(async () => {
  await bridge.stop();
  upstream.closeAllConnections();
  upstream.close();
});

beforeEach(() => {
  telegramCalls = [];
  teamsPosts = [];
  pendingUpdates = [];
  failSendMessage = false;
});

async function waitFor(predicate, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function postTeams(activity, { auth, path = '/teams/default' } = {}) {
  const body = JSON.stringify(activity);
  return fetch(bridgeUrl + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: auth ?? sign(body) },
    body,
  });
}

test('Teams -> Telegram: signed message is relayed and acknowledged', async () => {
  const res = await postTeams({
    type: 'message',
    text: '<at>Bridge</at> 你好 &amp; <b>welcome</b><br>第二行',
    from: { name: '王小明' },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { type: 'message', text: '已轉發至 Telegram ✓' });
  assert.deepEqual(telegramCalls, [{ chat_id: '-1001', text: '王小明 · Teams\n你好 & welcome\n第二行' }]);
});

test('Teams -> Telegram: bad or missing signature is rejected', async () => {
  const wrong = await postTeams({ text: 'hi' }, { auth: sign('{"text":"other"}') });
  assert.equal(wrong.status, 401);
  const otherKey = await postTeams({ text: 'hi' }, { auth: sign('{"text":"hi"}', Buffer.from('nope').toString('base64')) });
  assert.equal(otherKey.status, 401);
  const none = await postTeams({ text: 'hi' }, { auth: 'Bearer x' });
  assert.equal(none.status, 401);
  assert.equal(telegramCalls.length, 0);
});

test('Teams -> Telegram: unknown bridge id is 404', async () => {
  const res = await postTeams({ text: 'hi' }, { path: '/teams/nope' });
  assert.equal(res.status, 404);
});

test('Teams -> Telegram: Telegram failure is reported back to Teams', async () => {
  failSendMessage = true;
  const res = await postTeams({ text: '<at>Bridge</at> hi', from: { name: 'A' } });
  assert.equal(res.status, 200);
  assert.match((await res.json()).text, /失敗/);
});

test('Telegram -> Teams: polled message is posted as an Adaptive Card', async () => {
  pendingUpdates.push({
    update_id: 10,
    message: { chat: { id: -1001 }, from: { first_name: 'Ann', last_name: 'Lee' }, text: 'hello teams' },
  });
  await waitFor(() => teamsPosts.length === 1);
  const card = teamsPosts[0].attachments[0];
  assert.equal(card.contentType, 'application/vnd.microsoft.card.adaptive');
  assert.deepEqual(card.content.body.map((b) => b.text), ['Ann Lee · Telegram', 'hello teams']);
});

test('Telegram -> Teams: other chats and bot messages are ignored', async () => {
  pendingUpdates.push(
    { update_id: 20, message: { chat: { id: 999 }, from: { first_name: 'X' }, text: 'wrong chat' } },
    { update_id: 21, message: { chat: { id: -1001 }, from: { first_name: 'B', is_bot: true }, text: 'bot' } },
    { update_id: 22, message: { chat: { id: -1001 }, from: { first_name: 'Ann' }, text: 'last' } },
  );
  await waitFor(() => teamsPosts.length === 1);
  assert.equal(teamsPosts[0].attachments[0].content.body[1].text, 'last');
});

test('Telegram: /chatid replies with the chat id from any chat', async () => {
  pendingUpdates.push({ update_id: 30, message: { chat: { id: 555 }, from: { first_name: 'X' }, text: '/chatid' } });
  await waitFor(() => telegramCalls.length === 1);
  assert.deepEqual(telegramCalls[0], { chat_id: '555', text: 'Chat ID: 555' });
  assert.equal(teamsPosts.length, 0);
});

test('healthz', async () => {
  const res = await fetch(`${bridgeUrl}/healthz`);
  assert.deepEqual(await res.json(), { ok: true, bridges: 1 });
});

test('teamsHtmlToText strips the mention, tags and entities', () => {
  assert.equal(teamsHtmlToText('<p><at>Bot</at>&nbsp;a &lt;b&gt; &#20320;&#x597D;</p><p>next</p>'), 'a <b> 你好\nnext');
  assert.equal(teamsHtmlToText(undefined), '');
});

test('verifyTeamsSignature handles malformed input', () => {
  assert.equal(verifyTeamsSignature(Buffer.from('x'), undefined, SECRET), false);
  assert.equal(verifyTeamsSignature(Buffer.from('x'), 'HMAC !!!', SECRET), false);
  assert.equal(verifyTeamsSignature(Buffer.from('x'), sign('x'), SECRET), true);
});

test('describeTelegramMessage labels attachments and skips service messages', () => {
  assert.deepEqual(
    describeTelegramMessage({ from: { username: 'ann' }, photo: [{}], caption: '看這個' }),
    { sender: 'ann', text: '[圖片] 看這個' },
  );
  assert.equal(describeTelegramMessage({ from: { first_name: 'A' }, new_chat_members: [{}] }), null);
});

test('loadConfig reports all problems', () => {
  assert.throws(() => loadConfig({}), /TELEGRAM_BOT_TOKEN is required[\s\S]*no bridge configured/);
  assert.throws(
    () => loadConfig({ TELEGRAM_BOT_TOKEN: 't', BRIDGES: '[{"id":"a b","telegramChatId":"1"}]' }),
    /id must match[\s\S]*teamsIncomingWebhookUrl and\/or teamsOutgoingSecret/,
  );
  const cfg = loadConfig({
    TELEGRAM_BOT_TOKEN: 't',
    BRIDGES: JSON.stringify([
      { id: 'a', telegramChatId: -5, teamsIncomingWebhookUrl: 'https://example.invalid/x' },
      { id: 'b', telegramChatId: '7', teamsOutgoingSecret: 's' },
    ]),
  });
  assert.deepEqual(cfg.bridges.map((b) => b.telegramChatId), ['-5', '7']);
});
