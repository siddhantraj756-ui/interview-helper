#!/usr/bin/env node
/**
 * Bake OPENCLUELY_API_URL into config/opencluely-api-url.json for packaged builds.
 * Usage:
 *   OPENCLUELY_API_URL=https://your-api.example.com node scripts/write-api-url.js
 *   node scripts/write-api-url.js https://your-api.example.com
 */
const fs = require('fs');
const path = require('path');

const fromArg = process.argv[2];
const fromEnv = process.env.OPENCLUELY_API_URL;
const apiUrl = String(fromArg || fromEnv || '').trim().replace(/\/$/, '');

if (!apiUrl) {
  console.error(
    'Missing API URL. Set OPENCLUELY_API_URL or pass it as the first argument.\n' +
      'Example: OPENCLUELY_API_URL=https://your-api.example.com node scripts/write-api-url.js'
  );
  process.exit(1);
}

if (!/^https?:\/\//i.test(apiUrl)) {
  console.error(`API URL must start with http:// or https:// (got: ${apiUrl})`);
  process.exit(1);
}

const outPath = path.join(__dirname, '..', 'config', 'opencluely-api-url.json');
const payload = `${JSON.stringify({ apiUrl }, null, 2)}\n`;
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, payload, 'utf8');
console.log(`Wrote ${outPath}`);
console.log(`  apiUrl=${apiUrl}`);
