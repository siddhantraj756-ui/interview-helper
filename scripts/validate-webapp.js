const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'webapp');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
let bad = 0;
blocks.forEach((m, i) => {
  try {
    JSON.parse(m[1]);
    console.log('ld+json ok', i + 1);
  } catch (e) {
    bad += 1;
    console.log('ld+json BAD', i + 1, e.message);
  }
});
try {
  JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  console.log('manifest ok');
} catch (e) {
  bad += 1;
  console.log('manifest BAD', e.message);
}

const required = [
  'index.html',
  'style.css',
  'script.js',
  'favicon.svg',
  'og-image.png',
  'robots.txt',
  'sitemap.xml',
];
for (const file of required) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) {
    bad += 1;
    console.log('missing', file);
  } else {
    console.log('present', file);
  }
}

if (bad) {
  console.error('webapp validation failed:', bad, 'issue(s)');
  process.exit(1);
}
console.log('webapp validation passed');
