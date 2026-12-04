/**
 * Whisper detection and install helpers.
 *
 * Used by the onboarding wizard to:
 *   - Probe whether the Whisper CLI is available
 *   - Install Whisper into a private, app-managed Python environment
 *   - Stream live progress so the wizard can paint install output
 *
 * Why a venv on every platform:
 *   - Windows: avoids needing admin rights to install into system Python
 *   - Linux (PEP 668): pip refuses to install into externally-managed
 *     environments on Ubuntu 23.04+, Debian 12+, Fedora 38+, etc.
 *   - macOS: keeps system Python untouched; respects Homebrew isolation
 *
 * All shell calls are timeouts-bounded and stream stdout/stderr live
 * via the optional `onProgress` callback so the UI can show real-time
 * install output instead of a frozen spinner.
 */

const { spawn } = require('child_process');
const crypto = require('crypto');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PROBE_TIMEOUT_MS = 30000; // first `import whisper` (torch) is slow on a cold cache
const INSTALL_TIMEOUT_MS = 3600000;
const UV_VERSION = '0.13.12';
const MANAGED_PYTHON_VERSION = '3.11';
const UV_DISTRIBUTIONS = {
  'win32:x64': {
    target: 'x86_64-pc-windows-msvc',
    sha256: '12c4aa5774d2924cbc8b9b7a6b351951f9dfc5d7f11995742ed558434114bd1d',
    extension: 'zip',
  },
  'win32:arm64': {
    target: 'aarch64-pc-windows-msvc',
    sha256: '7c824762c7e6b38f30b3284876b58aa891373e67b759f9b70e0dfc2b4d2e2765',
    extension: 'zip',
  },
  'darwin:x64': {
    target: 'x86_64-apple-darwin',
    sha256: 'ed4e96c5b2c69dc1d3f0866ad5e3b659eeb6bd3e0f2dcf60b7c7d8fa39e77e72',
    extension: 'tar.gz',
  },
  'darwin:arm64': {
    target: 'aarch64-apple-darwin',
    sha256: 'd905e1a64548255c3ed1235fc933e5f7d0d5b7351d2b458c715d47577fe1412c',
    extension: 'tar.gz',
  },
  'linux:x64': {
    target: 'x86_64-unknown-linux-gnu',
    sha256: '0bc2e0afabc7791518b20545e54bc5dec8c401b4063ce4b5060133a73210f8ee',
    extension: 'tar.gz',
  },
  'linux:arm64': {
    target: 'aarch64-unknown-linux-gnu',
    sha256: '33566e9a9736a658745e843cae59e9d749c46b370ec1a96394a1bbae4cfc64bc',
    extension: 'tar.gz',
  },
};

function formatError(error) {
  const stack = error && typeof error.stack === 'string' ? error.stack.trim() : '';
  const message = error && typeof error.message === 'string' ? error.message.trim() : '';
  const code = error && error.code ? `Error code: ${error.code}` : '';
  return [stack || message, code].filter(Boolean).join('\n') || String(error || 'Unknown error');
}

function downloadVerifiedFile(url, destination, expectedSha256, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let output = null;
    let received = 0;
    let lastProgressMb = -1;
    const hash = crypto.createHash('sha256');

    const finishError = (error) => {
      if (settled) return;
      settled = true;
      if (output) output.destroy();
      fs.unlink(destination, () => reject(error));
    };

    let request;
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.protocol !== 'https:') {
        finishError(new Error('Secure HTTPS is required to download the runtime.'));
        return;
      }

      request = https.get(parsedUrl, {
        headers: { 'User-Agent': 'OpenCluely' },
      }, (response) => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          if (redirects >= 5) {
            finishError(new Error('Too many redirects while downloading the runtime.'));
            return;
          }
          const nextUrl = new URL(response.headers.location, parsedUrl).toString();
          downloadVerifiedFile(nextUrl, destination, expectedSha256, onProgress, redirects + 1)
            .then((result) => {
              if (!settled) {
                settled = true;
                resolve(result);
              }
            })
            .catch(finishError);
          return;
        }

        if (status !== 200) {
          response.resume();
          finishError(new Error(`Runtime download failed with HTTP ${status}.`));
          return;
        }

        const total = Number(response.headers['content-length']) || 0;
        if (total > 100 * 1024 * 1024) {
          response.resume();
          finishError(new Error('The runtime download is larger than expected.'));
          return;
        }

        output = fs.createWriteStream(destination, { flags: 'wx' });
        output.on('error', finishError);
        response.on('data', (chunk) => {
          received += chunk.length;
          if (received > 100 * 1024 * 1024) {
            finishError(new Error('The runtime download is larger than expected.'));
            response.destroy();
            return;
          }
          hash.update(chunk);
          const downloadedMb = Math.floor(received / (1024 * 1024));
          if (downloadedMb > lastProgressMb && typeof onProgress === 'function') {
            lastProgressMb = downloadedMb;
            onProgress(`Downloading secure runtime manager (${downloadedMb} MB)...`);
          }
        });
        response.on('error', finishError);
        response.pipe(output);
        output.on('finish', () => {
          output.close(() => {
            if (settled) return;
            const actualSha256 = hash.digest('hex');
            if (actualSha256 !== expectedSha256) {
              finishError(new Error('Runtime verification failed. Please retry the setup.'));
              return;
            }
            settled = true;
            resolve({ sha256: actualSha256 });
          });
        });
      });
    } catch (error) {
      finishError(error);
      return;
    }

    if (request) {
      request.setTimeout(30000, () => request.destroy(new Error('Runtime download timed out.')));
      request.on('error', finishError);
    }
  });
}

/**
 * Run a command, streaming stdout/stderr lines to `onProgress` as they
 * arrive. Resolves with the full result once the process exits.
 */
function runExec(cmd, args, { timeout = PROBE_TIMEOUT_MS, onProgress, env = {} } = {}) {
  const log = (line) => {
    if (typeof onProgress === 'function' && line) {
      try { onProgress(line); } catch (_) { /* swallow handler errors */ }
    }
  };

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    // Use `spawn` (not `execFile`) so we can stream stdout/stderr line
    // by line instead of buffering the entire pip run.
    let child;
    try {
      child = spawn(cmd, args, {
        windowsHide: true,
        env: {
          ...process.env,
          ...env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
        },
      });
    } catch (e) {
      finish({ ok: false, error: e.message, stderr: e.message, stdout: '', code: null });
      return;
    }

    let stdoutBuf = '';
    let stderrBuf = '';

    const handleChunk = (buf, isErr) => {
      buf.data += buf.chunk;
      const lines = buf.data.split(/\r?\n/);
      buf.data = lines.pop() ?? '';
      for (const line of lines) {
        if (line.length === 0) continue;
        if (isErr) stderrBuf += (stderrBuf ? '\n' : '') + line;
        else stdoutBuf += (stdoutBuf ? '\n' : '') + line;
        log(line);
      }
    };

    const outBuf = { data: '', chunk: '' };
    const errBuf = { data: '', chunk: '' };
    child.stdout.on('data', (chunk) => { outBuf.chunk = chunk.toString('utf8'); handleChunk(outBuf, false); });
    child.stderr.on('data', (chunk) => { errBuf.chunk = chunk.toString('utf8'); handleChunk(errBuf, true); });

    const killTimer = setTimeout(() => {
      log(`! Command timed out after ${timeout}ms — killing`);
      try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
      finish({
        ok: false,
        timeout: true,
        stdout: stdoutBuf,
        stderr: (stderrBuf + (stderrBuf ? '\n' : '') + 'Timed out').trim(),
        error: `Timeout after ${timeout}ms: ${cmd} ${args.join(' ')}`,
        code: null,
      });
    }, timeout);

    child.on('error', (err) => {
      clearTimeout(killTimer);
      log(`! Spawn error: ${err.message}`);
      finish({
        ok: false,
        stdout: stdoutBuf,
        stderr: stderrBuf || err.message,
        error: err.message,
        code: err.code ?? null,
      });
    });

    child.on('close', (code, signal) => {
      clearTimeout(killTimer);
      // Flush any trailing partial line
      if (outBuf.data) { stdoutBuf += (stdoutBuf ? '\n' : '') + outBuf.data; log(outBuf.data); }
      if (errBuf.data) { stderrBuf += (stderrBuf ? '\n' : '') + errBuf.data; log(errBuf.data); }

      if (code === 0) {
        finish({ ok: true, code, stdout: stdoutBuf, stderr: stderrBuf });
      } else {
        finish({
          ok: false,
          code,
          signal,
          stdout: stdoutBuf,
          stderr: stderrBuf,
          error: `Exited with code ${code}${signal ? ` (signal ${signal})` : ''}`,
        });
      }
    });
  });
}

class WhisperInstaller {
  constructor(options = {}) {
    this.cwd = options.cwd || process.cwd();
    // Persistent data directory for the virtual environment. In packaged
    // builds process.cwd() is not stable (AppImage mount dirs change,
    // system install dirs may be read-only), so we default to userData.
    this.dataDir = options.dataDir || this.cwd;
    this.platform = options.platform || process.platform;
    this.arch = options.arch || process.arch;
    this.runExec = options.runExec || runExec;
  }

  // ─────────────────────────────────────────────────────────────────
  // Paths
  // ─────────────────────────────────────────────────────────────────

  get venvPath() {
    return path.join(this.dataDir, '.venv-whisper');
  }

  /**
   * Stable, absolute directory for downloaded model weights. Lives alongside
   * the venv under the persistent data dir (userData in packaged builds) so
   * the download location and the transcription `--model_dir` always agree.
   * A relative WHISPER_MODEL_DIR resolved against an unstable cwd was the
   * cause of models being "downloaded" but not found at transcribe time.
   */
  get modelDir() {
    return path.join(this.dataDir, '.whisper-models');
  }

  get managedPythonDir() {
    return path.join(this.dataDir, '.python-versions');
  }

  get uvCacheDir() {
    return path.join(this.dataDir, '.uv-cache');
  }

  _getUvDistribution() {
    const distribution = UV_DISTRIBUTIONS[`${this.platform}:${this.arch}`];
    if (!distribution) return null;
    return {
      ...distribution,
      archiveName: `uv-${distribution.target}.${distribution.extension}`,
      executableName: this.platform === 'win32' ? 'uv.exe' : 'uv',
    };
  }

  async _ensureUv(onProgress) {
    const distribution = this._getUvDistribution();
    if (!distribution) {
      throw new Error(`Automatic Whisper setup is not available for ${this.platform}/${this.arch}.`);
    }

    const installDir = path.join(this.dataDir, '.uv', UV_VERSION, distribution.target);
    const executablePath = path.join(installDir, distribution.executableName);
    if (fs.existsSync(executablePath)) {
      const verification = await this.runExec(executablePath, ['--version'], {
        timeout: 15000,
      });
      if (verification.ok && verification.stdout.includes(UV_VERSION)) {
        return executablePath;
      }
      fs.rmSync(executablePath, { force: true });
    }

    fs.mkdirSync(this.dataDir, { recursive: true });
    const workDir = fs.mkdtempSync(path.join(this.dataDir, '.whisper-setup-'));
    const archivePath = path.join(workDir, distribution.archiveName);
    const extractDir = path.join(workDir, 'extracted');
    const downloadUrl = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${distribution.archiveName}`;

    try {
      if (typeof onProgress === 'function') {
        onProgress('Preparing the secure Python runtime manager...');
        onProgress('→ Downloading the private runtime manager from GitHub...');
      }
      await downloadVerifiedFile(downloadUrl, archivePath, distribution.sha256, onProgress);
      fs.mkdirSync(extractDir, { recursive: true });

      if (typeof onProgress === 'function') {
        onProgress('→ Extracting the private runtime manager...');
      }
      const extractResult = this.platform === 'win32'
        ? await this.runExec('tar', ['-xf', archivePath, '-C', extractDir], {
          timeout: 60000,
          onProgress,
        })
        : await this.runExec('tar', ['-xzf', archivePath, '-C', extractDir], {
          timeout: 60000,
          onProgress,
        });
      if (!extractResult.ok) {
        const details = [extractResult.stderr, extractResult.error].filter(Boolean).join('\n');
        throw new Error(
          `Could not unpack the verified runtime manager.${details ? `\n${details}` : ` Exit code: ${extractResult.code ?? 'unknown'}.`}`
        );
      }

      const extractedExecutable = this.platform === 'win32'
        ? path.join(extractDir, distribution.executableName)
        : path.join(extractDir, `uv-${distribution.target}`, distribution.executableName);
      if (!fs.existsSync(extractedExecutable)) {
        throw new Error('The verified runtime manager archive was incomplete.');
      }

      fs.mkdirSync(installDir, { recursive: true });
      fs.copyFileSync(extractedExecutable, executablePath);
      if (this.platform !== 'win32') {
        fs.chmodSync(executablePath, 0o755);
      }

      const verification = await this.runExec(executablePath, ['--version'], {
        timeout: 15000,
      });
      if (!verification.ok || !verification.stdout.includes(UV_VERSION)) {
        throw new Error('The runtime manager could not be started.');
      }
      return executablePath;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * Inside the venv:
   *   - macOS/Linux: bin/whisper, bin/python, bin/pip
   *   - Windows:     Scripts\whisper.exe, Scripts\python.exe, Scripts\pip.exe
   */
  get venvPaths() {
    const bin = this.platform === 'win32' ? 'Scripts' : 'bin';
    const ext = this.platform === 'win32' ? '.exe' : '';
    const dir = path.join(this.venvPath, bin);
    return {
      dir,
      python: path.join(dir, `python${ext}`),
      pip: path.join(dir, `pip${ext}`),
      whisper: path.join(dir, `whisper${ext}`),
    };
  }

  // ─────────────────────────────────────────────────────────────────
  // Detection
  // ─────────────────────────────────────────────────────────────────

  async detect() {
    // 1. Honor WHISPER_COMMAND env if user has it set already
    const fromEnv = (process.env.WHISPER_COMMAND || '').trim();
    if (fromEnv) {
      const parsed = this._parseCommandString(fromEnv);
      if (parsed && parsed.length > 0) {
        // eslint-disable-next-line no-await-in-loop
        const probe = await this._probe(parsed);
        if (probe.ok) {
          return {
            found: true,
            command: fromEnv,
            version: probe.version,
            source: 'env',
          };
        }
      }
    }

    // 2. Probe a list of likely candidates
    const candidates = this._candidateCommands();
    for (const candidate of candidates) {
      // eslint-disable-next-line no-await-in-loop
      const probe = await this._probe(candidate);
      if (probe.ok) {
        const joined = candidate.join(' ');
        return {
          found: true,
          command: joined.includes(' ') && !joined.startsWith('"')
            ? `"${candidate[0]}" ${candidate.slice(1).join(' ')}`
            : joined,
          version: probe.version,
          source: 'probe',
        };
      }
    }

    return { found: false, command: null, version: null, source: 'none' };
  }

  // ─────────────────────────────────────────────────────────────────
  // Install
  // ─────────────────────────────────────────────────────────────────

  /**
   * Set up an app-private Python runtime and install Whisper without relying
   * on Python being installed globally.
   */
  async install({ onProgress } = {}) {
    const log = (line) => {
      if (typeof onProgress === 'function') onProgress(line);
    };
    const vp = this.venvPaths;
    let uvPath;
    try {
      uvPath = await this._ensureUv(log);
    } catch (error) {
      const message = 'Could not prepare the private Python runtime. Check your internet connection and try again.';
      log(`! ${message}`);
      return { ok: false, command: null, message, logs: formatError(error) };
    }

    const runtimeEnv = {
      UV_PYTHON_INSTALL_DIR: this.managedPythonDir,
      UV_PYTHON_BIN_DIR: path.join(this.managedPythonDir, 'bin'),
      UV_CACHE_DIR: this.uvCacheDir,
      UV_PYTHON_DOWNLOADS: 'automatic',
      UV_SYSTEM_CERTS: '1',
    };

    if (!fs.existsSync(vp.python)) {
      log('→ Downloading the private Python runtime (one-time setup)...');
      const pythonResult = await this.runExec(uvPath, ['python', 'install', MANAGED_PYTHON_VERSION], {
        timeout: 900000,
        onProgress: log,
        env: runtimeEnv,
      });
      if (!pythonResult.ok) {
        const message = 'Could not download Python. Check your internet connection and available disk space, then retry.';
        log(`! ${message}`);
        return {
          ok: false,
          command: null,
          message,
          logs: `${pythonResult.stderr || ''}\n${pythonResult.error || ''}`.trim(),
        };
      }

      log('→ Creating the private Whisper environment...');
      const venvResult = await this.runExec(
          uvPath,
          ['venv', '--python', MANAGED_PYTHON_VERSION, this.venvPath],
          {
            timeout: 120000,
            onProgress: log,
            env: runtimeEnv,
          }
      );
      if (!venvResult.ok) {
          const message = 'Could not prepare the private Whisper environment. Please retry setup.';
          log(`! ${message}`);
          return {
            ok: false,
            command: null,
            message,
            logs: `${venvResult.stderr || ''}\n${venvResult.error || ''}`.trim(),
          };
      }
    }

    if (!fs.existsSync(vp.python)) {
      const message = 'Python setup did not finish correctly. Please retry setup.';
      log(`! ${message}`);
      return { ok: false, command: null, message, logs: vp.python };
    }

    log('→ Installing Whisper and its speech libraries (this may take several minutes)...');
    const installResult = await this.runExec(
      uvPath,
      ['pip', 'install', '--python', vp.python, '--upgrade', 'openai-whisper'],
      {
        timeout: INSTALL_TIMEOUT_MS,
        onProgress: log,
        env: runtimeEnv,
      }
    );
    if (!installResult.ok) {
      const message = 'Whisper could not be installed. Check your internet connection and available disk space, then retry.';
      log(`! ${message}`);
      return {
        ok: false,
        command: null,
        message,
        logs: `${installResult.stderr || ''}\n${installResult.error || ''}`.trim(),
      };
    }
    log('→ Checking the Whisper installation...');

    if (!fs.existsSync(vp.whisper)) {
      const message = 'Whisper setup did not finish correctly. Please retry setup.';
      log(`! ${message}`);
      return { ok: false, command: null, message, logs: vp.whisper };
    }

    const verify = await this._probe([vp.whisper]);
    if (!verify.ok) {
      const message = 'Whisper could not be started after installation. Please retry setup.';
      log(`! ${message}`);
      return { ok: false, command: null, message, logs: 'Whisper CLI verification failed.' };
    }

    // Check for ffmpeg — whisper needs it for any non-WAV audio.
    // We log a warning but don't fail; user can install it later.
    const ffmpeg = await this._probeFfmpeg();
    if (ffmpeg.found) {
      log(`✓ ffmpeg detected (${ffmpeg.path})`);
    } else {
      const ffmpegMsg = 'Optional audio component not found; it is not needed for OpenCluely microphone recordings.';
      log(`! ${ffmpegMsg}`);
    }

    // Quote the python path if it contains spaces (common on Windows
    // user profiles like "C:\Users\CANDAN SINGH\...").
    const pythonPath = vp.python.includes(' ') ? `"${vp.python}"` : vp.python;
    const commandStr = `${pythonPath} -m whisper`;
    log('✓ Voice transcription is ready.');

    return {
      ok: true,
      command: commandStr,
      message: 'Voice transcription is ready.',
      logs: installResult.stdout,
      ffmpegDetected: ffmpeg.found,
    };
  }

  /**
   * Probe for ffmpeg on PATH. Returns { found, path }.
   */
  async _probeFfmpeg() {
    try {
      const { spawnSync } = require('child_process');
      const r = spawnSync(
        this.platform === 'win32' ? 'where' : 'which',
        ['ffmpeg'],
        { windowsHide: true },
      );
      if (r.status === 0) {
        const path = (r.stdout || '').toString().split(/\r?\n/)[0].trim();
        return { found: true, path };
      }
    } catch (_) { /* ignore */ }
    return { found: false, path: null };
  }

  installHints() {
    return {
      title: 'One-time voice setup',
      steps: [
        'OpenCluely will download and configure its own private Python and Whisper runtime.',
        'No Python installation or administrator access is required.',
        'Keep the app open and connected to the internet while setup completes.',
        'The speech model can be downloaded now or automatically the first time you use voice.',
      ],
    };
  }

  // ─────────────────────────────────────────────────────────────────
  // Internals
  // ─────────────────────────────────────────────────────────────────

  /**
   * List of [cmd, ...args] candidates to probe. Always uses array form
   * so paths with spaces survive intact.
   */
  _candidateCommands() {
    const vp = this.venvPaths;
    const out = [
      // Project-local venv — the canonical location we install into.
      [vp.whisper],
      [vp.python, '-m', 'whisper'],
    ];

    if (this.platform === 'win32') {
      out.push(
        ['whisper'],
        ['whisper.exe'],
        // System Python via the launcher `py` (canonical Windows invocation)
        ['py', '-m', 'whisper'],
        ['python', '-m', 'whisper'],
      );
    } else if (this.platform === 'darwin') {
      out.push(
        ['/opt/homebrew/bin/whisper'],
        ['/usr/local/bin/whisper'],
        ['whisper'],
        ['python3', '-m', 'whisper'],
      );
    } else {
      out.push(
        ['whisper'],
        ['/usr/local/bin/whisper'],
        ['/usr/bin/whisper'],
        ['python3', '-m', 'whisper'],
      );
    }
    return out;
  }

  /**
   * Parse a user-supplied command string (e.g. from WHISPER_COMMAND env)
   * into a `[cmd, ...args]` tuple. Respects double-quoted segments so
   * paths-with-spaces survive intact.
   */
  _parseCommandString(cmdString) {
    if (!cmdString) return null;
    const trimmed = String(cmdString).trim();
    if (!trimmed) return null;
    const parts = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g) || [trimmed];
    return parts.map((p) => p.replace(/^"|"$/g, ''));
  }

  async _probe(candidate) {
    const cmd = candidate[0];
    const args = [...candidate.slice(1), '--help'];
    const r = await this.runExec(cmd, args);
    if (!r.ok) return { ok: false };
    const version = this._extractVersion(r.stdout + r.stderr);
    return { ok: true, version };
  }

  _extractVersion(text) {
    const m = text && text.match(/whisper\s+v?(\d+\.\d+\.\d+)/i);
    return m ? m[1] : null;
  }

  async downloadModel(modelName = 'tiny', { onProgress } = {}) {
    const log = (line) => {
      if (typeof onProgress === 'function' && line) {
        try { onProgress(line); } catch (_) { /* ignore */ }
      }
    };

    let pythonCmd = this._resolveWhisperPython();
    if (!pythonCmd) {
      const detectResult = await this.detect();
      if (!detectResult.found) {
        return { ok: false, message: 'Whisper CLI not found. Install Whisper first.' };
      }
      pythonCmd = this._pythonFromCommand(detectResult.command);
    }

    const downloadRoot = this.modelDir;
    try { fs.mkdirSync(downloadRoot, { recursive: true }); } catch (_) { /* best effort */ }
    log(`→ Downloading ${modelName} weights to ${downloadRoot} (this may take a minute)…`);
    const loadResult = await this.runExec(pythonCmd, [
      '-c',
      `import whisper; whisper.load_model(${JSON.stringify(modelName)}, download_root=${JSON.stringify(downloadRoot)}); print('model_loaded')`
    ], {
      timeout: 600000,
      onProgress: log,
    });

    if (!loadResult.ok) {
      return { ok: false, message: loadResult.stderr || loadResult.error };
    }

    const modelPath = this._getModelPath(modelName);
    log(`✓ Model ${modelName} ready at ${modelPath}`);
    return { ok: true, message: `Model ${modelName} downloaded successfully`, path: modelPath };
  }

  _resolveWhisperPython() {
    const vp = this.venvPaths;
    if (fs.existsSync(vp.python)) return vp.python;

    const configured = (process.env.WHISPER_COMMAND || '').trim();
    if (configured) return this._pythonFromCommand(configured);
    return null;
  }

  _pythonFromCommand(command) {
    if (!command) return this.platform === 'win32' ? 'python' : 'python3';
    const tokens = (String(command).match(/(?:[^\s"]+|"[^"]*")+/g) || [])
      .map((p) => p.replace(/^"|"$/g, ''))
      .filter(Boolean);
    if (!tokens.length) return this.platform === 'win32' ? 'python' : 'python3';

    if (tokens.indexOf('-m') > 0) return tokens[0];

    const binDir = path.dirname(tokens[0]);
    const sibling = path.join(binDir, this.platform === 'win32' ? 'python.exe' : 'python');
    if (fs.existsSync(sibling)) return sibling;
    return this.platform === 'win32' ? 'python' : 'python3';
  }

  /**
   * Get the expected model cache path inside our unified model dir.
   */
  _getModelPath(modelName) {
    return path.join(this.modelDir, `${modelName}.pt`);
  }
}

module.exports = WhisperInstaller;
module.exports.WhisperInstaller = WhisperInstaller;
module.exports.runExec = runExec;
