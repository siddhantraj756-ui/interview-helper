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

test('chat window resolves to the unified response window', async () => {
  const previousWindow = windowManager.windows.get('llmResponse');
  const previousChatWindow = windowManager.windows.get('chat');
  const conversationWindow = {};
  windowManager.windows.set('llmResponse', conversationWindow);
  windowManager.windows.delete('chat');

  try {
    assert.equal(windowManager.getWindow('chat'), conversationWindow);
    assert.equal(await windowManager.createChatWindow(), conversationWindow);
    assert.equal(windowManager.windows.has('chat'), false);
  } finally {
    if (previousWindow) {
      windowManager.windows.set('llmResponse', previousWindow);
    } else {
      windowManager.windows.delete('llmResponse');
    }
    if (previousChatWindow) {
      windowManager.windows.set('chat', previousChatWindow);
    } else {
      windowManager.windows.delete('chat');
    }
  }
});
