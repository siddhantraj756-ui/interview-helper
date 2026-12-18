'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

function readFeed(dir, file, version) {
  const feed = yaml.load(fs.readFileSync(path.join(dir, file), 'utf8'));
  if (feed?.version !== version || !Array.isArray(feed.files) || !feed.files.length) {
    throw new Error(`Expected ${file} for version ${version} with downloadable files`);
  }
  return feed;
}

async function verifyWindowsFeed(dir, version) {
  const feed = readFeed(dir, 'latest.yml', version);
  const installer = `OpenCluely-Setup-${version}.exe`;
  const entry = feed.files[0];
  if (entry.url !== installer || feed.path !== installer) {
    throw new Error(`latest.yml must point to ${installer}`);
  }
  const hash = crypto.createHash('sha512');
  for await (const chunk of fs.createReadStream(path.join(dir, installer))) hash.update(chunk);
  if (hash.digest('base64') !== entry.sha512 || feed.sha512 !== entry.sha512) {
    throw new Error(`latest.yml checksum mismatch for ${installer}`);
  }
}

// Sequential DMG builds both write latest-mac.yml. Keep the x64 legacy path
// and include both sets of files for electron-updater's architecture selection.
function mergeMacFeeds(dir, version) {
  const x64 = readFeed(dir, 'latest-mac.yml', version);
  const arm64 = readFeed(dir, 'arm64-mac.yml', version);
  if (!x64.files.some(f => f.url.endsWith('.zip') && !f.url.includes('arm64')) ||
      !arm64.files.some(f => f.url.endsWith('.zip') && f.url.includes('arm64'))) {
    throw new Error('Expected both x64 and arm64 macOS update archives');
  }
  x64.files.push(...arm64.files);
  fs.writeFileSync(path.join(dir, 'latest-mac.yml'), yaml.dump(x64, { lineWidth: -1 }));
}

if (require.main === module) {
  const { version } = require('../package.json');
  const target = process.argv[2];
  if (target === 'mac') mergeMacFeeds('dist', version);
  else if (target === 'win') verifyWindowsFeed('dist', version).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  else throw new Error('Expected win or mac');
}

module.exports = { verifyWindowsFeed, mergeMacFeeds };
