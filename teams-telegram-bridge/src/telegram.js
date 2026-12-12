const MAX_TELEGRAM_TEXT = 4096;

export class TelegramClient {
  constructor(token, { apiBase = 'https://api.telegram.org', fetchImpl = fetch } = {}) {
    this.url = `${apiBase}/bot${token}`;
    this.fetch = fetchImpl;
  }

  async call(method, params, { timeoutMs = 15000, signal } = {}) {
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (signal) signals.push(signal);
    const res = await this.fetch(`${this.url}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params ?? {}),
      signal: AbortSignal.any(signals),
    });
    const data = await res.json().catch(() => null);
    if (!data?.ok) {
      const err = new Error(`Telegram ${method} failed: ${data?.description ?? `HTTP ${res.status}`}`);
      err.retryAfter = data?.parameters?.retry_after;
      throw err;
    }
    return data.result;
  }

  sendMessage(chatId, text, options) {
    const clipped = text.length > MAX_TELEGRAM_TEXT ? `${text.slice(0, MAX_TELEGRAM_TEXT - 1)}…` : text;
    return this.call('sendMessage', { chat_id: chatId, text: clipped }, options);
  }

  getUpdates(offset, timeoutSec, signal) {
    return this.call(
      'getUpdates',
      { offset, timeout: timeoutSec, allowed_updates: ['message'] },
      { timeoutMs: (timeoutSec + 10) * 1000, signal },
    );
  }
}

const ATTACHMENT_LABELS = [
  ['photo', '圖片'], ['video', '影片'], ['animation', 'GIF'], ['document', '檔案'],
  ['voice', '語音訊息'], ['audio', '音訊'], ['video_note', '影片訊息'], ['sticker', '貼圖'],
  ['location', '位置'], ['contact', '聯絡人'], ['poll', '投票'],
];

// Turns a Telegram message into { sender, text }, or null if there is nothing to relay.
export function describeTelegramMessage(msg) {
  if (!msg || msg.from?.is_bot) return null;
  const parts = [];
  for (const [key, label] of ATTACHMENT_LABELS) {
    if (msg[key]) {
      const emoji = key === 'sticker' && msg.sticker.emoji ? ` ${msg.sticker.emoji}` : '';
      parts.push(`[${label}${emoji}]`);
      break;
    }
  }
  const body = msg.text ?? msg.caption;
  if (body) parts.push(body);
  if (parts.length === 0) return null; // joins, pins and other service messages

  const from = msg.from ?? {};
  const sender = [from.first_name, from.last_name].filter(Boolean).join(' ')
    || from.username || msg.sender_chat?.title || 'Telegram 使用者';
  return { sender, text: parts.join(' ') };
}
