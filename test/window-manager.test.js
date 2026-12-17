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

test('toggleHubTab expands then collapses conversation', () => {
  const previousMain = windowManager.windows.get('main');
  const sent = [];
  const hubWindow = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    setContentSize: () => {},
    setSize: () => {},
    getContentSize: () => [520, 35],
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

    windowManager.toggleHubTab('conversation');
    assert.equal(windowManager.hubExpanded, false);
    assert.ok(sent.some((entry) => entry.channel === 'hub-collapse'));
  } finally {
    windowManager.showOnCurrentDesktop = originalShow;
    if (previousMain) windowManager.windows.set('main', previousMain);
    else windowManager.windows.delete('main');
    windowManager.hubExpanded = false;
  }
});
