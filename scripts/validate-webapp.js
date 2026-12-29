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

const publicCopy = ['index.html','llms.txt','llms-full.txt','manifest.webmanifest','humans.txt','sitemap.xml'];
for (const file of publicCopy) {
  const content = fs.readFileSync(path.join(root, file), 'utf8');
  if (/₹499|OpenCluely Pro\b|subscribe to OpenCluely/i.test(content)) {
    console.error('Retired subscription copy in', file);
    bad++;
  }
  if (['index.html','llms.txt','llms-full.txt'].includes(file) &&
      !['₹1,000', '180 minutes', '60 days', '500', 'test'].every(term => content.toLowerCase().includes(term))) {
    console.error('Review prepaid preview terms in', file);
    bad++;
  }
}
if (bad) {
  console.error('webapp validation failed:', bad, 'issue(s)');
  process.exit(1);
}
console.log('webapp validation passed');
