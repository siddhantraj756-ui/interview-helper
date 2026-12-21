'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Unsigned apps cannot use Squirrel.Mac. Use Chromium's download manager and
// the system disk image handler, leaving macOS security checks in place.
async function openMacInstaller(electron, info, progress, compatible, arch = process.arch) {
  const { version, files } = info;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !['arm64', 'x64'].includes(arch)) {
    throw Error('Unsupported macOS update.');
  }
  const name = 'OpenCluely-' + version + (arch === 'arm64' ? '-arm64' : '') + '.dmg';
  const asset = files?.find(file => file.url === name);
  if (!asset?.sha512 || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
    throw Error('Missing compatible Mac installer.');
  }
  const url = 'https://github.com/siddhantraj756-ui/interview-helper/releases/download/v' + version + '/' + name;
  const session = electron.session.fromPartition('opencluely-mac-updates');
  const dir = await fs.promises.mkdtemp(path.join(electron.app.getPath('temp'), 'OpenCluely-'));
  const destination = path.join(dir, name);
  try {
    let timer, start;
    await new Promise((resolve, reject) => {
      let active;
      timer = setTimeout(() => {
        active?.cancel();
        reject(Error('Installer download timed out.'));
      }, 15 * 60 * 1000);
      start = (event, item) => {
        if (item.getURLChain()[0] !== url) {
          event.preventDefault();
          return;
        }
        session.off('will-download', start);
        active = item;
        item.setSavePath(destination);
        item.on('updated', () => {
          const transferred = item.getReceivedBytes();
          if (transferred > asset.size) return item.cancel();
          progress({ transferred, total: asset.size, percent: 100 * transferred / asset.size });
        });
        item.once('done', (_, state) => {
          if (state === 'completed') resolve();
          else reject(Error('Mac installer download failed.'));
        });
      };
      session.on('will-download', start);
      session.downloadURL(url);
    }).finally(() => {
      clearTimeout(timer);
      session.off('will-download', start);
    });
    const hash = crypto.createHash('sha512');
    for await (const chunk of fs.createReadStream(destination)) hash.update(chunk);
    if ((await fs.promises.stat(destination)).size !== asset.size || hash.digest('base64') !== asset.sha512) {
      throw Error('Mac installer verification failed.');
    }
    if (!compatible()) throw Error('A newer installer is required.');
    const error = await electron.shell.openPath(destination);
    if (error) throw Error(error);
  } catch (error) {
    await fs.promises.rm(dir, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { openMacInstaller };
