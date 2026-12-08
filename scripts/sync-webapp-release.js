const fs = require('node:fs');
const path = require('node:path');

const [releaseTag, releaseDate, customWebappDir] = process.argv.slice(2);
const version = (releaseTag || '').replace(/^v/, '');

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error('Release version must be a semantic version or v-prefixed tag.');
}

if (!/^\d{4}-\d{2}-\d{2}$/.test(releaseDate || '') ||
    new Date(`${releaseDate}T00:00:00Z`).toISOString().slice(0, 10) !== releaseDate) {
  throw new Error('Release date must be a valid YYYY-MM-DD date.');
}

const webappDir = path.resolve(customWebappDir || path.join(__dirname, '..', 'webapp'));
const files = [
  {
    name: 'index.html',
    replacements: [
      [/(<meta name="application-version" content=")[^"]+(" \/>)/g, `$1${version}$2`],
      [/("softwareVersion":\s*")[^"]+(")/g, `$1${version}$2`],
      [/("dateModified":\s*")[^"]+(")/g, `$1${releaseDate}$2`]
    ]
  },
  {
    name: 'llms-full.txt',
    replacements: [
      [/(- Current version: )[^\r\n]+/gm, `$1${version}`],
      [/(- Last updated: )[^\r\n]+/gm, `$1${releaseDate}`]
    ]
  },
  {
    name: 'sitemap.xml',
    replacements: [
      [/(<lastmod>)[^<]+(<\/lastmod>)/g, `$1${releaseDate}$2`]
    ]
  }
];

const updates = files.map(file => {
  const filePath = path.join(webappDir, file.name);
  let contents = fs.readFileSync(filePath, 'utf8');

  for (const [pattern, replacement] of file.replacements) {
    const matches = contents.match(pattern);
    if (!matches || matches.length !== 1) {
      throw new Error(`Expected exactly one metadata match in ${file.name}; found ${matches ? matches.length : 0}.`);
    }
    contents = contents.replace(pattern, replacement);
  }

  return { filePath, contents };
});

for (const update of updates) {
  fs.writeFileSync(update.filePath, update.contents);
}
