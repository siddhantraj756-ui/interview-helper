'use strict';

// An isolated Electron window running the real hub, IPC handlers, policy
// endpoint and update service. The installer and unrelated services are local
// stand-ins. Nothing here is included in the desktop package.
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');
const express = require('express');
const { registerIpcHandlers } = require('../../src/main/ipc-handlers');
const AppUpdateService = require('../../src/services/app-update.service');

const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'dist', 'hard-update-preview');
const verify = process.argv.includes('--verify');
const target = '1.0.31';
let installed = '1.0.30';
fs.mkdirSync(output, { recursive: true });
app.setPath('userData', output);
app.disableHardwareAcceleration();

async function preview() {
  process.env.MIN_CLIENT_VERSION = verify ? '0.0.0' : target;
  process.env.APP_LATEST_VERSION = target;
  const api = express();
  api.use('/v1/app', require('../src/routes/app'));
  const server = api.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const win = new BrowserWindow({
    width: 800, height: 300, useContentSize: true, show: false,
    title: 'OpenCluely update preview • No software will be installed',
    backgroundColor: '#292a2e', autoHideMenuBar: true,
    webPreferences: { preload: path.join(root, 'preload.js'), backgroundThrottling: false },
  });
  win.on('page-title-updated', event => event.preventDefault());
  win.on('closed', () => { server.close(); app.quit(); });
  const send = (channel, data) => win.webContents.send(channel, data);
  const restart = () => {
    installed = target;
    void updates.check();
  };
  const feed = Object.assign(new EventEmitter(), {
    setFeedURL() {},
    async checkForUpdates() { return { updateInfo: { version: target } }; },
    async downloadUpdate() {
      for (const percent of [10, 40, 70, 100]) {
        this.emit('download-progress', { percent });
        await wait(250);
      }
      this.emit('update-downloaded', { version: target });
    },
    quitAndInstall: restart,
  });
  const updates = new AppUpdateService({
    getApiBaseUrl: () => `http://127.0.0.1:${server.address().port}`,
    getUpdater: () => feed,
    electron: {
      app: { isPackaged: true, getVersion: () => installed, getPath: () => output },
      // On macOS, Update normally opens the release page to install manually.
      shell: { openExternal: restart },
    },
  });
  updates.onChange(status => send('app-update-status', status));
  await updates.check();
  registerIpcHandlers({
    getAppUpdateHardBlock: () => updates.getHardBlock(),
    getSettings: () => ({ providerStatus: { configured: {} } }),
    saveSettings: () => ({ success: true }),
    refreshSpeechAvailability: () => false,
    isChatCapableWindow: () => true,
    isTrustedAppContents: contents => contents === win.webContents,
  }, {
    appUpdateService: updates, logger: console,
    sessionManager: { getOptimizedHistory: () => [] },
    authService: {
      getStatus: () => ({ loggedIn: false }), getManagedAccess: () => ({ entitled: false }),
      clearEntitlementCache() {},
    },
    windowManager: {
      hubExpanded: true, hubTab: 'settings', getWindow: () => win,
      getWindowStats: () => ({ isInteractive: true }), resizeToolbar() {},
      destroyAllWindows: () => win.close(),
    },
  });
  const ready = once(win, 'ready-to-show');
  await win.loadFile(path.join(root, 'index.html'));
  await ready;
  // Only expose the controls under test in this window.
  await win.webContents.insertCSS(`
    .command-tab, .settings-nav, .settings-header, .settings-footer,
    #panel-account .settings-section + .settings-section, #appUpdateOpenReleaseBtn,
    .resize-edge { display: none !important; }
  `);
  const run = code => win.webContents.executeJavaScript(code);
  async function until(condition) {
    for (let i = 0; i < 100; i++) {
      if (await run(condition)) return;
      await wait(50);
    }
    throw new Error('Preview timed out waiting for ' + condition);
  }
  await until('appUpdateBanner.offsetHeight && appUpdateCheckBtn.offsetHeight');
  if (!verify) return win.show();

  // Dismissing the soft prompt for this exact release must not hide the
  // mandatory prompt when the server raises the minimum.
  assert.equal(await run('appUpdateTitle.textContent'), 'Update available');
  assert.equal(await run('appUpdateLaterBtn.click(); appUpdateBanner.hidden'), true);
  process.env.MIN_CLIENT_VERSION = target;
  await run('appUpdateCheckBtn.click()');
  await until('appUpdateBanner.offsetHeight && appUpdateBanner.dataset.level === "hard"');
  assert.equal(await run('appUpdateTitle.textContent'), 'Update required');
  assert.equal(await run('appUpdateLaterBtn.offsetWidth'), 0);
  assert.equal(await run('appUpdateLaterBtn.click(); appUpdateBanner.hidden'), false);
  assert.match(await run('appUpdateStatusNote.textContent'), /1\.0\.30.*required.*1\.0\.31/);
  assert.equal(await run('electronAPI.startSpeechRecognition().then(r => r.code)'), 'CLIENT_UPDATE_REQUIRED');
  assert.equal(await run('electronAPI.captureArea().then(r => r.code)'), 'CLIENT_UPDATE_REQUIRED');
  console.log('Expecting Electron to reject the test chat message with "Update to continue".');
  assert.match(await run('electronAPI.sendChatMessage("test").catch(e => e.message)'), /Update to continue/);
  await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  fs.writeFileSync(path.join(output, 'required.png'), (await win.webContents.capturePage()).toPNG());
  await run('appUpdateActionBtn.click()');
  if (process.platform !== 'darwin') {
    await until('appUpdateActionBtn.disabled && appUpdateMessage.textContent.includes("%")');
    await until('appUpdateActionBtn.textContent === "Restart & install"');
    assert.ok(updates.getHardBlock());
    await run('appUpdateActionBtn.click()');
  }
  await until('appUpdateBanner.hidden && appUpdateStatusNote.textContent.includes("up to date")');
  assert.equal(updates.getHardBlock(), null);
  assert.equal(updates.getStatus().currentVersion, target);
  console.log('Verified the mandatory banner, blocked actions and simulated upgrade.');
  win.close();
}

app.whenReady().then(preview).catch(error => {
  console.error(error);
  app.exit(1);
});
