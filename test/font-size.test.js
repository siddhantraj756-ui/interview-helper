const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../src/ui/font-size.js'), 'utf8');

function render(storage) {
  const document = new EventTarget();
  const window = new EventTarget();
  const slider = new EventTarget();
  const output = {};
  slider.setAttribute = (name, value) => { slider[name] = value; };
  document.documentElement = { style: {} };
  document.getElementById = id => id === 'appFontSize' ? slider : output;
  vm.runInNewContext(script, { document, window, localStorage: storage, Event });
  document.dispatchEvent(new Event('DOMContentLoaded'));
  return { slider, output, style: document.documentElement.style };
}

test('text size updates immediately at every step from 10 to 20 and survives reload', () => {
  const saved = new Map();
  const storage = { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, String(v)) };
  const { slider, output, style } = render(storage);
  assert.equal(style.fontSize, '14px');
  for (let n = 10; n <= 20; n++) {
    slider.value = String(n);
    slider.dispatchEvent(new Event('input'));
    assert.equal(style.fontSize, n + 'px');
    assert.equal(output.value, n + ' px');
    assert.equal(slider['aria-valuetext'], n + ' pixels');
    assert.equal(render(storage).style.fontSize, n + 'px');
  }
});

test('invalid stored text sizes or unavailable storage keep a usable default', () => {
  for (const invalid of [null, '9', '21', '14.5', 'none']) {
    assert.equal(render({ getItem: () => invalid }).style.fontSize, '14px');
  }
  const { slider, style } = render(null);
  slider.value = '18';
  slider.dispatchEvent(new Event('input'));
  assert.equal(style.fontSize, '18px');
});
