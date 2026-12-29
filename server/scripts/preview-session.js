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
  RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'fixture', FREE_ACCESS_EMAILS: '', MIN_CLIENT_VERSION: '',
  BILLING_SUPPORT_EMAIL: 'help@example.test' });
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
    firstRunManager: { getStatus: () => ({}), needsOnboarding: () => true },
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
    providerManager: { getStatus: () => ({configured:{}}) },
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
    for (let n=0; n<5; n++) {
      try {
        win.webContents.invalidate();
        await wait(200);
        const screenshot = await win.webContents.capturePage();
        fs.writeFileSync(path.join(output, name + '.png'), screenshot.toPNG());
        return;
      } catch (error) {
        if (!error.message.includes('display surface')) throw error;
      }
    }
    console.warn('Preview unavailable for', name, 'on this display. Continuing DOM checks.');
  };
  authService.clearSession();
  await win.loadFile(path.join(root, 'onboarding.html'));
  await evaluate('document.querySelector("#nextBtn").click()');
  await until('document.querySelector("#accessMode").offsetWidth > 0');
  await evaluate('const choice=document.querySelector("#accessMode"); choice.value="personal"; choice.dispatchEvent(new Event("change")); true');
  for (let i=0; i<50 && authService.preference!=='personal'; i++) await wait(100);
  assert.equal(authService.preference,'personal');
  authService.pollLogin = async () => {
    authService.saveAccessToken(testToken(email));
    return authService.fetchMe();
  };
  await evaluate('document.querySelector("#accessMode").value="managed"; document.querySelector("#accessMode").dispatchEvent(new Event("change"))');
  await until('document.querySelector("#authStatus").textContent.includes("Signed in")');
  assert.equal(authService.preference,'managed');
  assert.equal(opened.length,1);
  opened.length = 0;
  console.log('Onboarding signed-out choice and Managed login verified.');
  await win.loadFile(path.join(root, 'index.html'));
  await until('document.querySelector(".usage-card:not([hidden])")?.offsetWidth > 0');
  await evaluate('window.primaryBtn=document.querySelector("[data-control=primary]");window.sessionEnd=document.querySelector("[data-control=end]");true');
  await until('primaryBtn.disabled && primaryBtn.textContent.includes("Start")');
  await until('connectionModeBadge.textContent === "Managed · Start session"');
  await evaluate('document.querySelector("[data-choice=personal]").click()');
  await until('connectionModeBadge.textContent === "BYOK" && !authRefreshButton.disabled');
  assert.equal((await authService.getManagedAccess()).mode, 'byok');
  await evaluate('document.querySelector("[data-choice=managed]").click()');
  await until('connectionModeBadge.textContent === "Managed · Start session" && !authRefreshButton.disabled');
  assert.equal((await query('SELECT * FROM usage_sessions')).rowCount,0);
  await capture('empty');
  await until('document.querySelector(".usage-offer").textContent.includes("180 min")');
  assert.match(await evaluate('document.querySelector(".usage-offer").textContent'), /60 days/);
  await evaluate('authSubscribeButton.click()');
  await until('authSubscribeButton.textContent === "Reopen checkout" && !authSubscribeButton.disabled');
  assert.equal(opened[0].pathname, '/billing/pay/' + authService._checkout.paymentId);
  const checkout = await (await fetch(opened[0])).text();
  // Execute only our inline checkout code with a simulated gateway dismissal.
  assert.match(checkout, /180 Managed minutes/);
  assert.match(checkout, /₹1,000.00/);
  assert.match(checkout, /60 days from payment/);
  const button = {}, message = {setAttribute() {}};
  let options;
  const browser = {
    document: { querySelector: id => id === '#pay' ? button : message },
    Razorpay: class { constructor(config) { options = config; this.open = () => options.modal.ondismiss(); } }
  };
  browser.window = browser;
  require('node:vm').runInNewContext(checkout.split('<script>')[1].split('</script>')[0], browser);
  button.onclick();
  assert.match(message.textContent,/cancelled/);
  assert.equal(button.disabled,false);
  browser.fetch = async () => { throw Error('offline'); };
  await options.handler({});
  assert.match(message.textContent, /confirmation is pending/);
  browser.fetch = async () => ({ok:true,json:async()=>({status:'paid'})});
  await options.handler({});
  assert.match(message.textContent, /180 minutes added/);
  browser.Razorpay = class { constructor(){throw Error('load failed')} };
  button.onclick();
  assert.match(message.textContent, /could not open/);
  assert.equal(button.disabled,false);
  browser.Razorpay = undefined;
  button.onclick();
  assert.match(message.textContent, /Reload/);
  await query("UPDATE plans SET enabled=false WHERE code='preview'");
  payment.status='failed';
  await evaluate('authRefreshButton.click()');
  await until('document.querySelector(".usage-notice").textContent.includes("Payment failed") && !authRefreshButton.disabled');
  assert.equal(authService.usage.snapshot().remainingSeconds,0);
  await evaluate('authSubscribeButton.click()');
  await until('!authSubscribeButton.disabled');
  assert.equal(opened[1].pathname, opened[0].pathname);
  assert.equal(orders, 1);
  assert.match(await evaluate('document.querySelector(".usage-offer").textContent'), /180 min/);
  await query("UPDATE plans SET enabled=true WHERE code='preview'");
  assert.equal(authService.usage.snapshot().remainingSeconds, 0);
  Object.assign(payment, { id:'pay_retry', status: 'captured', captured: true });
  Object.assign(order, { status: 'paid', amount_paid: order.amount });
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await until('!primaryBtn.disabled && authSubscribeButton.textContent === "Buy test credits" && !authRefreshButton.disabled');
  assert.match(await evaluate('document.querySelector(".usage-notice").textContent'), /180 minutes credited/);
  await evaluate('document.querySelector(".usage-details summary").click()');
  await until('document.querySelector("[data-totals]").textContent.includes("3:00:00") && !!document.querySelector("[data-receipt]") && !authRefreshButton.disabled');
  assert.match(await evaluate('document.querySelector("[data-expiry]").textContent'), /3:00:00 expires/);
  assert.match(await evaluate('document.querySelector("[data-entries]").textContent'), /INR 1000\.00 · paid.*order_preview/);
  await capture('billing');
  assert.match(await evaluate('document.querySelector("[data-contact]").textContent'), /help@example.test/);
  const { dialog, clipboard } = require('electron');
  const filePath = path.join(output, 'test-receipt.txt');
  const save = dialog.showSaveDialog, copy = clipboard.writeText;
  let reference;
  try {
    clipboard.writeText = text => { reference = text; };
    await evaluate('document.querySelector("[data-entries] article button:last-child").click()');
    await until('document.querySelector("[data-feedback]").textContent.includes("copied")');
    assert.equal(reference, 'order_preview');
    dialog.showSaveDialog = async () => ({ canceled:true });
    await evaluate('document.querySelector("[data-receipt]").click()');
    await until('document.querySelector("[data-feedback]").textContent.includes("cancelled")');
    dialog.showSaveDialog = async () => ({ canceled:false, filePath });
    await evaluate('document.querySelector("[data-receipt]").click()');
    await until('document.querySelector("[data-feedback]").textContent.includes("saved")');
    assert.match(fs.readFileSync(filePath, 'utf8'), /TEST RECEIPT[\s\S]*order_preview[\s\S]*1000.00/);
    await evaluate('document.querySelector("[data-view=ledger]").click()');
    await until('document.querySelector("[data-entries]").textContent.includes("Purchase · +3:00:00")');
    console.log('Verified copy, receipt cancellation and export, and purchase ledger.');
  } finally {
    dialog.showSaveDialog = save;
    clipboard.writeText = copy;
  }
  await evaluate('document.querySelector(".usage-details summary").click()');
  await wait(150);
  await until('!authRefreshButton.disabled');
  const previousReads = reads;
  assert.ok(await evaluate('authRefreshButton.click(); authRefreshButton.disabled && authRefreshButton.textContent === "Refreshing…"'));
  await until('!primaryBtn.disabled && authSubscribeButton.textContent === "Buy test credits"');
  await until('!authRefreshButton.disabled');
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
  const normalPing = authService.pingApi.bind(authService);
  authService.pingApi = async () => ({ok:false});
  await evaluate('authRefreshButton.click()');
  await until('authRefreshButton.textContent === "Retry" && !authRefreshButton.disabled');
  assert.equal(await evaluate('connectionModeBadge.textContent === "Managed" && primaryBtn.textContent === "Pause" && sessionEnd.offsetWidth > 0'),true);
  authService.pingApi = normalPing;
  await evaluate('authRefreshButton.click()');
  await until('authRefreshButton.textContent === "Refresh" && !authRefreshButton.disabled');
  const originalSnapshot = authService.usage.snapshot.bind(authService.usage);
  try {
    for (const minutes of [30,15,5,1]) {
      authService.usage.snapshot = () => ({...originalSnapshot(), remainingSeconds: minutes * 60});
      await until('document.querySelector(".usage-warning").textContent.startsWith("' + minutes + ' min")');
    }
    await evaluate('window.warningChanges=0; new MutationObserver(()=>window.warningChanges++).observe(document.querySelector(".usage-warning"),{childList:true}); true');
    authService.usage.snapshot = () => ({...originalSnapshot(), managed:false, error:'CONNECTION_LOST', remainingSeconds:59});
    await until('primaryBtn.textContent === "Refresh session"');
    authService.usage.snapshot = () => ({...originalSnapshot(), remainingSeconds:58});
    await evaluate('primaryBtn.click()');
    await until('primaryBtn.textContent === "Pause"');
    assert.equal(await evaluate('window.warningChanges'),0);
  } finally { authService.usage.snapshot = originalSnapshot; }
  await until('document.querySelector(".usage-warning").hidden');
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
  await evaluate('document.querySelector(".usage-details summary").click()');
  await until('!authRefreshButton.disabled && !!document.querySelector("[data-entries] article")');
  await evaluate('document.querySelector("[data-view=sessions]").click()');
  await until('document.querySelector("[data-entries]").textContent.includes("Paused ")');
  assert.match(await evaluate('document.querySelector("[data-entries]").textContent'), /charged · ended/);
  await evaluate('document.querySelector("[data-view=ledger]").click()');
  await until('document.querySelector("[data-entries]").textContent.includes("Session usage")');
  assert.ok((await evaluate('document.querySelector("[data-entries]").textContent')).includes(activeId));
  await evaluate('document.querySelector(".usage-details summary").click()');
  console.log('Verified session history and pause interval.');
  await evaluate('primaryBtn.click()');
  await until('primaryBtn.textContent === "Pause"');
  await evaluate('document.querySelector("[data-choice=personal]").focus()');
  assert.equal(await evaluate('document.activeElement.dataset.choice'), 'personal');
  // Hidden preview windows have no OS keyboard focus. Send Enter to this renderer only.
  win.webContents.debugger.attach();
  try {
    for (const type of ['keyDown','keyUp']) {
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',
        {type, key:'Enter', code:'Enter', windowsVirtualKeyCode:13, text:type === 'keyDown' ? '\r' : ''});
    }
  } finally { win.webContents.debugger.detach(); }
  await until('primaryBtn.textContent.includes("Start") && connectionModeBadge.textContent === "BYOK"');
  assert.equal((await query('SELECT * FROM usage_sessions WHERE ended_at IS NULL')).rowCount,0);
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
  await evaluate('document.querySelector("[data-choice=managed]").click()');
  await until('authLogoutButton.offsetWidth > 0 && !authLoginButton.disabled');
  assert.equal(opened.length, 3);
  assert.equal(authService.isLoggedIn(), true);
  console.log('Verified Log in with simulated browser sign-in.');
  await until('!authRefreshButton.disabled && !document.querySelector(".usage-card").hidden');
  await query("INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled) VALUES ('short',1,'Short pack',50000,3600,30,true)");
  await evaluate('authRefreshButton.click()');
  await until('document.querySelector(".usage-packs").options.length === 2');
  await evaluate('const pack=document.querySelector(".usage-packs"); pack.selectedIndex=0; pack.dispatchEvent(new Event("change")); true');
  await until('document.querySelector(".usage-offer").textContent.includes("60 min")');
  assert.equal(await evaluate('authSubscribeButton.dataset.planId === document.querySelector(".usage-packs").value'), true);
  process.env.FREE_ACCESS_EMAILS = email;
  await evaluate('authRefreshButton.click()');
  await until('document.querySelector(".usage-card").hidden && !authRefreshButton.disabled');
  assert.equal((await authService.getManagedAccess()).mode, 'managed');
  await evaluate('document.querySelector("[data-choice=personal]").click()');
  await until('connectionModeBadge.textContent === "BYOK" && !document.querySelector("[data-choice=managed]").disabled');
  assert.equal((await authService.getManagedAccess()).mode,'byok');
  process.env.FREE_ACCESS_EMAILS = '';
  authService.saveAccessToken(testToken('new-preview@opencluely.test'));
  await evaluate('authRefreshButton.click()');
  await until('!document.querySelector(".usage-card").hidden && !authRefreshButton.disabled');
  assert.equal(await evaluate('document.querySelector("[data-entries]").textContent'), '');
  await evaluate('document.querySelector(".usage-details summary").click()');
  await until('document.querySelector("[data-history]").textContent.includes("No payments yet") && !authRefreshButton.disabled');
  await evaluate('document.querySelector(".usage-details summary").click()');
  assert.equal(authService.usage.snapshot().remainingSeconds,0);
  console.log('Verified pack selection, complimentary mode switching and account isolation.');
  const fetchMe = authService.fetchMe.bind(authService);
  const accountBeforeOutage = (await authService.fetchMe()).user.id;
  await new Promise(resolve => ctx.server.close(resolve));
  await evaluate('authRefreshButton.click()');
  await until('authRefreshButton.textContent === "Retry" && !authRefreshButton.disabled');
  assert.equal(await evaluate('authLoginButton.offsetWidth === 0 && authLogoutButton.offsetWidth > 0'),true);
  assert.equal(authService.isLoggedIn(),true);
  await new Promise(resolve => ctx.server.listen(ctx.port, '127.0.0.1', resolve));
  await evaluate('authRefreshButton.click()');
  await until('authRefreshButton.textContent === "Refresh" && !authRefreshButton.disabled');
  assert.equal((await authService.fetchMe()).user.id, accountBeforeOutage);
  console.log('Verified bounded offline Retry and recovery of the same account after restarting the test API.');
  authService.fetchMe = async () => ({ok:false,status:401,needsReauth:true,message:'Session expired'});
  await evaluate('authRefreshButton.click()');
  await until('authLoginButton.offsetWidth > 0 && planStatus.textContent.includes("Session expired") && !authRefreshButton.disabled');
  assert.equal(await evaluate('authLogoutButton.offsetWidth === 0 && authRefreshButton.offsetWidth === 0'),true);
  authService.fetchMe = fetchMe;
  await evaluate('authLoginButton.click()');
  await until('!authLoginButton.disabled && !document.querySelector(".usage-card").hidden && authStatus.textContent.includes("Signed in")');
  console.log('Confirmed expired account prompt and reauthentication.');
  const legacy = await authService.fetchMe();
  assert.ok(legacy.ok);
  const endDate = new Date(Date.now() + 7 * 86400000);
  await query(`INSERT INTO subscriptions(user_id,plan_code,status,period_start,period_end)
    VALUES ($1,'legacy','active',NOW()-interval '1 day',$2)`, [legacy.user.id, endDate]);
  await authService.changeMode('managed');
  await evaluate('authRefreshButton.click()');
  await until('planStatus.textContent.includes("legacy") && !authRefreshButton.disabled');
  assert.ok(await evaluate(`planStatus.textContent.includes("valid until " + new Date(${endDate.getTime()}).toLocaleString())`));
  console.log('Verified the active legacy plan and its exact validity date.');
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
  // Test the finance page in a separate browser window without the desktop bridge.
  process.env.CLERK_PUBLISHABLE_KEY = '';
  process.env.PROVIDER_RATES_INR = JSON.stringify({'azure/speech': { hour: 36 }});
  await require('./admin-role').changeRole('grant', email, 'finance', 'Disposable reports preview');
  const audio = require('../src/usage/meter').meter({ userId:me.user.id, lease:activeId }, 'azure', 'speech');
  await audio.start();
  audio.audio(32000);
  await audio.finish('completed');
  const admin = new BrowserWindow({ width:1024, height:740, show:false, webPreferences:{sandbox:true} });
  await admin.loadURL(ctx.baseUrl + '/admin');
  const verify = await admin.webContents.executeJavaScript(`(async () => {
    await window.startAdmin(async () => ${JSON.stringify(testToken(email))});
    const clickAndWait = async button => {
      const previous = document.querySelector('#tab-reports');
      button.click();
      for(let i=0;i<100 && previous.isConnected;i++) await new Promise(r=>setTimeout(r,50));
      if (previous.isConnected || document.querySelector('#tab-reports').hidden) throw Error('Report did not open');
    };
    await clickAndWait(document.querySelector('[data-tab=reports]'));
    const report = () => document.querySelector('#tab-reports').textContent;
    const initial = report();
    const button = label => [...document.querySelectorAll('#tab-reports button')].find(b => b.textContent===label);
    await clickAndWait(button('Since tracking began'));
    await clickAndWait(button('Refresh'));
    return [initial.includes('Test activity'),initial.includes('Since tracking began'),report().includes('azure / speech'),
      report().includes('0.01000'),report().includes('INR 999.99'),report().includes('Last 30 days')];
  })()`);
  assert.deepEqual(verify,[true,true,true,true,true,true]);
  admin.destroy();
  console.log('Verified finance analytics, test label, reporting periods, session cost and estimated margin.');
  await ctx.close();
  await closeDb();
  app.exit(0);
}
app.whenReady().then(run).catch(err => { console.error(err); app.exit(1); });
