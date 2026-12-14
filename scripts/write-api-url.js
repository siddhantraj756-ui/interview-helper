#!/usr/bin/env node
/**
 * Bake OPENCLUELY_API_URL into config/opencluely-api-url.json for packaged builds.
 * Usage:
 *   OPENCLUELY_API_URL=https://your-api.example.com node scripts/write-api-url.js
 *   node scripts/write-api-url.js https://your-api.example.com
 *   npm run build:win:prod   (reads OPENCLUELY_API_URL from project .env if unset)
 */
const fs = require('fs');
const path = require('path');

function readApiUrlFromEnvFile() {
  const envPath = path.join(__dirname, '..', '.env');
  try {
    if (!fs.existsSync(envPath)) return '';
    const text = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = line.match(/^OPENCLUELY_API_URL\s*=\s*(.*)$/);
      if (!match) continue;
      let value = match[1].trim();
      if (
        (value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      return value.trim();
    }
  } catch (_) { /* ignore */ }
  return '';
}

const fromArg = process.argv[2];
const fromEnv = process.env.OPENCLUELY_API_URL;
const fromFile = readApiUrlFromEnvFile();
const apiUrl = String(fromArg || fromEnv || fromFile || '').trim().replace(/\/$/, '');

if (!apiUrl) {
  console.error(
    'Missing API URL. Set OPENCLUELY_API_URL in .env, as an env var, or pass it as the first argument.\n' +
      'Example (PowerShell):\n' +
      '  $env:OPENCLUELY_API_URL = "https://your-api.example.com"\n' +
      '  npm run build:win:prod\n' +
      'Or:\n' +
      '  node scripts/write-api-url.js https://your-api.example.com'
  );
  process.exit(1);
}

if (!/^https?:\/\//i.test(apiUrl)) {
  console.error(`API URL must start with http:// or https:// (got: ${apiUrl})`);
  process.exit(1);
}

if (/127\.0\.0\.1|localhost/i.test(apiUrl)) {
  console.warn(
    `Warning: baking a local API URL (${apiUrl}). Packaged installs will not reach your laptop.`
  );
}

const outPath = path.join(__dirname, '..', 'config', 'opencluely-api-url.json');
const payload = `${JSON.stringify({ apiUrl }, null, 2)}\n`;
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, payload, 'utf8');
console.log(`Wrote ${outPath}`);
console.log(`  apiUrl=${apiUrl}`);
