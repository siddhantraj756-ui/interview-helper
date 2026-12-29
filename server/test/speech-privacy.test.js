const { test } = require('node:test');
const assert = require('node:assert/strict');

test('Azure failure details containing audio and transcript never reach speech clients', async t => {
  const azure = require('../src/speech/azure-recognizer');
  const meter = require('../src/usage/meter');
  const events = [];
  let outcome;
  t.mock.method(meter, 'meter', () => ({
    start() {}, audio() {}, finish(status) { outcome = status; }
  }));
  t.mock.method(azure, 'createAzureRecognizer', ({ onError }) => ({
    start() {}, stop() {}, write(bytes) { onError('PRIVATE_TRANSCRIPT ' + bytes.toString('base64')); }
  }));
  const { attachRecognizer } = require('../src/speech/pipeline');
  const recognizer = await attachRecognizer({ id: 'fixture', send: line => events.push(JSON.parse(line)) });
  recognizer.write(Buffer.from('PRIVATE_AUDIO'));
  await recognizer.stop();
  assert.equal(outcome, 'failed');
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], { type: 'error', message: 'Speech recognition error' });
});
