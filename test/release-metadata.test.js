'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const yaml = require('js-yaml');
const { verifyWindowsFeed, mergeMacFeeds } = require('../scripts/release-metadata');

function temporaryBuild(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencluely-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('release workflow transports updater metadata from each build to GitHub', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/release.yml'), 'utf8');
  const { jobs } = yaml.load(workflow);
  const builds = jobs.build.strategy.matrix.include;
  const win = builds.find(b => b.script === 'win').artifact_glob;
  assert.match(win, /dist\/latest\.yml/);
  assert.match(win, /\.exe\.blockmap/);
  assert.match(builds.find(b => b.script === 'linux').artifact_glob, /latest-linux/);
  assert.ok(jobs.build.steps.some(step => step.run?.includes('release-metadata.js win')));
  assert.ok(jobs.release.steps.some(step => step.run?.includes('-s release/latest.yml')));
  assert.ok(jobs['build-macos'].steps.some(step => step.with?.path?.includes('dist/latest-mac.yml')));
  assert.ok(jobs['release-macos'].steps.some(step => step.with?.files?.includes('latest-mac.yml')));
});

test('Windows feed must match the version, installer name and installer bytes', async t => {
  const dir = temporaryBuild(t);
  const file = path.join(dir, 'latest.yml');
  const installer = 'OpenCluely-Setup-1.0.27.exe';
  const sha512 = crypto.createHash('sha512').update('fixture').digest('base64');
  const feed = { version: '1.0.27', path: installer, sha512, files: [{ url: installer, sha512 }] };
  await assert.rejects(verifyWindowsFeed(dir, '1.0.27'), /ENOENT/);
  fs.writeFileSync(path.join(dir, installer), 'fixture');
  fs.writeFileSync(file, yaml.dump(feed));
  await verifyWindowsFeed(dir, '1.0.27');
  await assert.rejects(verifyWindowsFeed(dir, '1.0.28'), /Expected latest.yml/);
  fs.writeFileSync(path.join(dir, installer), 'wrong bytes');
  await assert.rejects(verifyWindowsFeed(dir, '1.0.27'), /checksum mismatch/);
  feed.files[0].url = 'portable.exe';
  fs.writeFileSync(file, yaml.dump(feed));
  await assert.rejects(verifyWindowsFeed(dir, '1.0.27'), /must point to/);
});

test('macOS feed retains both architecture archives after sequential builds', t => {
  const dir = temporaryBuild(t);
  for (const arch of ['arm64', 'x64']) {
    const file = arch === 'arm64' ? 'arm64-mac.yml' : 'latest-mac.yml';
    const url = `OpenCluely-1.0.27-${arch}-mac.zip`;
    fs.writeFileSync(path.join(dir, file), yaml.dump({ version: '1.0.27', path: url, files: [{ url }] }));
  }
  mergeMacFeeds(dir, '1.0.27');
  const merged = yaml.load(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8'));
  assert.deepEqual(merged.files.map(f => f.url), [
    'OpenCluely-1.0.27-x64-mac.zip', 'OpenCluely-1.0.27-arm64-mac.zip',
  ]);
});
