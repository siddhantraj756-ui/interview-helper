/**
 * Whisper detection and install helpers.
 *
 * Used by the onboarding wizard to:
 *   - Probe whether the Whisper CLI is on PATH or in the app's user data
 *   - Download Python when needed and install Whisper into an app-local venv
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
const fs = require('fs');
const path = require('path');
const https = require('https');
const { whisperEnv, whisperCommand } = require('./whisper-env');

const PROBE_TIMEOUT_MS = 30000; // first `import whisper` (torch) is slow on a cold cache
const INSTALL_TIMEOUT_MS = 1800000; // CPU PyTorch wheels can take a while on slower connections

/**
 * Run a command, streaming stdout/stderr lines to `onProgress` as they
 * arrive. Resolves with the full result once the process exits.
 */
function runExec(cmd, args, { timeout = PROBE_TIMEOUT_MS, onProgress } = {}) {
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
      child = spawn(...whisperCommand(cmd, args), {
        windowsHide: true,
        env: { ...whisperEnv(), PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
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

  get bundledPythonPath() {
    const runtimeRoot = path.join(this.dataDir, '.python-runtime', 'python');
    return this.platform === 'win32'
      ? path.join(runtimeRoot, 'python.exe')
      : path.join(runtimeRoot, 'install', 'bin', 'python3');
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
   * Install whisper into a project-local venv. Works on every platform
   * without admin rights and without hitting PEP 668.
   *
   * Steps:
   *   1. Find Python on the system (py / python3 / python)
   *   2. Create .venv-whisper/ if missing
   *   3. pip install openai-whisper into it (live progress)
   *   4. Verify the resulting whisper CLI works
   *
   * @param {object} options
   * @param {(line: string) => void} [options.onProgress] Live output
   * @returns {Promise<{ok: boolean, command: string|null, message: string, logs: string}>}
   */
  async install({ onProgress } = {}) {
    const log = (line) => {
      if (typeof onProgress === 'function') onProgress(line);
    };

    log('→ Checking for a Python runtime…');
    let python = fs.existsSync(this.bundledPythonPath)
      ? this.bundledPythonPath
      : this._detectPython();
    if (!python) {
      python = await this._downloadPythonRuntime(log);
      if (!python) return { ok: false, command: null, message: this.lastRuntimeError, logs: this.lastRuntimeError };
    }
    log(`✓ Found Python: ${python}`);

    // openai-whisper requires Python 3.9+ (3.10+ recommended for best
    // performance). Catch version mismatch BEFORE attempting pip
    // install — the pip error is cryptic and confusing.
    let version = await this._getPythonVersion(python);
    if (!version || !this._isPythonVersionOk(version)) {
      log(`! Python ${version || 'version unknown'} is not suitable; downloading the app-managed Python 3.11 runtime…`);
      python = await this._downloadPythonRuntime(log);
      if (!python) return { ok: false, command: null, message: this.lastRuntimeError, logs: this.lastRuntimeError };
      version = await this._getPythonVersion(python);
      if (!version || !this._isPythonVersionOk(version)) {
        const msg = 'The downloaded Python runtime could not be started. Check the install log and retry.';
        log(`! ${msg}`);
        return { ok: false, command: null, message: msg, logs: msg };
      }
    }
    log(`→ Python version: ${version}`);
    log('✓ Python version OK');

    const vp = this.venvPaths;
    const venvExists = fs.existsSync(vp.python);

    // Step 2: create venv if needed
    if (!venvExists) {
      // Check for venv/ensurepip before creating the environment. If the
      // system interpreter omits them, retry with our managed runtime.
      let preflight = await this.runExec(python, ['-c', 'import ensurepip, venv'], {
        timeout: 15000,
      });
      if (!preflight.ok && python !== this.bundledPythonPath) {
        log('→ Python is missing venv support; downloading the app-managed runtime…');
        python = await this._downloadPythonRuntime(log);
        if (!python) return { ok: false, command: null, message: this.lastRuntimeError, logs: this.lastRuntimeError };
        preflight = await this.runExec(python, ['-c', 'import ensurepip, venv'], { timeout: 15000 });
      }
      if (!preflight.ok) {
        const msg = `The app-managed Python runtime is missing venv support: ${preflight.stderr || preflight.error || 'unknown error'}`;
        log(`! ${msg}`);
        return { ok: false, command: null, message: msg, logs: preflight.stderr || msg };
      }

      log(`→ Creating venv at ${this.venvPath}…`);
      const venvResult = await this.runExec(python, ['-m', 'venv', this.venvPath], {
        timeout: 60000,
        onProgress: log,
      });
      if (!venvResult.ok) {
        const msg = `Failed to create venv: ${venvResult.stderr || venvResult.error}`;
        log(`! ${msg}`);
        return { ok: false, command: null, message: msg, logs: venvResult.stdout + '\n' + venvResult.stderr };
      }
      log('✓ Venv created');
    } else {
      log(`✓ Venv already exists at ${this.venvPath}`);
    }

    // Confirm the venv's python actually exists now (venv creation can
    // partially fail on Windows without admin rights to symlink).
    if (!fs.existsSync(vp.python)) {
      const msg = `Venv created but ${vp.python} is missing. Try deleting ${this.venvPath} and retrying.`;
      log(`! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }

    // Step 3: pip install into the venv
    log('→ Installing CPU-only PyTorch (this download is large and may take several minutes)…');
    const torchResult = await this.runExec(vp.python, ['-m', 'pip', 'install', '--upgrade', 'torch', '--index-url', 'https://download.pytorch.org/whl/cpu'], {
      timeout: INSTALL_TIMEOUT_MS,
      onProgress: log,
    });
    if (!torchResult.ok) {
      const msg = `PyTorch installation failed: ${torchResult.stderr || torchResult.error}. Check your internet connection and retry.`;
      log(`! ${msg}`);
      return { ok: false, command: null, message: msg, logs: torchResult.stdout + '\n' + torchResult.stderr };
    }
    log('✓ CPU-only PyTorch installed');

    const pipResult = await this.runExec(vp.python, ['-m', 'pip', 'install', '--upgrade', 'openai-whisper'], {
      timeout: INSTALL_TIMEOUT_MS,
      onProgress: log,
    });
    if (!pipResult.ok) {
      const msg = `pip install failed: ${pipResult.stderr || pipResult.error}`;
      log(`! ${msg}`);
      return { ok: false, command: null, message: msg, logs: pipResult.stdout + '\n' + pipResult.stderr };
    }
    log('✓ openai-whisper installed');

    // Step 4: verify the resulting CLI
    log(`→ Verifying whisper CLI at ${vp.whisper}…`);
    if (!fs.existsSync(vp.whisper)) {
      const msg = `Install reported success but ${vp.whisper} was not created. Check your pip output above.`;
      log(`! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }

    const verify = await this._probe([vp.whisper]);
    if (!verify.ok) {
      const msg = `whisper binary exists but doesn't respond to --help. It may be corrupted.`;
      log(`! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }

    // Check for ffmpeg — whisper needs it for any non-WAV audio.
    // We log a warning but don't fail; user can install it later.
    const ffmpeg = await this._probeFfmpeg();
    if (ffmpeg.found) {
      log(`✓ ffmpeg detected (${ffmpeg.path})`);
    } else {
      const ffmpegMsg = this.platform === 'win32'
        ? 'ffmpeg not found — optional for OpenCluely (we always pass WAV audio to Whisper). Install later with `winget install ffmpeg` only if you need other formats.'
        : this.platform === 'darwin'
          ? 'ffmpeg not found — optional for OpenCluely (we always pass WAV audio to Whisper). Install later with `brew install ffmpeg` only if you need other formats.'
          : 'ffmpeg not found — optional for OpenCluely (we always pass WAV audio to Whisper). Install later with `sudo apt install ffmpeg` only if you need other formats.';
      log(`! ${ffmpegMsg}`);
    }

    // Quote the python path if it contains spaces (common on Windows
    // user profiles like "C:\Users\CANDAN SINGH\...").
    const pythonPath = vp.python.includes(' ') ? `"${vp.python}"` : vp.python;
    const commandStr = `${pythonPath} -m whisper`;
    log(`✓ Whisper CLI ready: ${commandStr} (v${verify.version || '?'})`);

    return {
      ok: true,
      command: commandStr,
      message: `Installed Whisper v${verify.version || '?'} into ${this.venvPath}`,
      logs: pipResult.stdout,
      ffmpegDetected: ffmpeg.found,
    };
  }

  async _downloadPythonRuntime(log) {
    const target = this._pythonBuildTarget();
    if (!target) {
      this.lastRuntimeError = `Automatic Whisper setup does not support ${this.platform}/${process.arch}. Use a 64-bit Windows, macOS, or Linux installation of OpenCluely.`;
      log(`! ${this.lastRuntimeError}`);
      return null;
    }
    const archiveName = new RegExp(`^cpython-3\\.11\\.\\d+\\+\\d+-${target}-install_only\\.tar\\.gz$`);
    log('→ Downloading the app-managed Python 3.11 runtime…');
    try {
      const release = await this._requestJson('https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest');
      const asset = (release.assets || []).find((item) => archiveName.test(item.name));
      if (!asset) throw new Error(`No Python 3.11 runtime asset found for ${target}`);
      const runtimeDir = path.join(this.dataDir, '.python-runtime');
      fs.mkdirSync(runtimeDir, { recursive: true });
      const archivePath = path.join(runtimeDir, asset.name);
      let lastPercent = -1;
      await this._downloadFile(asset.browser_download_url, archivePath, (received, total) => {
        if (total) {
          const percent = Math.floor(received / total * 100);
          if (percent !== lastPercent) {
            lastPercent = percent;
            log(`→ Python runtime download: ${percent}%`);
          }
        }
      });
      log('→ Extracting Python runtime…');
      const extracted = await this.runExec('tar', ['-xzf', archivePath, '-C', runtimeDir], { timeout: 120000, onProgress: log });
      try { fs.unlinkSync(archivePath); } catch (_) { /* best effort */ }
      if (!extracted.ok || !fs.existsSync(this.bundledPythonPath)) {
        throw new Error(extracted.stderr || 'Python archive did not contain an executable runtime');
      }
      log('✓ App-managed Python runtime ready');
      return this.bundledPythonPath;
    } catch (error) {
      this.lastRuntimeError = `Could not download or unpack Python automatically: ${error.message}. Check your internet connection and available disk space, then retry.`;
      log(`! ${this.lastRuntimeError}`);
      return null;
    }
  }

  _pythonBuildTarget() {
    const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : null;
    if (!arch) return null;
    if (this.platform === 'win32') return arch === 'x86_64' ? `${arch}-pc-windows-msvc` : null;
    if (this.platform === 'darwin') return `${arch}-apple-darwin`;
    if (this.platform === 'linux') return `${arch}-unknown-linux-gnu`;
    return null;
  }

  _requestJson(url) {
    return new Promise((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'OpenCluely', Accept: 'application/vnd.github+json' } }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          response.resume();
          this._requestJson(response.headers.location).then(resolve, reject);
          return;
        }
        if (response.statusCode !== 200) { response.resume(); reject(new Error(`GitHub returned HTTP ${response.statusCode}`)); return; }
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
      }).on('error', reject);
    });
  }

  _downloadFile(url, destination, onProgress) {
    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(destination);
      const request = (target) => https.get(target, { headers: { 'User-Agent': 'OpenCluely' } }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          response.resume(); request(response.headers.location); return;
        }
        if (response.statusCode !== 200) { response.resume(); reject(new Error(`Download returned HTTP ${response.statusCode}`)); return; }
        const total = Number(response.headers['content-length']) || 0;
        let received = 0;
        response.on('data', (chunk) => { received += chunk.length; onProgress(received, total); });
        response.pipe(output);
        output.on('finish', () => output.close(resolve));
      }).on('error', reject);
      output.on('error', (error) => { output.close(); try { fs.unlinkSync(destination); } catch (_) {} reject(error); });
      request(url);
    });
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

  /**
   * Short platform-tailored hints to show the user in the wizard.
   */
  installHints() {
    switch (this.platform) {
      case 'win32':
        return {
          title: 'Automatic Python and Whisper setup',
          steps: [
            'OpenCluely downloads Python if it is not already available.',
            'CPU-only PyTorch and Whisper are installed in app data.',
            'No administrator rights or system Python setup are required.',
            'The tiny speech model downloads when you first start voice input.',
          ],
        };
      case 'darwin':
        return {
          title: 'Automatic Python and Whisper setup',
          steps: [
            'OpenCluely downloads Python if it is not already available.',
            'CPU-only PyTorch and Whisper are installed in app data.',
            'No administrator rights or system Python setup are required.',
            'The tiny speech model downloads when you first start voice input.',
          ],
        };
      default:
        return {
          title: 'Automatic Python and Whisper setup',
          steps: [
            'OpenCluely downloads Python if it is not already available.',
            'CPU-only PyTorch and Whisper are installed in app data.',
            'No system Python, venv package, or administrator rights are required.',
            'The tiny speech model downloads when you first start voice input.',
          ],
        };
    }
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

  /**
   * Find a Python interpreter. Returns the resolved command name (which
   * may be a full path) or null if nothing usable is on PATH.
   */
  _detectPython() {
    const candidates = this.platform === 'win32'
      ? ['py', 'python', 'python3']
      : ['python3', 'python'];
    for (const c of candidates) {
      try {
        const which = require('child_process').spawnSync(
          this.platform === 'win32' ? 'where' : 'which',
          [c],
          { windowsHide: true, encoding: 'utf8' },
        );
        if (which.status === 0) {
          const lines = (which.stdout || '')
            .toString()
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            // Skip the Microsoft Store python stub (…\WindowsApps\python.exe):
            // it's a launcher that opens the Store and fails `-m venv` with a
            // cryptic error, so prefer any real interpreter instead.
            .filter((l) => !/WindowsApps/i.test(l));
          if (lines.length > 0) {
            return lines[0];
          }
          // `py` is a valid launcher even when `where` prints no usable path.
          if (c === 'py') return c;
        }
      } catch (_) { /* ignore */ }
    }
    return null;
  }

  /**
   * Resolve Python's `--version` string into a `major.minor` tuple
   * (e.g. '3.11'). Returns null if it can't be determined.
   */
  async _getPythonVersion(pythonCmd) {
    const r = await this.runExec(pythonCmd, ['-c', 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")'], {
      timeout: 10000,
    });
    if (!r.ok) return null;
    const m = (r.stdout || '').trim().match(/^(\d+)\.(\d+)/);
    return m ? `${m[1]}.${m[2]}` : null;
  }

  /**
   * openai-whisper requires Python 3.9+. We warn below 3.10 and refuse
   * below 3.9. Returns false if the version is too old.
   */
  _isPythonVersionOk(version) {
    const m = (version || '').match(/^(\d+)\.(\d+)/);
    if (!m) return false;
    const major = parseInt(m[1], 10);
    const minor = parseInt(m[2], 10);
    if (major > 3) return true;
    if (major === 3 && minor >= 9) return true;
    return false;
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
