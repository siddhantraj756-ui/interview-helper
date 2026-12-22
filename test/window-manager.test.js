const test = require('node:test');
const assert = require('node:assert/strict');
const windowManager = require('../src/managers/window.manager');

test('screen capture availability is not polled periodically', () => {
  const originalSetInterval = global.setInterval;
  global.setInterval = () => {
    throw new Error('Periodic screen capture probing must remain disabled');
  };

  try {
    windowManager.setupScreenCaptureAvailabilityWatcher();
    assert.equal(windowManager.screenCaptureAvailabilityWatcher, null);
    assert.equal(windowManager.screenCaptureStatus.available, null);
  } finally {
    global.setInterval = originalSetInterval;
  }
});

test('hub aliases chat/settings/llmResponse to the main window', async () => {
  const previousMain = windowManager.windows.get('main');
  const previousLlm = windowManager.windows.get('llmResponse');
  const previousChat = windowManager.windows.get('chat');
  const previousSettings = windowManager.windows.get('settings');
  const hubWindow = { id: 'hub' };

  windowManager.windows.set('main', hubWindow);
  windowManager.windows.delete('llmResponse');
  windowManager.windows.delete('chat');
  windowManager.windows.delete('settings');

  try {
    assert.equal(windowManager.getWindow('chat'), hubWindow);
    assert.equal(windowManager.getWindow('llmResponse'), hubWindow);
    assert.equal(windowManager.getWindow('settings'), hubWindow);
    assert.equal(await windowManager.createChatWindow(), hubWindow);
    assert.equal(await windowManager.createSettingsWindow(), hubWindow);
  } finally {
    if (previousMain) windowManager.windows.set('main', previousMain);
    else windowManager.windows.delete('main');
    if (previousLlm) windowManager.windows.set('llmResponse', previousLlm);
    else windowManager.windows.delete('llmResponse');
    if (previousChat) windowManager.windows.set('chat', previousChat);
    else windowManager.windows.delete('chat');
    if (previousSettings) windowManager.windows.set('settings', previousSettings);
    else windowManager.windows.delete('settings');
  }
});

test('hub keeps the resized viewport across tab changes and collapse', t => {
  const previousMain = windowManager.windows.get('main');
  const previousSize = windowManager.expandedSize;
  const previousCompact = { ...windowManager.compactSize };
  t.mock.method(windowManager, 'hubWorkArea', () => ({ x: 0, y: 0, width: 1440, height: 900 }));
  let bounds = { x: 60, y: 30, width: 620, height: 40 };
  const sent = [];
  const hubWindow = {
    isDestroyed: () => false,
    isVisible: () => true,
    webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    getBounds: () => bounds,
    setBounds: next => { bounds = next; },
    setMinimumSize: () => {},
  };

  windowManager.windows.set('main', hubWindow);
  windowManager.hubExpanded = false;
  windowManager.hubTab = 'conversation';
  windowManager.isScreenBeingShared = false;
  const originalShow = windowManager.showOnCurrentDesktop;
  windowManager.showOnCurrentDesktop = () => {};

  try {
    windowManager.toggleHubTab('conversation');
    assert.equal(windowManager.hubExpanded, true);
    assert.equal(windowManager.hubTab, 'conversation');
    assert.ok(sent.some((entry) => entry.channel === 'open-hub-tab'));

    const drag = request => windowManager.resizeOverlay(hubWindow.webContents, request);
    drag({ phase: 'start', edge: 'se' });
    drag({ phase: 'move', dx: -360, dy: -180 });
    drag({ phase: 'end' });
    const resized = { x: 60, y: 30, width: 480, height: 380 };
    assert.deepEqual(bounds, resized);
    windowManager.resizeToolbar(42);
    windowManager.expandHub('settings');
    assert.deepEqual(bounds, resized);
    windowManager.expandHub('conversation');
    windowManager.toggleHubTab('conversation');
    assert.equal(windowManager.hubExpanded, false);
    assert.ok(sent.some((entry) => entry.channel === 'hub-collapse'));
    assert.equal(bounds.width, 620);
    windowManager.expandHub('settings');
    assert.deepEqual(bounds, resized);
  } finally {
    windowManager.showOnCurrentDesktop = originalShow;
    if (previousMain) windowManager.windows.set('main', previousMain);
    else windowManager.windows.delete('main');
    windowManager.hubExpanded = false;
    windowManager.expandedSize = previousSize;
    windowManager.compactSize = previousCompact;
    windowManager.hubTab = 'conversation';
  }
});

test('answers keep a visible Mac hub in place and still restore a hidden hub', t => {
  const manager = new windowManager.constructor();
  let visible = true;
  const hub = {
    isDestroyed: () => false,
    isVisible: () => visible,
    webContents: { send: t.mock.fn() },
  };
  manager.windows.set('main', hub);
  manager.hubExpanded = true;
  const show = t.mock.method(manager, 'showOnCurrentDesktop', () => {});
  manager.showLLMLoading();
  manager.showLLMResponse('Hello');
  assert.equal(show.mock.callCount(), process.platform === 'darwin' ? 0 : 2);
  assert.deepEqual(hub.webContents.send.mock.calls.map(call => call.arguments), [['show-loading']]);

  visible = false;
  show.mock.resetCalls();
  manager.showLLMResponse('Hello again');
  assert.equal(show.mock.callCount(), 1);
});
