'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../package.json');
const config = require('../src/core/config');
const RemoteControlService = require('../src/services/remote.service');

const logo = 'assests/branding/listening-owl';
const read = file => fs.readFileSync(path.join(__dirname, '..', file));

test('Windows upgrades retain the shortcut identity and embed the owl in the executable', () => {
  assert.equal(build.appId, 'com.opencluely.app');
  assert.equal(config.get('app.appUserModelId'), build.appId);
  assert.notEqual(build.win.signAndEditExecutable, false);
  assert.equal(build.win.icon, logo + '.ico');
  assert.equal(build.nsis.installerIcon, build.win.icon);
  assert.equal(build.nsis.uninstallerIcon, build.win.icon);
  const shortcutIcon = build.win.extraResources.find(entry => entry.from === build.win.icon);
  assert.equal(shortcutIcon.to, 'listening-owl.ico');
  assert.ok(read(build.nsis.include).toString().includes('$INSTDIR\\resources\\' + shortcutIcon.to));

  const ico = read(build.win.icon);
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = new Set();
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entry = 6 + 16 * i;
    const width = ico[entry] || 256;
    assert.equal(width, ico[entry + 1] || 256);
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.ok(length > 0 && offset + length <= ico.length);
    sizes.add(width);
  }
  for (const size of [16, 20, 24, 32, 48, 256]) assert.ok(sizes.has(size));
});

test('desktop windows and native packages use the same owl artwork', () => {
  assert.equal(config.get('app.icon'), path.join(__dirname, '..', logo + '.png'));
  assert.equal(read(logo + '.png').toString('ascii', 1, 4), 'PNG');
  assert.equal(build.mac.icon, logo + '.icns');
  assert.equal(read(build.mac.icon).toString('ascii', 0, 4), 'icns');
});

test('Linux packaging extracts properly sized launcher icons from the owl', t => {
  const { execFileSync } = require('node:child_process');
  const { appBuilderPath } = require('app-builder-bin');
  const output = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'owl-icons-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));

  // A single PNG without a size in its name becomes hicolor/0x0 in this builder.
  const { icons, isFallback } = JSON.parse(execFileSync(appBuilderPath, [
    'icon', '--root', path.resolve(__dirname, '..'), '--format', 'set',
    '--input', build.linux.icon, '--input', build.mac.icon, '--out', output,
  ], { encoding: 'utf8' }));
  assert.equal(isFallback, false);
  assert.ok(icons.some(icon => icon.size === 48));
  assert.ok(icons.some(icon => icon.size >= 256));
  for (const { file, size } of icons) {
    const data = fs.readFileSync(file);
    assert.ok(size > 0);
    assert.equal(data.readUInt32BE(16), size);
    assert.equal(data.readUInt32BE(20), size);
  }
});

test('the Linux remote panel embeds the owl without an external image request', () => {
  let html;
  new RemoteControlService()._handleHTTP({ method: 'GET', url: '/' }, {
    writeHead: status => assert.equal(status, 200),
    end: body => { html = body; },
  });
  const icon = 'data:image/svg+xml;base64,' + read(logo + '.svg').toString('base64');
  assert.ok(html.includes(`href="${icon}"`));
  assert.ok(html.includes(`src="${icon}"`));
});
