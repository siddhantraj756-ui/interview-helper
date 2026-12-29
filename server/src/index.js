require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { createApp } = require('./app');
const { ping, close, getPool } = require('./db');
const { prepareDatabase } = require('./runtime-role');
const { isRazorpayConfigured } = require('./billing/razorpay');
const { attachSpeechWebSocket } = require('./speech/ws');
const { isAzureSpeechConfigured } = require('./speech/azure-recognizer');

const PORT = Number(process.env.PORT || 8787);
// Local Electron uses 127.0.0.1; Railway/public hosts need 0.0.0.0 (still reachable via 127.0.0.1 locally).
const HOST = process.env.HOST || '0.0.0.0';

async function main() {
  await prepareDatabase(getPool(), process.env.DATABASE_ACCESS_MODE);
  const prune = () => require('./usage/shared-limits').cleanup()
    .catch(() => console.warn('[privacy] expired record cleanup failed'));
  void prune();
  const retention = setInterval(prune, 300000);
  retention.unref();
  const { usage } = require('./routes/usage');
  let running = false;
  async function sweep() {
    if (running) return;
    running = true;
    try { await usage.cleanup(); }
    catch (err) { console.warn('[sessions] Cleanup failed', err.code); }
    finally { running = false; }
  }
  let cleanup, reconciliation;
  if (isRazorpayConfigured()) {
    await sweep();
    cleanup = setInterval(sweep, 15000);
    cleanup.unref();
    const ops = require('./ops/reconcile');
    let checking = false;
    const reconcile = async () => {
      if (checking) return;
      checking = true;
      try {
        const result = await ops.sweep();
        if (result.opened || result.resolved) console.log('[ops] Reconciliation', JSON.stringify(result));
      } catch (err) { console.warn('[ops] Reconciliation failed', err.code || err.name); }
      finally { checking = false; }
    };
    reconciliation = setInterval(reconcile, Number(process.env.OPS_SWEEP_MS) || 300000);
    reconciliation.unref();
    setTimeout(reconcile, 20000).unref();
  }
  await ping();
  console.log('[db] connected');

  const app = createApp();
  const server = app.listen(PORT, HOST, () => {
    console.log(`[api] OpenCluely Phase 2 API listening on http://${HOST}:${PORT}`);
    console.log(`[speech] Azure STT ${isAzureSpeechConfigured() ? 'configured' : 'not configured (set AZURE_SPEECH_KEY + AZURE_SPEECH_REGION)'}`);
  });

  attachSpeechWebSocket(server);

  const shutdown = async (signal) => {
    clearInterval(retention);
    clearInterval(cleanup);
    clearInterval(reconciliation);
    console.log(`[api] ${signal} received, shutting down`);
    server.close();
    await close();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(async (err) => {
  console.error('[api] failed to start');
  await close().catch(() => {});
  process.exit(1);
});
