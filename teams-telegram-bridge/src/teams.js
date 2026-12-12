import { createHmac, timingSafeEqual } from 'node:crypto';

// Teams Outgoing Webhooks sign the raw request body with HMAC-SHA256 using the
// base64-decoded security token, and send it as "Authorization: HMAC <base64>".
export function verifyTeamsSignature(rawBody, authHeader, secretBase64) {
  if (!authHeader || !secretBase64) return false;
  const match = /^HMAC\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const expected = createHmac('sha256', Buffer.from(secretBase64, 'base64')).update(rawBody).digest();
  const given = Buffer.from(match[1], 'base64');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// Teams message text is HTML and starts with an <at> mention of the webhook itself.
export function teamsHtmlToText(html) {
  return String(html ?? '')
    .replace(/<at\b[^>]*>[\s\S]*?<\/at>/i, '') // the first mention is always the webhook's own name
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
      const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Posts an Adaptive Card to a Teams Incoming Webhook (Workflows or legacy connector URL).
export async function postToTeams(webhookUrl, { sender, text }, fetchImpl = fetch) {
  const payload = {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.4',
        body: [
          { type: 'TextBlock', text: `${sender} · Telegram`, weight: 'Bolder', size: 'Small', wrap: true },
          { type: 'TextBlock', text, wrap: true },
        ],
      },
    }],
  };
  const res = await fetchImpl(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Teams webhook responded ${res.status}: ${detail.slice(0, 200)}`);
  }
}
