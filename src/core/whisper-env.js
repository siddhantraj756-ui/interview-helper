const fs = require('node:fs');
const path = require('node:path');

// Python.org builds on macOS can have an empty trust store until the user
// runs Install Certificates.command. Keep HTTPS verification enabled and
// respect any custom certificate paths when Whisper downloads model weights.
function whisperEnv(env = process.env, platform = process.platform) {
  const bundle = '/etc/ssl/cert.pem';
  if (platform === 'darwin' && !env.SSL_CERT_FILE && !env.SSL_CERT_DIR && fs.existsSync(bundle)) {
    return { ...env, SSL_CERT_FILE: bundle };
  }
  return env;
}

// Both Mac builds share the app's virtual environment. Under Rosetta a
// universal Python inherits Electron's architecture, which can differ from
// the installed PyTorch wheel. Prefer native Python on a new installation.
function whisperCommand(command, args, platform = process.platform, arch = process.arch) {
  if (platform !== 'darwin' || !command.includes('/.venv-whisper/bin/')) return [command, args];
  if (arch === 'x64' && !require('electron').app?.runningUnderARM64Translation) return [command, args];

  let target = 'arm64';
  try {
    const lib = path.resolve(path.dirname(command), '../lib');
    const python = fs.readdirSync(lib).find(name => /^python3\.\d+$/.test(name));
    if (!python) return [command, args];
    const packages = path.join(lib, python, 'site-packages');
    const torch = fs.readdirSync(packages).find(name => /^torch-.*\.dist-info$/.test(name));
    if (torch) {
      const wheel = fs.readFileSync(path.join(packages, torch, 'WHEEL'), 'utf8');
      if (/^Tag: .*_x86_64$/m.test(wheel)) target = 'x86_64';
    }
  } catch (_) { /* A new environment may not have site-packages yet. */ }
  if (target === (arch === 'x64' ? 'x86_64' : arch)) return [command, args];
  // Allow an Intel-only Python to keep running through Rosetta.
  const flags = target === 'arm64' ? ['-arm64', '-x86_64'] : ['-x86_64'];
  return ['/usr/bin/arch', [...flags, command, ...args]];
}

module.exports = { whisperEnv, whisperCommand };
