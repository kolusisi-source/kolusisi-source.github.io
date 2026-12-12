// Loads and validates configuration from environment variables.
//
// Single bridge:  TELEGRAM_CHAT_ID + TEAMS_INCOMING_WEBHOOK_URL + TEAMS_OUTGOING_SECRET
// Many bridges:   BRIDGES='[{"id":"sales","telegramChatId":"-100123","teamsIncomingWebhookUrl":"https://...","teamsOutgoingSecret":"..."}]'

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function loadConfig(env = process.env) {
  const errors = [];
  const telegramToken = (env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!telegramToken) errors.push('TELEGRAM_BOT_TOKEN is required');

  let rawBridges = [];
  if (env.BRIDGES) {
    try {
      rawBridges = JSON.parse(env.BRIDGES);
      if (!Array.isArray(rawBridges)) throw new Error('not an array');
    } catch (err) {
      errors.push(`BRIDGES must be a JSON array (${err.message})`);
      rawBridges = [];
    }
  } else if (env.TELEGRAM_CHAT_ID || env.TEAMS_INCOMING_WEBHOOK_URL || env.TEAMS_OUTGOING_SECRET) {
    rawBridges = [{
      id: env.BRIDGE_ID || 'default',
      telegramChatId: env.TELEGRAM_CHAT_ID,
      teamsIncomingWebhookUrl: env.TEAMS_INCOMING_WEBHOOK_URL,
      teamsOutgoingSecret: env.TEAMS_OUTGOING_SECRET,
    }];
  }

  const seen = new Set();
  const bridges = rawBridges.map((b, i) => {
    const id = String(b?.id ?? '').trim();
    const label = id || `#${i + 1}`;
    const bridge = {
      id,
      telegramChatId: String(b?.telegramChatId ?? '').trim(),
      teamsIncomingWebhookUrl: String(b?.teamsIncomingWebhookUrl ?? '').trim(),
      teamsOutgoingSecret: String(b?.teamsOutgoingSecret ?? '').trim(),
    };
    if (!ID_PATTERN.test(id)) errors.push(`bridge ${label}: id must match ${ID_PATTERN}`);
    if (seen.has(id)) errors.push(`bridge ${label}: duplicate id`);
    seen.add(id);
    if (!bridge.telegramChatId) errors.push(`bridge ${label}: telegramChatId is required`);
    if (!bridge.teamsIncomingWebhookUrl && !bridge.teamsOutgoingSecret) {
      errors.push(`bridge ${label}: set teamsIncomingWebhookUrl and/or teamsOutgoingSecret`);
    }
    if (bridge.teamsIncomingWebhookUrl && !/^https:\/\//.test(bridge.teamsIncomingWebhookUrl)
        && env.ALLOW_INSECURE_WEBHOOK !== '1') {
      errors.push(`bridge ${label}: teamsIncomingWebhookUrl must be https`);
    }
    return bridge;
  });

  if (bridges.length === 0 && !errors.some((e) => e.startsWith('BRIDGES'))) {
    errors.push('no bridge configured (set TELEGRAM_CHAT_ID etc., or BRIDGES)');
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) errors.push('PORT is invalid');

  if (errors.length) {
    throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
  }

  return {
    telegramToken,
    telegramApiBase: (env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, ''),
    port,
    ackText: env.TEAMS_ACK_TEXT ?? '已轉發至 Telegram ✓',
    bridges,
  };
}
