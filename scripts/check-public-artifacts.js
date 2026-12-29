'use strict';
// Inspect only local outputs. Never print file contents or credential values.
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const dotenv = require('dotenv');

function sensitive(name, bytes, secrets = []) {
  if (/(^|\/)(?:\.env[^/]*|env\.example|[^/]+\.(?:log|pem|key|pfx|sql))$/i.test(name) ||
      /^(?:server|test|\.github)\//.test(name)) return true;
  if (secrets.some(value => bytes.includes(value))) return true;
  return /postgres(?:ql)?:\/\/[^\s/]+:[^\s/]+@|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----(?:\s|\\n)+[a-zA-Z0-9+/]{32,}|AIza[\w-]{35}|sk-(?:proj-)?[\w-]{32,}/.test(bytes.toString('latin1'));
}

function check(target) {
  const secrets = new Set();
  for (const file of ['.env', 'server/.env']) {
    if (!fs.existsSync(file)) continue;
    const env = dotenv.parse(fs.readFileSync(file));
    for (const [key, value] of Object.entries(env)) {
      if (/DATABASE_URL|SECRET|TOKEN|API_KEY|SPEECH_KEY|PASSWORD/.test(key) && value.length >= 12 &&
          !/^(your[-_]|example|replace[-_])/i.test(value)) secrets.add(value);
    }
  }
  let checked = 0, problems = 0;
  function inspect(name, bytes) {
    checked++;
    if (sensitive(name.replaceAll('\\', '/'), bytes, [...secrets])) { problems++; console.warn('Review file', name); }
  }
  if (target.endsWith('.asar')) {
    const files = asar.listPackage(target).map(f => f.slice(1));
    for (const required of ['main.js', 'preload.js', 'index.html', 'scripts/whisper_worker.py', 'src/core/logger.js',
      'lib/markdown.js', 'node_modules/marked/lib/marked.umd.js', 'node_modules/dompurify/dist/purify.min.js']) {
      if (!files.includes(required.replaceAll('/', path.sep))) throw Error('Missing runtime file ' + required);
    }
    for (const file of files) {
      const stat = asar.statFile(target, file, false);
      if (!stat.files && !stat.link) inspect(file, asar.extractFile(target, file));
    }
  } else {
    for (const file of fs.readdirSync(target, { recursive: true })) {
      const full = path.join(target, file);
      if (fs.lstatSync(full).isFile()) inspect(file, fs.readFileSync(full));
    }
  }
  console.log(target, { checked, problems });
  if (!checked || problems) throw Error('Review public output before release');
}

if (require.main === module) {
  const targets = process.argv.slice(2);
  if (!targets.length) throw Error('Supply website directory or app.asar paths');
  targets.forEach(check);
}
module.exports = { sensitive };
