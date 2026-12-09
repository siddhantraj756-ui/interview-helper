const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
const raw = fs.readFileSync(envPath, 'utf8');
const lines = raw.split(/\r?\n/);

const report = lines.map((line, i) => {
  const t = line.trim();
  if (!t || t.startsWith('#')) return { line: i + 1, kind: 'comment_or_blank' };
  const m = t.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
  if (!m) return { line: i + 1, kind: 'invalid', preview: t.slice(0, 40) };
  let val = m[2];
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1);
  }
  return {
    line: i + 1,
    kind: 'kv',
    key: m[1],
    len: val.trim().length,
    prefix: val.trim().slice(0, 7),
  };
});

console.log(JSON.stringify(report, null, 2));
