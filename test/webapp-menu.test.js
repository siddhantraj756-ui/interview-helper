'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const document = new EventTarget();
  const desktop = new EventTarget();
  const link = new EventTarget();
  const button = new EventTarget();
  const classes = new Set();
  const nav = { classList: {
    add: name => classes.add(name),
    remove: name => classes.delete(name),
    contains: name => classes.has(name),
    toggle(name, force = !classes.has(name)) {
      if (force) classes.add(name);
      else classes.delete(name);
      return force;
    },
  } };
  const menu = { hidden: true, querySelectorAll: () => [link] };
  button.setAttribute = (key, value) => { button[key] = value; };
  button.focus = () => { document.activeElement = button; };
  document.getElementById = id => ({ nav, 'menu-btn': button, 'mobile-menu': menu })[id];
  document.querySelectorAll = () => [];
  const window = new EventTarget();
  window.matchMedia = query => query === '(min-width: 761px)' ? desktop : { matches: true };
  const script = fs.readFileSync(path.join(__dirname, '../webapp/script.js'), 'utf8');
  vm.runInNewContext(script, { document, window, fetch: () => new Promise(() => {}) });
  button.dispatchEvent(new Event('click'));
  assert.equal(menu.hidden, false);
  return { document, desktop, link, button, menu, classes };
}

for (const action of ['Escape', 'desktop resize', 'link click']) {
  test('mobile navigation closes on ' + action, () => {
    const { document, desktop, link, button, menu, classes } = setup();
    if (action === 'Escape') {
      document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
      assert.equal(document.activeElement, button);
    } else if (action === 'desktop resize') {
      desktop.dispatchEvent(Object.assign(new Event('change'), { matches: true }));
      desktop.dispatchEvent(Object.assign(new Event('change'), { matches: false }));
    } else {
      link.dispatchEvent(new Event('click'));
    }
    assert.equal(menu.hidden, true);
    assert.equal(classes.has('open'), false);
    assert.equal(button['aria-expanded'], 'false');
    assert.equal(button['aria-label'], 'Open menu');
  });
}
