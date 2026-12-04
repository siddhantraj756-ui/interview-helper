const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WhisperInstaller = require('../src/core/whisper-installer');

test('Whisper runtime manager is available for supported desktop platforms', () => {
  const targets = [
    ['win32', 'x64'],
    ['win32', 'arm64'],
    ['darwin', 'x64'],
    ['darwin', 'arm64'],
    ['linux', 'x64'],
    ['linux', 'arm64'],
  ];

  for (const [platform, arch] of targets) {
    const installer = new WhisperInstaller({ platform, arch });
    const distribution = installer._getUvDistribution();
    assert.ok(distribution, `${platform}/${arch} should have a runtime manager`);
    assert.match(distribution.sha256, /^[a-f0-9]{64}$/);
  }
});

test('Whisper setup creates its private environment without system Python', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencluely-whisper-setup-'));
  const calls = [];
  const installer = new WhisperInstaller({
    dataDir,
    platform: 'win32',
    arch: 'x64',
    runExec: async (command, args, options) => {
      calls.push({ command, args, options });
      if (args[0] === 'venv') {
        fs.mkdirSync(path.dirname(installer.venvPaths.python), { recursive: true });
        fs.writeFileSync(installer.venvPaths.python, '');
      }
      if (args[0] === 'pip') {
        fs.writeFileSync(installer.venvPaths.whisper, '');
      }
      return { ok: true, stdout: '', stderr: '' };
    },
  });
  installer._ensureUv = async () => 'uv-test';

  try {
    const result = await installer.install();
    assert.equal(result.ok, true);
    assert.ok(calls.some(({ args }) => args[0] === 'python' && args[1] === 'install'));
    assert.ok(calls.some(({ args }) => args[0] === 'venv'));
    assert.ok(calls.some(({ args }) => args[0] === 'pip' && args.includes('openai-whisper')));

    const pythonInstall = calls.find(({ args }) => args[0] === 'python');
    assert.equal(pythonInstall.options.env.UV_PYTHON_INSTALL_DIR, installer.managedPythonDir);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('unsupported platforms receive a setup error instead of using system Python', async () => {
  const installer = new WhisperInstaller({
    dataDir: os.tmpdir(),
    platform: 'freebsd',
    arch: 'x64',
    runExec: async () => {
      throw new Error('System Python must not be used');
    },
  });

  const result = await installer.install();
  assert.equal(result.ok, false);
  assert.match(result.message, /private Python runtime/i);
});

test('private runtime setup preserves errors with empty messages', async () => {
  const installer = new WhisperInstaller({
    platform: 'win32',
    arch: 'x64',
  });
  installer._ensureUv = async () => {
    throw Object.assign(new Error(''), { code: 'EACCES' });
  };

  const result = await installer.install();

  assert.equal(result.ok, false);
  assert.match(result.logs, /EACCES/);
});
