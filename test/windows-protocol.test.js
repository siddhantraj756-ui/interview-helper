const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const compiler = process.env.MAKENSIS || path.join(process.env.LOCALAPPDATA || '',
  'electron-builder', 'Cache', 'nsis', 'nsis-3.0.4.1', 'makensis.exe');

test('Windows uninstaller preserves upgrades and other owners, removes its own callback', {
  skip: process.platform !== 'win32' || !fs.existsSync(compiler) ? 'Requires Windows and NSIS (set MAKENSIS)' : false,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-protocol-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixture = randomUUID();
  const original = fs.readFileSync(path.join(__dirname, '../scripts/post-install-nsis.nsh'), 'utf8');
  // Run the actual hook under an isolated key, never in the registered URL handlers.
  const key = 'Software\\Classes\\opencluely';
  assert.ok(original.includes(key));
  const hook = original.replaceAll(key, 'Software\\OpenCluelyProtocolTest-' + fixture + '\\Protocol');
  assert.doesNotMatch(hook, /Software\\Classes/i);
  fs.writeFileSync(path.join(dir, 'hook.nsh'), hook);
  fs.copyFileSync(path.join(__dirname, 'windows-protocol.nsi'), path.join(dir, 'test.nsi'));
  const options = { cwd: dir, windowsHide: true, timeout: 30000 };
  execFileSync(compiler, ['/V2', '/DFIXTURE=' + fixture, 'test.nsi'], options);
  execFileSync(path.join(dir, 'hook-test.exe'), [], options);
});
