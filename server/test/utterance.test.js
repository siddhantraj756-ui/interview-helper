const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  mergeTranscripts,
  shouldAutoAnswer,
  wrapSpeechTranscriptForLlm,
  buildSpeechAwarePrompt,
} = require('../src/speech/utterance');

describe('cloud speech utterance helpers', () => {
  it('merges pause-split question halves', () => {
    assert.equal(
      mergeTranscripts('Suppose your query takes 30 seconds to execute.', 'And after inserting 10,000 records it is taking 2 minutes.'),
      'Suppose your query takes 30 seconds to execute. And after inserting 10,000 records it is taking 2 minutes.'
    );
  });

  it('skips noise and one-word fragments', () => {
    assert.equal(shouldAutoAnswer('Outside.'), false);
    assert.equal(shouldAutoAnswer('Archer.'), false);
    assert.equal(shouldAutoAnswer('Dom Dom.'), false);
    assert.equal(shouldAutoAnswer('ok'), false);
    assert.equal(shouldAutoAnswer('What is Dom?'), true);
    assert.equal(shouldAutoAnswer('What are the features of Spring AI?'), true);
  });

  it('wraps transcripts and attaches correction prompt once', () => {
    assert.match(wrapSpeechTranscriptForLlm('Water dependencies'), /SPEECH TRANSCRIPTION/);
    const once = buildSpeechAwarePrompt('Base skill prompt');
    assert.match(once, /SPEECH INPUT/);
    assert.match(once, /Base skill prompt/);
    assert.equal(buildSpeechAwarePrompt(once), once);
  });
});
