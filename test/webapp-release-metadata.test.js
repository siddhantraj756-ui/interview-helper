const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(__dirname, '..', 'scripts', 'sync-webapp-release.js');
const sourceWebapp = path.join(__dirname, '..', 'webapp');

function createWebappCopy() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencluely-webapp-'));
  for (const name of ['index.html', 'llms-full.txt', 'sitemap.xml']) {
    fs.copyFileSync(path.join(sourceWebapp, name), path.join(directory, name));
  }
  return directory;
}

test('release metadata sync updates the website version and dates', () => {
  const directory = createWebappCopy();
  try {
    const result = spawnSync(process.execPath, [scriptPath, 'v2.3.4', '2027-01-02', directory], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), /application-version" content="2\.3\.4"/);
    assert.match(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), /"softwareVersion": "2\.3\.4"/);
    assert.match(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), /"dateModified": "2027-01-02"/);
    assert.match(fs.readFileSync(path.join(directory, 'llms-full.txt'), 'utf8'), /Current version: 2\.3\.4/);
    assert.match(fs.readFileSync(path.join(directory, 'llms-full.txt'), 'utf8'), /Last updated: 2027-01-02/);
    assert.match(fs.readFileSync(path.join(directory, 'sitemap.xml'), 'utf8'), /<lastmod>2027-01-02<\/lastmod>/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('release metadata sync rejects invalid versions', () => {
  const directory = createWebappCopy();
  try {
    const before = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');
    const result = spawnSync(process.execPath, [scriptPath, 'latest', '2027-01-02', directory], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), before);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
