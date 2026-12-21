'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AppUpdateService = require('../src/services/app-update.service');
const ManagedAiClient = require('../src/services/managed-ai.client');
const CloudSpeechClient = require('../src/services/cloud-speech.client');

const current = '1.0.27';
const latest = '1.0.28';
const allowed = { ok: true, minimumVersion: '0.0.0', updateRequired: 'none' };
const hard = { ok: true, minimumVersion: latest, updateRequired: 'hard' };

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencluely-updates-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { policy: allowed, feed: current, opened: [], requests: [], downloads: 0 };
  const server = http.createServer((req, res) => {
    state.requests.push({ url: req.url, version: req.headers['x-opencluely-version'] });
    if (req.url.startsWith('/v1/app/version?')) {
      if (state.offline) return res.destroy();
      res.writeHead(state.code || 200);
      res.end(JSON.stringify(state.policy));
    } else {
      res.writeHead(426);
      res.end(JSON.stringify({ ...hard, error: 'CLIENT_UPDATE_REQUIRED' }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  state.base = `http://127.0.0.1:${server.address().port}`;
  state.create = (version = current, base = state.base, options = {}) => {
    const updater = Object.assign(new EventEmitter(), {
      setFeedURL() {},
      async checkForUpdates() {
        if (!state.feed) throw new Error('No feed');
        return { updateInfo: { version: state.feed, files: state.files } };
      },
      async downloadUpdate() {
        state.downloads++;
        this.emit('download-progress', { percent: 50 });
        this.emit('update-downloaded', { version: state.feed });
      },
      quitAndInstall() { state.installed = true; },
    });
    state.updater = updater;
    return new AppUpdateService({
      platform: 'win32',
      ...options,
      getApiBaseUrl: () => base,
      getUpdater: () => updater,
      electron: {
        app: { isPackaged: true, getVersion: () => version, getPath: () => dir },
        shell: { openExternal: url => state.opened.push(url) },
      },
    });
  };
  return state;
}

test('feed and API hints independently offer soft updates, with the newest version shown', async t => {
  const state = await setup(t);
  const client = state.create();
  state.feed = latest;
  assert.equal((await client.check()).updateRequired, 'soft');
  assert.equal(state.requests[0].url, '/v1/app/version?current=' + current);
  state.policy = { ...allowed, latestVersion: current };
  assert.equal((await client.check()).latestVersion, latest);
  state.feed = null;
  state.policy = { ...allowed, updateRequired: 'soft', latestVersion: latest };
  assert.equal((await client.check()).updateRequired, 'soft');
  assert.equal(client.isHardRequired(), false);
  await client.download();
  assert.equal(state.opened.length, 1);
  assert.equal(state.downloads, 0);
});

test('unreachable sources never impose a new minimum or falsely confirm an up-to-date install', async t => {
  const state = await setup(t);
  state.offline = true;
  state.feed = null;
  const status = await state.create().check();
  assert.equal(status.updateRequired, 'none');
  assert.ok(status.error);
});

test('a hard minimum survives failures, malformed policy and restart until a valid rollback or upgrade', async t => {
  const state = await setup(t);
  state.policy = hard;
  const client = state.create();
  assert.equal((await client.check()).updateRequired, 'hard');
  state.policy = allowed;
  state.code = 503;
  state.feed = '1.0.29';
  assert.equal((await client.check()).updateRequired, 'hard');
  state.code = 200;
  state.policy = { ok: true };
  assert.equal((await client.check()).updateRequired, 'hard');
  state.offline = true;
  state.feed = null;
  assert.equal((await client.check()).minimumVersion, latest);
  const restarted = state.create();
  assert.equal(restarted.isHardRequired(), true);
  assert.equal((await restarted.check()).updateRequired, 'hard');
  assert.equal(state.create(latest).isHardRequired(), false);
  assert.equal(state.create(current, state.base + '/other').isHardRequired(), false);
  state.offline = false;
  state.policy = allowed;
  assert.equal((await restarted.check()).updateRequired, 'none');
  assert.equal(state.create().isHardRequired(), false);
});

test('a release below the mandatory minimum falls back to the releases page', async t => {
  const state = await setup(t);
  state.policy = { ...hard, minimumVersion: '1.0.29' };
  state.feed = latest;
  const client = state.create();
  assert.equal((await client.check()).updaterAvailable, false);
  await client.download();
  assert.equal(state.downloads, 0);
  assert.equal(state.opened.length, 1);
});

test('a newer cutover supersedes an already downloaded installer and an in-flight check', async t => {
  const state = await setup(t);
  const client = state.create();
  state.feed = latest;
  await client.check();
  state.updater.emit('update-downloaded', { version: latest });
  assert.equal(client.getStatus().downloaded, true);
  const check = client.check();
  client.applyRequiredUpdate({ ...hard, minimumVersion: '1.0.29' });
  const result = await check;
  assert.equal(result.updateRequired, 'hard');
  assert.equal(result.minimumVersion, '1.0.29');
  assert.equal(result.downloaded, false);
  assert.equal(state.updater.autoInstallOnAppQuit, false);
});

for (const platform of ['win32', 'darwin']) {
  test('packaged updater reports progress and installs only after download on ' + platform, async t => {
    const state = await setup(t);
    state.feed = latest;
    const client = state.create(current, state.base, { platform, macNativeUpdates: true });
    const progress = [];
    client.onChange(status => progress.push(status.downloadProgress?.percent));
    await client.check();
    await client.download();
    assert.equal(state.opened.length, 0);
    assert.ok(progress.includes(50));
    assert.equal(client.getStatus().downloaded, true);
    assert.equal(state.installed, undefined);
    await client.install();
    assert.equal(state.installed, true);
  });
}

test('unsigned Mac opens a verified installer without a browser and rejects corrupted bytes', async t => {
  const state = await setup(t);
  state.feed = latest;
  state.policy = hard;
  const client = state.create(current, state.base, { platform: 'darwin', macNativeUpdates: false });
  const session = new EventEmitter();
  const bytes = Buffer.from('test disk image');
  const sha512 = require('node:crypto').createHash('sha512').update(bytes).digest('base64');
  state.files = ['', '-arm64'].map(suffix => ({
    url: 'OpenCluely-' + latest + suffix + '.dmg', size: bytes.length, sha512,
  }));
  const opened = [];
  client.electron.shell.openPath = async file => { opened.push(file); return ''; };
  client.electron.session = { fromPartition: () => session };
  session.downloadURL = url => {
    const item = Object.assign(new EventEmitter(), {
      getURLChain: () => [url],
      setSavePath: file => fs.writeFileSync(file, bytes),
      getReceivedBytes: () => bytes.length,
    });
    session.emit('will-download', {}, item);
    item.emit('updated');
    item.emit('done', {}, 'completed');
  };
  await client.check();
  const result = await client.download();
  assert.equal(result.installerOpened, true);
  assert.equal(result.downloaded, false);
  assert.equal(client.isHardRequired(), true);
  assert.equal(path.basename(opened[0]), state.files[process.arch === 'arm64' ? 1 : 0].url);
  const { openMacInstaller } = require('../src/services/mac-installer');
  for (const arch of ['x64', 'arm64']) {
    await openMacInstaller(client.electron, { version: latest, files: state.files }, () => {}, () => true, arch);
    assert.equal(path.basename(opened.at(-1)), state.files[arch === 'arm64' ? 1 : 0].url);
  }
  await assert.rejects(openMacInstaller(client.electron, { version: latest, files: state.files },
    () => {}, () => false, 'arm64'), /newer installer/);
  bytes.fill(0);
  assert.match((await client.download()).error, /verification failed/);
  assert.equal(opened.length, 3);
  assert.equal(state.opened.length, 0);
  assert.equal(session.listenerCount('will-download'), 0);
});

test('managed AI and speech send the installed version and propagate HTTP 426 immediately', async t => {
  const state = await setup(t);
  const client = state.create();
  const options = {
    getApiBaseUrl: () => state.base,
    getAccessToken: () => 'test',
    onUpdateRequired: policy => client.applyRequiredUpdate(policy),
  };
  const ai = new ManagedAiClient(options);
  const speech = new CloudSpeechClient(options);
  await assert.rejects(ai.generateText({ text: 'test' }), { code: 'CLIENT_UPDATE_REQUIRED' });
  assert.equal(client.isHardRequired(), true);
  await client.check();
  assert.equal(client.isHardRequired(), false);
  assert.equal((await speech.fetchStatus()).available, false);
  assert.equal(client.isHardRequired(), true);
  await client.check();
  await assert.rejects(speech.startSession(), { code: 'CLIENT_UPDATE_REQUIRED' });
  assert.equal(client.isHardRequired(), true);
  const calls = state.requests.filter(r => !r.url.startsWith('/v1/app/'));
  assert.equal(calls.length, 3);
  for (const call of calls) assert.equal(call.version, require('../package.json').version);
});
