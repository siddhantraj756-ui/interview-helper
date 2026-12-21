'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { compareSemver } = require('../core/semver');
const { openMacInstaller } = require('./mac-installer');
const logger = require('../core/logger').createServiceLogger('APP_UPDATE');
const RELEASE_URL = 'https://github.com/siddhantraj756-ui/interview-helper/releases/latest';
const REQUIRED_MESSAGE = 'This app version is no longer supported. Update to continue.';

function validVersion(value) {
  return typeof value === 'string' && /^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/i.test(value);
}

function requestJson(urlString, { timeoutMs = 12000 } = {}) {
  const url = new URL(urlString);
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = {};
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch (_) {
            json = { raw };
          }
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            body: json,
          });
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('timeout'));
    });
    req.end();
  });
}

class AppUpdateService {
  constructor({
    getApiBaseUrl,
    platform = process.platform,
    macNativeUpdates = require('../../package.json').macNativeUpdates === true,
    electron = require('electron'),
    getUpdater = () => require('electron-updater').autoUpdater,
  } = {}) {
    this.electron = electron;
    this.isMac = platform === 'darwin';
    this.useMacInstaller = this.isMac && !macNativeUpdates;
    this.getUpdater = getUpdater;
    this.getApiBaseUrl = getApiBaseUrl || (() => process.env.OPENCLUELY_API_URL || '');
    this.status = this._emptyStatus();
    this._listeners = new Set();
    this._updater = null;
    this._checking = null;
    this._downloadInFlight = false;
    this._downloadedVersion = null;
    this._policyRevision = 0;
    this._cacheFile = electron.app?.isPackaged
      ? path.join(electron.app.getPath('userData'), 'app-update-minimum.json')
      : null;
    this._restoreMinimum();
  }

  _emptyStatus() {
    return {
      currentVersion: this.getCurrentVersion(),
      updateRequired: 'none', // none | soft | hard
      minimumVersion: null,
      latestVersion: null,
      releaseUrl: RELEASE_URL,
      message: null,
      updaterAvailable: false,
      downloaded: false,
      downloading: false,
      downloadProgress: null,
      error: null,
      checkedAt: null,
      policySource: null,
    };
  }

  getCurrentVersion() {
    try {
      return this.electron.app.getVersion();
    } catch (_) {
      try {
        return require('../../package.json').version;
      } catch (_) {
        return '0.0.0';
      }
    }
  }

  _apiBase() {
    return String(this.getApiBaseUrl() || '').replace(/\/$/, '');
  }

  _restoreMinimum() {
    if (!this._cacheFile) return;
    try {
      const { base, minimumVersion } = JSON.parse(fs.readFileSync(this._cacheFile, 'utf8'));
      if (base === this._apiBase() && validVersion(minimumVersion)
          && compareSemver(this.getCurrentVersion(), minimumVersion) < 0) {
        Object.assign(this.status, {
          updateRequired: 'hard', minimumVersion, message: REQUIRED_MESSAGE, policySource: 'cache',
        });
      }
    } catch (error) {
      if (error.code !== 'ENOENT') logger.warn('Could not read saved update minimum', { error: error.message });
    }
  }

  _saveMinimum(minimumVersion) {
    if (!this._cacheFile) return;
    try {
      if (!minimumVersion) {
        fs.rmSync(this._cacheFile, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(this._cacheFile), { recursive: true });
      const tmp = this._cacheFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ base: this._apiBase(), minimumVersion }));
      fs.renameSync(tmp, this._cacheFile);
    } catch (error) {
      logger.warn('Could not save update minimum', { error: error.message });
    }
  }

  // A managed request can discover a cutover between periodic checks.
  applyRequiredUpdate(policy) {
    if (policy?.updateRequired !== 'hard' || !validVersion(policy.minimumVersion)
        || compareSemver(this.getCurrentVersion(), policy.minimumVersion) >= 0) return;
    this._policyRevision++;
    this._saveMinimum(policy.minimumVersion);
    // An installer downloaded before a new cutover may no longer be usable.
    if (this._downloadedVersion && compareSemver(this._downloadedVersion, policy.minimumVersion) < 0) {
      this._downloadedVersion = null;
      this._updater.autoInstallOnAppQuit = false;
    }
    this._setStatus({
      updateRequired: 'hard',
      downloaded: !!this._downloadedVersion,
      minimumVersion: policy.minimumVersion,
      latestVersion: policy.latestVersion || null,
      releaseUrl: policy.releaseUrl || RELEASE_URL,
      message: policy.message || REQUIRED_MESSAGE,
      policySource: 'api',
      error: null,
    });
  }

  getStatus() {
    return { ...this.status };
  }

  isHardRequired() {
    return this.status.updateRequired === 'hard';
  }

  getHardBlockMessage() {
    if (!this.isHardRequired()) return null;
    return (
      this.status.message ||
      `OpenCluely ${this.status.minimumVersion || 'a newer build'} is required. Update the app to continue.`
    );
  }

  getHardBlock() {
    if (!this.isHardRequired()) return null;
    return {
      ok: false,
      code: 'CLIENT_UPDATE_REQUIRED',
      error: this.getHardBlockMessage(),
      update: this.getStatus(),
    };
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit() {
    const snapshot = this.getStatus();
    for (const listener of this._listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        logger.warn('Update listener failed', { error: error.message });
      }
    }
  }

  _setStatus(patch) {
    this.status = { ...this.status, ...patch, currentVersion: this.getCurrentVersion() };
    this._emit();
    return this.getStatus();
  }

  async check() {
    if (this._checking) return this._checking;
    if (this._downloadInFlight) return this.getStatus();
    this._checking = this._runCheck()
      .catch((error) => {
        logger.warn('Update check failed', { error: error.message });
        return this._setStatus({
          error: error.message,
          checkedAt: new Date().toISOString(),
        });
      })
      .finally(() => {
        this._checking = null;
      });
    return this._checking;
  }

  async _runCheck() {
    const currentVersion = this.getCurrentVersion();
    const revision = this._policyRevision;
    let policy = null;
    const base = this._apiBase();
    if (base) {
      try {
        const url = `${base}/v1/app/version?current=${encodeURIComponent(currentVersion)}`;
        const res = await requestJson(url);
        const body = res.body;
        if (res.ok && body?.ok === true && validVersion(body.minimumVersion)
            && ['none', 'soft', 'hard'].includes(body.updateRequired)
            && (body.updateRequired === 'hard') === (compareSemver(currentVersion, body.minimumVersion) < 0)
            && revision === this._policyRevision) {
          policy = body;
          if (body.updateRequired === 'hard') this.applyRequiredUpdate(body);
        }
      } catch (error) {
        logger.info('Version policy API unreachable; continuing with updater check', {
          error: error.message,
        });
      }
    }

    const checkedRevision = this._policyRevision;
    let updaterVersion = null;
    let feedAvailable = false;
    if (this.electron.app?.isPackaged && !this._downloadInFlight) {
      try {
        const result = await this._ensureUpdater().checkForUpdates();
        const version = result?.updateInfo?.version;
        feedAvailable = validVersion(version);
        if (feedAvailable && result.isUpdateAvailable !== false) updaterVersion = version;
      } catch (error) {
        logger.info('electron-updater check skipped/failed', { error: error.message });
      }
    }

    // Only a valid response can relax a known minimum. A newer HTTP 426
    // takes priority over a check that was already in flight.
    if (checkedRevision !== this._policyRevision) policy = null;
    const cached = !policy && this.isHardRequired();
    const active = policy || (cached ? this.status : null);
    const hard = active?.updateRequired === 'hard';
    if (policy && !hard && this.isHardRequired()) this._saveMinimum(null);
    const minimumVersion = active?.minimumVersion || null;
    const latestVersion = [active?.latestVersion, updaterVersion, hard && minimumVersion]
      .filter(validVersion)
      .sort((a, b) => compareSemver(b, a))[0] || null;
    const newer = latestVersion && compareSemver(currentVersion, latestVersion) < 0;
    const updateRequired = hard ? 'hard' : newer ? 'soft' : 'none';
    const updaterAvailable = !!updaterVersion && compareSemver(currentVersion, updaterVersion) < 0
      && (!hard || compareSemver(updaterVersion, minimumVersion) >= 0);
    const checkFailed = !feedAvailable && !active?.latestVersion && !hard
      && (!policy || this.electron.app?.isPackaged);

    return this._setStatus({
      updateRequired,
      installerOpened: false,
      minimumVersion,
      latestVersion,
      releaseUrl: active?.releaseUrl || RELEASE_URL,
      message:
        updateRequired === 'hard'
          ? active.message || REQUIRED_MESSAGE
          : updateRequired === 'soft'
            ? active?.message || 'A newer OpenCluely release is available.'
            : null,
      updaterAvailable,
      downloaded: updateRequired === 'none' ? false : this.status.downloaded,
      error: checkFailed ? 'Could not check for updates. Try again later.' : null,
      checkedAt: new Date().toISOString(),
      policySource: policy ? 'api' : cached ? 'cache' : 'local',
    });
  }

  _ensureUpdater() {
    if (this._updater) return this._updater;
    if (!this.electron.app?.isPackaged) return null;
    const autoUpdater = this.getUpdater();
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    try {
      autoUpdater.setFeedURL({
        provider: 'github',
        owner: 'siddhantraj756-ui',
        repo: 'interview-helper',
      });
    } catch (_) { /* already configured */ }

    autoUpdater.on('download-progress', (progress) => {
      this._setStatus({
        downloading: true,
        downloadProgress: {
          percent: progress.percent,
          transferred: progress.transferred,
          total: progress.total,
          bytesPerSecond: progress.bytesPerSecond,
        },
      });
    });
    autoUpdater.on('update-downloaded', (info) => {
      this._downloadInFlight = false;
      const version = info?.version;
      const compatible = validVersion(version)
        && (!this.isHardRequired() || compareSemver(version, this.status.minimumVersion) >= 0);
      this._downloadedVersion = compatible ? version : null;
      autoUpdater.autoInstallOnAppQuit = compatible;
      this._setStatus({
        downloading: false,
        downloaded: compatible,
        downloadProgress: null,
        message: compatible ? 'Update downloaded. Restart to install.' : REQUIRED_MESSAGE,
      });
    });
    autoUpdater.on('error', (error) => {
      this._downloadInFlight = false;
      if (this.isMac) this._downloadedVersion = null;
      this._setStatus({
        downloaded: this.isMac ? false : this.status.downloaded,
        downloading: false,
        error: error?.message || String(error),
      });
    });

    this._updater = autoUpdater;
    return this._updater;
  }

  async download() {
    if (!this.electron.app?.isPackaged) {
      return this.openReleasePage();
    }
    const updater = this._ensureUpdater();
    if (!updater) {
      return this.openReleasePage();
    }
    if (this._downloadInFlight) {
      return this.getStatus();
    }
    this._downloadInFlight = true;
    this._setStatus({ downloading: true, error: null, installerOpened: false });
    try {
      // Ensure we know about the update first.
      const result = await updater.checkForUpdates();
      const version = result?.updateInfo?.version;
      if (!validVersion(version) || result.isUpdateAvailable === false
          || compareSemver(this.getCurrentVersion(), version) >= 0
          || (this.isHardRequired() && compareSemver(version, this.status.minimumVersion) < 0)) {
        throw new Error('No compatible installer is available from the update feed.');
      }
      if (this.useMacInstaller) {
        await openMacInstaller(this.electron, result.updateInfo,
          downloadProgress => this._setStatus({ downloadProgress }),
          () => !this.isHardRequired() || compareSemver(version, this.status.minimumVersion) >= 0);
        this._downloadInFlight = false;
        return this._setStatus({
          downloading: false, downloadProgress: null, installerOpened: true,
          message: 'Quit OpenCluely, drag the new app into Applications, then reopen it.',
        });
      }
      await updater.downloadUpdate();
      return this.getStatus();
    } catch (error) {
      this._downloadInFlight = false;
      this._setStatus({
        downloading: false,
        error: error.message,
      });
      if (!this.isMac) await this.openReleasePage();
      return this.getStatus();
    }
  }

  async install() {
    if (!this.electron.app?.isPackaged) {
      return this.openReleasePage();
    }
    const updater = this._ensureUpdater();
    if (!updater || !this.status.downloaded) {
      return this.download();
    }
    // Quits and installs; never returns in success path.
    updater.quitAndInstall(false, true);
    return this.getStatus();
  }

  async openReleasePage() {
    const url = /^https?:\/\//i.test(this.status.releaseUrl) ? this.status.releaseUrl : RELEASE_URL;
    await this.electron.shell.openExternal(url);
    return { ok: true, url };
  }
}

module.exports = AppUpdateService;
