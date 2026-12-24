'use strict';

// Run with npm run test:session-ui. The launcher provisions disposable PostgreSQL.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { assertTestDatabase } = require('../src/db');
assert.equal(process.env.NODE_ENV, 'test');
assertTestDatabase(process.env.TEST_DATABASE_URL);
Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
  RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'fixture', FREE_ACCESS_EMAILS: '', MIN_CLIENT_VERSION: '' });
const { startTestServer, query, closeDb, testToken } = require('../test/helpers');
const { registerIpcHandlers } = require('../../src/main/ipc-handlers');
const AuthService = require('../../src/services/auth.service');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'dist/session-preview');
fs.mkdirSync(output, { recursive: true });
app.setPath('userData', output);
app.disableHardwareAcceleration();

async function run() {
  const ctx = await startTestServer();
  // Keep browser handoffs inside this process. Exercise the real checkout and refresh routes.
  process.env.PUBLIC_API_URL = ctx.baseUrl;
  const opened = [];
  require('electron').shell.openExternal = async url => { opened.push(new URL(url)); };
  let order, orders = 0, reads = 0;
  const payment = { id: 'pay_preview', order_id: 'order_preview', amount: 100000,
    currency: 'INR', status: 'authorized' };
  require('../src/billing/razorpay').getRazorpayClient = () => ({
    orders: {
      create: async body => {
        orders++;
        order = { ...body, id: payment.order_id, status: 'created' };
        return order;
      },
      fetch: async () => order,
      fetchPayments: async () => ({ items: [payment] }),
    },
    payments: { fetch: async () => payment },
  });
  ctx.server.prependListener('request', req => {
    if (req.url === '/v1/usage/sessions/current') reads++;
  });
  const email = 'session-preview@opencluely.test';
  let token = testToken(email);
  const authService = new AuthService({ credentialStore: { get: () => token,
    save: data => { token = data.clerkAccessToken; } },
    getApiBaseUrl: () => ctx.baseUrl });
  const me = await authService.fetchMe();
  assert.equal(me.ok, true);
  await query("INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled) VALUES ('preview',1,'Professional',100000,10800,60,true)");
  const win = new BrowserWindow({ width: 780, height: 590, useContentSize: true, show: false,
    backgroundColor: '#22252d', webPreferences: { preload: path.join(root, 'preload.js'), backgroundThrottling: false } });
  const updates = [];
  const status = { currentVersion: '1.0.33', checkedAt: Date.now(), updateRequired: 'none' };
  registerIpcHandlers({
    getAppUpdateHardBlock: () => null, getSettings: () => ({ providerStatus: { configured: {} } }),
    saveSettings: () => ({ success: true }), refreshSpeechAvailability: () => false,
    isChatCapableWindow: () => true, isTrustedAppContents: contents => contents === win.webContents,
    broadcastAuthChanged() {},
  }, {
    appUpdateService: {
      getStatus: () => status,
      check() { updates.push('check'); status.updateRequired = 'soft'; return status; },
      openReleasePage() { updates.push('releases'); },
      download() { updates.push('download'); status.downloaded = true; },
      install() { updates.push('install'); },
    },
    logger: console, authService, sessionManager: { getOptimizedHistory: () => [] },
    cloudSpeechClient: { getStatus: () => ({ isRecording: false }) },
    windowManager: { hubExpanded: true, hubTab: 'settings', getWindow: () => win,
      getWindowStats: () => ({ isInteractive: true }), resizeToolbar() {} },
  });
  const evaluate = code => win.webContents.executeJavaScript(code);
  const until = async condition => {
    for (let i = 0; i < 160; i++) {
      if (await evaluate(condition)) return;
      await wait(100);
    }
    throw Error('Timed out: ' + condition);
  };
  const capture = async name => {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    await wait(280);
    fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  await win.loadFile(path.join(root, 'index.html'));
  await until('document.querySelector(".usage-card:not([hidden])")?.offsetWidth > 0');
  await evaluate('window.primaryBtn=document.querySelector("[data-control=primary]");window.sessionEnd=document.querySelector("[data-control=end]");true');
  await until('primaryBtn.disabled && primaryBtn.textContent.includes("Start")');
  await capture('empty');
  await evaluate('authSubscribeButton.click()');
  await until('authSubscribeButton.textContent === "Reopen checkout" && !authSubscribeButton.disabled');
  assert.equal(opened[0].pathname, '/billing/pay/' + authService._checkout.paymentId);
  await evaluate('authSubscribeButton.click()');
  await until('!authSubscribeButton.disabled');
  assert.equal(opened[1].pathname, opened[0].pathname);
  assert.equal(orders, 1);
  assert.equal(authService.usage.snapshot().remainingSeconds, 0);
  Object.assign(payment, { status: 'captured', captured: true });
  Object.assign(order, { status: 'paid', amount_paid: order.amount });
  const previousReads = reads;
  assert.ok(await evaluate('authRefreshButton.click(); authRefreshButton.disabled && authRefreshButton.textContent === "Refreshing…"'));
  await until('!primaryBtn.disabled && authSubscribeButton.textContent === "Buy test credits"');
  assert.ok(reads > previousReads);
  await until('document.querySelector(".account-refresh-note").textContent.startsWith("Last updated")');
  assert.equal(await evaluate('document.querySelector("[data-time=balance]").textContent'), '3:00:00');
  console.log('Verified checkout, reopen and Refresh after simulated capture.');
  const request = authService.usage.request;
  authService.usage.request = async () => { throw Error('offline'); };
  await evaluate('authRefreshButton.click()');
  await until('primaryBtn.textContent === "Refresh session"');
  await until('authRefreshButton.textContent === "Retry" && !authRefreshButton.disabled');
  authService.usage.request = request;
  await evaluate('primaryBtn.click()');
  await until('primaryBtn.textContent === "Start test session" && !primaryBtn.disabled');
  await evaluate('authRefreshButton.click()');
  await until('authRefreshButton.textContent === "Refresh" && !authRefreshButton.disabled');
  console.log('Verified Refresh session after connection failure.');
  await evaluate('primaryBtn.click()');
  await until('primaryBtn.textContent === "Pause" && sessionEnd.offsetWidth > 0');
  assert.equal(await evaluate('sessionEnd.getBoundingClientRect().bottom < innerHeight'), true);
  assert.equal(await evaluate('hubSettingsButton.classList.contains("usage-live")'), true);
  await capture('running');
  assert.equal(await evaluate('electronAPI.authGetManagedAccess().then(x => x.mode)'), 'managed');
  await until('connectionModeBadge.textContent === "Managed"');
  const activeId = authService.usage.state.session.id;
  const beforeRefresh = reads;
  await evaluate('authRefreshButton.click()');
  await wait(16000);
  assert.ok(reads > beforeRefresh);
  assert.equal(authService.usage.state.session.id, activeId);
  await until('electronAPI.usageSession("snapshot").then(s => s.reservedSeconds >= 25 && s.elapsedSeconds >= 15)');
  assert.ok(authService.usage.state.session.revision >= 2);
  await evaluate('primaryBtn.click()');
  await until('primaryBtn.textContent === "Resume"');
  assert.equal((await authService.getManagedAccess()).mode, 'blocked');
  await until('connectionModeBadge.textContent === "Managed off"');
  const paused = authService.usage.snapshot().remainingSeconds;
  await wait(1100);
  assert.equal(authService.usage.snapshot().remainingSeconds, paused);
  win.setContentSize(490, 570);
  await capture('paused');
  await evaluate('primaryBtn.click()');
  await until('primaryBtn.textContent === "Pause"');
  assert.equal((await authService.getManagedAccess()).mode, 'managed');
  await evaluate('sessionEnd.click()');
  await until('primaryBtn.textContent.includes("Start") && sessionEnd.hidden');
  assert.equal((await authService.getManagedAccess()).mode, 'blocked');
  await evaluate('document.querySelector("[data-control=personal]").click()');
  await until('document.querySelector("[data-control=personal]").hidden');
  assert.equal((await authService.getManagedAccess()).mode, 'byok');
  await until('connectionModeBadge.textContent === "BYOK"');
  const { rows: [wallet] } = await query('SELECT * FROM credit_wallets WHERE user_id=$1', [me.user.id]);
  assert.equal(wallet.reserved_seconds, 0);
  assert.equal(wallet.available_seconds, 10800 - authService.usage.snapshot().elapsedSeconds);
  await evaluate('primaryBtn.click()');
  await until('primaryBtn.textContent === "Pause"');
  await evaluate('authLogoutButton.click()');
  await until('document.querySelector(".usage-card").hidden && authLoginButton.offsetWidth > 0');
  assert.equal(authService.isLoggedIn(), false);
  assert.equal((await query('SELECT * FROM usage_sessions WHERE ended_at IS NULL')).rowCount, 0);
  assert.equal((await query('SELECT reserved_seconds FROM credit_wallets WHERE user_id=$1', [me.user.id])).rows[0].reserved_seconds, 0);
  authService.pollLogin = async () => {
    token = testToken(email);
    return authService.fetchMe();
  };
  await evaluate('authLoginButton.click()');
  await until('authLogoutButton.offsetWidth > 0 && !authLoginButton.disabled');
  assert.equal(opened.length, 3);
  assert.equal(authService.isLoggedIn(), true);
  console.log('Verified Log in with simulated browser sign-in.');
  await evaluate('appUpdateCheckBtn.click()');
  await until('!appUpdateCheckBtn.disabled && appUpdateSettingsActionBtn.textContent === "Update now" && appUpdateSettingsActionBtn.offsetWidth > 0');
  await evaluate('appUpdateOpenReleaseBtn.click(); appUpdateSettingsActionBtn.click()');
  await until('electronAPI.appUpdateGetStatus().then(s => !!s.downloaded)');
  await evaluate('appUpdateCheckBtn.click()');
  await until('appUpdateSettingsActionBtn.textContent === "Restart & install"');
  await evaluate('appUpdateSettingsActionBtn.click()');
  for (let i = 0; i < 50 && !updates.includes('install'); i++) await wait(100);
  assert.deepEqual(updates, ['check', 'releases', 'download', 'check', 'install']);
  console.log('Verified Account update buttons with simulated updater.');
  console.log('Verified zero balance, top-up, start, real heartbeat, pause, resume, end and sign-out settlement.');
  await ctx.close();
  await closeDb();
  app.exit(0);
}
app.whenReady().then(run).catch(err => { console.error(err); app.exit(1); });
