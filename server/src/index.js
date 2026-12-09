require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { createApp } = require('./app');
const { ping, close } = require('./db');
const { attachSpeechWebSocket } = require('./speech/ws');
const { isAzureSpeechConfigured } = require('./speech/azure-recognizer');

const PORT = Number(process.env.PORT || 8787);

async function main() {
  const dbInfo = await ping();
  console.log(`[db] connected to "${dbInfo.database}" at ${dbInfo.now.toISOString?.() || dbInfo.now}`);

  const app = createApp();
  // Bind explicitly so Electron on Windows can always reach 127.0.0.1
  const server = app.listen(PORT, '127.0.0.1', () => {
    console.log(`[api] OpenCluely Phase 2 API listening on http://127.0.0.1:${PORT}`);
    console.log(`[speech] Azure STT ${isAzureSpeechConfigured() ? 'configured' : 'not configured (set AZURE_SPEECH_KEY + AZURE_SPEECH_REGION)'}`);
  });

  attachSpeechWebSocket(server);

  const shutdown = async (signal) => {
    console.log(`[api] ${signal} received, shutting down`);
    server.close();
    await close();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(async (err) => {
  console.error('[api] failed to start', err.message);
  await close().catch(() => {});
  process.exit(1);
});
