'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sdk = require('microsoft-cognitiveservices-speech-sdk');
const { createAzureRecognizer } = require('../src/speech/azure-recognizer');

test('send only the PCM frame bytes to the Azure push stream', t => {
  const oldKey = process.env.AZURE_SPEECH_KEY;
  const oldRegion = process.env.AZURE_SPEECH_REGION;
  process.env.AZURE_SPEECH_KEY = 'local-fixture';
  process.env.AZURE_SPEECH_REGION = 'eastus';
  t.after(() => {
    if (oldKey === undefined) delete process.env.AZURE_SPEECH_KEY;
    else process.env.AZURE_SPEECH_KEY = oldKey;
    if (oldRegion === undefined) delete process.env.AZURE_SPEECH_REGION;
    else process.env.AZURE_SPEECH_REGION = oldRegion;
  });
  const stream = sdk.AudioInputStream.createPushStream();
  t.mock.method(sdk.AudioInputStream, 'createPushStream', () => stream);
  const originalWrite = stream.write.bind(stream);
  let received;
  t.mock.method(stream, 'write', frame => {
    received = frame;
    originalWrite(frame);
  });
  const recognizer = createAzureRecognizer({});
  recognizer.write(Buffer.from([1, 2, 3, 4, 5, 6]).subarray(2, 4));
  assert.ok(received instanceof ArrayBuffer);
  assert.deepEqual([...new Uint8Array(received)], [3, 4]);
  stream.close();
});
