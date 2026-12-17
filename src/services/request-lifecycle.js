/**
 * Tracks the active question-processing generation so cancelled / stale
 * LLM streams and speech workflows cannot update the UI after Cancel.
 */
class RequestLifecycle {
  constructor() {
    this.generation = 0;
    this.activeRequestId = null;
    this.abortController = null;
    this.busy = false;
    this.reason = null;
  }

  begin(requestId = null) {
    // Starting a new request cancels any in-flight work.
    this._abortCurrent('superseded');
    this.generation += 1;
    this.activeRequestId = requestId || null;
    this.abortController = new AbortController();
    this.busy = true;
    this.reason = null;
    return {
      generation: this.generation,
      requestId: this.activeRequestId,
      signal: this.abortController.signal,
    };
  }

  isCurrent({ generation = null, requestId = null } = {}) {
    if (generation != null && Number(generation) !== this.generation) return false;
    if (requestId != null) {
      // After cancel/idle there is no active request — any specific id is stale.
      if (!this.activeRequestId || requestId !== this.activeRequestId) return false;
    }
    return true;
  }

  markIdle() {
    this.busy = false;
    this.activeRequestId = null;
    this.abortController = null;
  }

  cancel(reason = 'user') {
    const cancelledGeneration = this.generation;
    const cancelledRequestId = this.activeRequestId;
    this._abortCurrent(reason);
    this.generation += 1;
    this.activeRequestId = null;
    this.abortController = null;
    this.busy = false;
    this.reason = reason;
    return {
      cancelledGeneration,
      cancelledRequestId,
      generation: this.generation,
      reason,
    };
  }

  getStatus() {
    return {
      generation: this.generation,
      requestId: this.activeRequestId,
      busy: this.busy,
      aborted: !!this.abortController?.signal?.aborted,
      reason: this.reason,
    };
  }

  _abortCurrent(reason) {
    const ctrl = this.abortController;
    this.abortController = null;
    if (!ctrl || ctrl.signal.aborted) return;
    try {
      ctrl.abort(reason);
    } catch (_) {
      try { ctrl.abort(); } catch (__) { /* ignore */ }
    }
  }
}

function mergeAbortSignals(...signals) {
  const active = signals.filter(Boolean);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any(active);
  }
  const controller = new AbortController();
  for (const signal of active) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => {
      if (!controller.signal.aborted) controller.abort(signal.reason);
    }, { once: true });
  }
  return controller.signal;
}

function isAbortError(error) {
  if (!error) return false;
  if (error.name === 'AbortError') return true;
  if (error.code === 'ABORT_ERR') return true;
  const message = String(error.message || error);
  return /aborted|abort(ed)?|cancelled|canceled/i.test(message);
}

/** Append a short support Ref so logs and chat errors can be correlated. */
function withSupportRef(message, requestId) {
  const text = String(message || '').trim();
  const id = typeof requestId === 'string' ? requestId.trim() : '';
  if (!text) return id ? `Ref: ${id}` : '';
  if (!id || /\bRef:\s*/i.test(text)) return text;
  return `${text} (Ref: ${id})`;
}

module.exports = {
  RequestLifecycle,
  mergeAbortSignals,
  isAbortError,
  withSupportRef,
};
