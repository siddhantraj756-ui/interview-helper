'use strict';
// Run with electron scripts/test-markdown.js. No app account or network access.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: 'render-test' } });
  const scripts = ['node_modules/marked/lib/marked.umd.js', 'node_modules/dompurify/dist/purify.min.js', 'lib/markdown.js'];
  for (const file of ['index.html', 'chat.html', 'llm-response.html']) {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    let offset = -1;
    for (const script of scripts) {
      const pos = html.indexOf('src="' + script + '"');
      assert.ok(pos > offset, file + ' must load ' + script + ' in order');
      offset = pos;
    }
  }
  await win.loadURL('about:blank');
  for (const file of scripts) {
    await win.webContents.executeJavaScript(fs.readFileSync(path.join(root, file), 'utf8') + '\n;void 0;');
  }
  const render = input => win.webContents.executeJavaScript('window.markdown.toHTML(' + JSON.stringify(input) + ')');
  const formatted = await render('**Bold**\n\n```js\nconst n = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  for (const tag of ['strong', 'code', 'table']) assert.ok(formatted.includes('<' + tag));
  const clean = await render('Hello <form>sample</form> <img alt="private"> [docs](https://example.org)');
  assert.doesNotMatch(clean, /<(form|img)/i);
  assert.match(clean, /href="https:\/\/example.org"/);
  await win.webContents.executeJavaScript('window.DOMPurify = undefined');
  assert.equal(await render('<b>plain</b>'), '&lt;b&gt;plain&lt;/b&gt;');
  console.log('Markdown formatting, allowed links, media filtering and safe fallback passed.');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
