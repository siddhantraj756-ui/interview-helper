'use strict';

const { randomUUID } = require('node:crypto');

// Keep device identity, authorization and scheduling in Electron's main process.
// A fresh app instance must never silently continue another instance's clock.
class UsageSession {
  constructor({ request, token, base, clock = () => performance.now() }) {
    Object.assign(this, { request, token, base, clock });
    this.queue = Promise.resolve();
    this.reset();
  }

  reset() {
    clearTimeout(this.timer);
    this.requireChoice = false;
    this.device = randomUUID();
    this.startId = null;
    this.state = null;
    this.error = null;
    this.sessionBase = null;
    this.stopIntent = null;
  }

  managedHeaders() {
    if (!this.snapshot().managed) return {};
    return { 'x-session-device': this.device, 'x-usage-session': this.state.session.id };
  }

  snapshot() {
    if (this.sessionBase && this.sessionBase !== this.base()) this.reset();
    if (!this.state) return { error: this.error };
    const { session, availableSeconds } = this.state;
    const active = session?.status === 'active';
    const sinceRead = active ? Math.max(0, this.clock() - this.received) : 0;
    const elapsed = active ? Math.min(this.interval, this.elapsedAtRead + sinceRead) : 0;
    const remainingMs = active ? Math.max(0, this.duration - sinceRead) : 0;
    const unconfirmed = active ? Math.min(session.reservedSeconds, Math.floor(elapsed / 1000)) : 0;
    return {
      managed: !!(active && session.owned && remainingMs && !this.error && !this.stopIntent),
      requireChoice: this.requireChoice,
      status: session?.status || 'ready', owned: !!session?.owned,
      remainingSeconds: availableSeconds + (session?.reservedSeconds || 0) - unconfirmed,
      elapsedSeconds: (session?.consumedSeconds || 0) + unconfirmed,
      reservedSeconds: (session?.reservedSeconds || 0) - unconfirmed,
      expired: active && !remainingMs, error: this.error,
    };
  }

  send(action) {
    const device = this.device;
    const token = this.token();
    const base = this.base();
    const run = async () => {
      if (device !== this.device || !token || token !== this.token() || base !== this.base()) {
        return { error: 'AUTH_REQUIRED' };
      }
      if (this.sessionBase && base !== this.sessionBase) {
        this.reset();
        return { error: 'ACCOUNT_CHANGED' };
      }
      this.sessionBase = base;
      const session = this.state?.session;
      if (action === 'personal') {
        if (session?.status !== 'active' && !this.error) this.requireChoice = false;
        return this.snapshot();
      }
      if (action === 'heartbeat' && (this.stopIntent || session?.status !== 'active')) return this.snapshot();
      if (action === 'pause' || action === 'end') this.stopIntent = action;
      if (action === 'start' || action === 'resume') this.stopIntent = null;
      const read = action === 'current';
      const start = action === 'start';
      if (!read && !start && !session) return this.snapshot();
      if (start) this.startId ||= randomUUID();
      const path = read ? '/current' : start ? '' : '/' + session.id + '/' + action;
      const sent = this.clock();
      try {
        const response = await this.request(read ? 'GET' : 'POST', base + '/v1/usage/sessions' + path, {
          headers: { Authorization: 'Bearer ' + token, 'x-session-device': device },
          timeoutMs: 8000, bodyObj: read ? undefined : start ? { id: this.startId } : { revision: session.revision },
        });
        if (device !== this.device || token !== this.token() || base !== this.base()) return { error: 'ACCOUNT_CHANGED' };
        if (!response.ok) {
          this.error = response.body?.error || 'SESSION_UNAVAILABLE';
          if (start && response.status < 500) this.startId = null;
        } else {
          this.error = null;
          this.state = response.body;
          if (start || this.state.session) this.startId = null;
          this.received = this.clock();
          const s = this.state.session;
          if (s?.owned && s.status === 'active') this.requireChoice = true;
          this.duration = Date.parse(s?.authorizedUntil) - Date.parse(this.state.serverTime);
          clearTimeout(this.timer);
          if (s?.status === 'active' && s.owned) {
            this.interval = Date.parse(s.authorizedUntil) - Date.parse(s.confirmedAt);
            this.elapsedAtRead = this.interval - this.duration;
            if (this.stopIntent) {
              this.error = 'STOP_UNCONFIRMED';
              return this.snapshot();
            }
            const delay = this.duration - Math.max(0, this.interval - 15000) - (this.received - sent) / 2;
            this.timer = setTimeout(() => {
              if (device === this.device && this.state?.session === s) this.send('heartbeat');
            }, Math.max(100, delay));
            this.timer.unref?.();
          } else {
            this.stopIntent = null;
            this.interval = this.elapsedAtRead = 0;
          }
        }
      } catch {
        if (device !== this.device) return { error: 'ACCOUNT_CHANGED' };
        this.error = 'CONNECTION_LOST';
      }
      // An unacknowledged pause/end must never keep renewing in the background.
      if (this.error) clearTimeout(this.timer);
      return this.snapshot();
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  async stop() {
    clearTimeout(this.timer);
    await this.queue;
    const s = this.state?.session;
    if (s?.owned && ['active', 'paused'].includes(s.status)) await this.send('end');
    this.reset();
  }
}

module.exports = { UsageSession };
