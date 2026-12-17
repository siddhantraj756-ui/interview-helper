const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  RequestLifecycle,
  mergeAbortSignals,
  isAbortError,
  withSupportRef,
} = require('../src/services/request-lifecycle');

describe('RequestLifecycle', () => {
  it('begins a request with a fresh generation and abort signal', () => {
    const lifecycle = new RequestLifecycle();
    const first = lifecycle.begin('req-1');
    assert.equal(first.generation, 1);
    assert.equal(first.requestId, 'req-1');
    assert.equal(first.signal.aborted, false);
    assert.equal(lifecycle.getStatus().busy, true);
  });

  it('cancel aborts the active signal and bumps generation', () => {
    const lifecycle = new RequestLifecycle();
    const started = lifecycle.begin('req-1');
    const cancelled = lifecycle.cancel('user');
    assert.equal(started.signal.aborted, true);
    assert.equal(cancelled.cancelledGeneration, 1);
    assert.equal(cancelled.cancelledRequestId, 'req-1');
    assert.equal(cancelled.generation, 2);
    assert.equal(lifecycle.getStatus().busy, false);
    assert.equal(lifecycle.isCurrent({ generation: 1 }), false);
    assert.equal(lifecycle.isCurrent({ generation: 2 }), true);
  });

  it('starting a new request supersedes the previous one', () => {
    const lifecycle = new RequestLifecycle();
    const first = lifecycle.begin('old');
    const second = lifecycle.begin('new');
    assert.equal(first.signal.aborted, true);
    assert.equal(second.generation, 2);
    assert.equal(lifecycle.isCurrent({ generation: 1, requestId: 'old' }), false);
    assert.equal(lifecycle.isCurrent({ generation: 2, requestId: 'new' }), true);
  });

  it('ignores stale request ids after cancel', () => {
    const lifecycle = new RequestLifecycle();
    lifecycle.begin('a');
    lifecycle.cancel('user');
    assert.equal(lifecycle.isCurrent({ requestId: 'a' }), false);
    const next = lifecycle.begin('b');
    assert.equal(lifecycle.isCurrent({ requestId: 'a' }), false);
    assert.equal(lifecycle.isCurrent({ requestId: 'b', generation: next.generation }), true);
  });
});

describe('abort helpers', () => {
  it('detects abort errors', () => {
    assert.equal(isAbortError(Object.assign(new Error('aborted'), { name: 'AbortError' })), true);
    assert.equal(isAbortError(Object.assign(new Error('x'), { code: 'ABORT_ERR' })), true);
    assert.equal(isAbortError(new Error('network down')), false);
  });

  it('mergeAbortSignals aborts when any child signal aborts', () => {
    const a = new AbortController();
    const b = new AbortController();
    const merged = mergeAbortSignals(a.signal, b.signal);
    assert.equal(merged.aborted, false);
    b.abort('stop');
    assert.equal(merged.aborted, true);
  });

  it('withSupportRef appends Ref once', () => {
    assert.equal(withSupportRef('Audio failed', 'abc-123'), 'Audio failed (Ref: abc-123)');
    assert.equal(withSupportRef('Audio failed (Ref: abc-123)', 'abc-123'), 'Audio failed (Ref: abc-123)');
    assert.equal(withSupportRef('Audio failed', null), 'Audio failed');
  });
});

describe('cancel button visibility rules', () => {
  function shouldShowCancel({
    isRecording = false,
    isProcessing = false,
    isCaptureStarting = false,
    chatSubmissionPending = false,
    streamingCount = 0,
    isCancelling = false,
  } = {}) {
    return !!(
      isRecording
      || isProcessing
      || isCaptureStarting
      || chatSubmissionPending
      || isCancelling
      || streamingCount > 0
    );
  }

  it('hides cancel when idle', () => {
    assert.equal(shouldShowCancel(), false);
  });

  it('shows cancel while listening, processing, submitting, or streaming', () => {
    assert.equal(shouldShowCancel({ isRecording: true }), true);
    assert.equal(shouldShowCancel({ isProcessing: true }), true);
    assert.equal(shouldShowCancel({ chatSubmissionPending: true }), true);
    assert.equal(shouldShowCancel({ streamingCount: 1 }), true);
  });
});
