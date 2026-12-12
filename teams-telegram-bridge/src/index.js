import { loadConfig } from './config.js';
import { createBridge } from './bridge.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const bridge = createBridge(config);
const port = await bridge.start();
console.log(`Teams <-> Telegram bridge listening on port ${port}`);
for (const b of config.bridges) {
  const directions = [
    b.teamsIncomingWebhookUrl && 'Telegram -> Teams',
    b.teamsOutgoingSecret && `Teams -> Telegram (POST /teams/${b.id})`,
  ].filter(Boolean).join(', ');
  console.log(`  [${b.id}] Telegram chat ${b.telegramChatId}: ${directions}`);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, async () => {
    console.log(`${sig} received, shutting down`);
    await bridge.stop();
    process.exit(0);
  });
}
