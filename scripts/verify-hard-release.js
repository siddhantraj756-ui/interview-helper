'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { appendFileSync } = require('node:fs');
const yaml = require('js-yaml');
const { latest } = require('./require-update');
const { version } = require('../package.json');

async function verify(tag) {
  const { assets, fingerprint } = await latest(tag);
  const byName = new Map(assets.map(asset => [asset.name, asset]));
  const checksums = new Map();

  async function download(name, sha512) {
    const asset = byName.get(name);
    assert.ok(asset && asset.state === 'uploaded' && asset.size > 0, 'Missing ' + name);
    const response = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(240000) });
    assert.ok(response.ok, 'Download failed for ' + name);
    const small = /\.(yml|txt)$/.test(name);
    const content = [];
    const sha = createHash('sha256');
    const feedHash = createHash('sha512');
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      sha.update(chunk);
      feedHash.update(chunk);
      if (small) {
        assert.ok(size <= 1048576);
        content.push(chunk);
      }
    }
    assert.equal(size, asset.size, name);
    const hash = sha.digest('hex');
    assert.equal('sha256:' + hash, asset.digest, name);
    if (sha512 !== undefined) assert.equal(feedHash.digest('base64'), sha512, name);
    if (checksums.has(name)) assert.equal(hash, checksums.get(name), name);
    console.log('Verified ' + name);
    return Buffer.concat(content).toString();
  }

  for (const line of (await download('SHA256SUMS.txt')).trim().split(/\r?\n/)) {
    const [hash, name] = line.split(/\s+/);
    assert.match(hash, /^[a-f0-9]{64}$/);
    checksums.set(name, hash);
  }

  const base = 'OpenCluely-' + version;
  const windows = 'OpenCluely-Setup-' + version + '.exe';
  const feeds = {
    'latest.yml': [windows],
    'latest-linux.yml': [base + '.AppImage', 'opencluely_' + version + '_amd64.deb'],
    'latest-mac.yml': [base + '-mac.zip', base + '.dmg', base + '-arm64-mac.zip', base + '-arm64.dmg'],
  };
  for (const [name, expected] of Object.entries(feeds)) {
    // The checksum manifest is published before macOS is attached.
    if (name !== 'latest-mac.yml') {
      for (const file of [name, ...expected]) assert.ok(checksums.has(file), 'Missing checksum for ' + file);
    }
    const feed = yaml.load(await download(name));
    assert.equal(feed.version, version);
    assert.deepEqual(feed.files.map(file => file.url).sort(), [...expected].sort());
    assert.equal(feed.path, expected[0]);
    assert.equal(feed.sha512, feed.files.find(file => file.url === feed.path).sha512);
    for (const file of feed.files) {
      assert.equal(file.size, byName.get(file.url)?.size);
      assert.ok(file.sha512);
      await download(file.url, file.sha512);
    }
  }
  assert.ok(checksums.has(windows + '.blockmap'));
  await download(windows + '.blockmap');
  return fingerprint;
}

module.exports = { verify };
if (require.main === module) verify(process.env.GITHUB_REF_NAME || 'v' + version).then(fingerprint => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'fingerprint=' + fingerprint + '\n');
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
