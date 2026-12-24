'use strict';

// Shared by the hub and the standalone Settings window.
window.createSessionPanel = function createSessionPanel(buy, refresh) {
  const account = document.getElementById('panel-account');
  const api = window.electronAPI;
  if (!account || !buy || !api?.usageSession) return () => {};
  const card = document.createElement('section');
  card.className = 'usage-card';
  card.hidden = true;
  card.setAttribute('aria-label', 'Test credits and sessions');
  card.innerHTML = `
    <header><strong>Session time</strong><span class="usage-state" role="status"></span></header>
    <div class="usage-clocks">
      <div><small>Remaining</small><b data-time="balance">—</b></div>
      <div><small>Active time</small><b data-time="elapsed">00:00</b></div>
    </div>
    <p class="usage-help"></p>
    <div class="usage-actions">
      <button type="button" class="btn btn-primary" data-control="primary" disabled>Checking…</button>
      <button type="button" class="btn" data-control="personal" hidden>Use personal keys</button>
      <button type="button" class="btn" data-control="end" hidden>End session</button>
    </div>
    <footer><div><strong>Test mode</strong><div class="usage-offer"></div></div></footer>
    <div class="usage-notice" role="status"></div>`;
  account.prepend(card);
  const find = selector => card.querySelector(selector);
  const primary = find('[data-control="primary"]');
  const end = find('[data-control="end"]');
  const personal = find('[data-control="personal"]');
  personal.addEventListener('click', () => update('personal'));
  const notice = find('.usage-notice');
  const hub = document.getElementById('hubSettingsButton');
  const badge = hub?.querySelector('span');
  find('footer').append(buy);
  const messages = {
    STOP_UNCONFIRMED: 'Stop was not confirmed. Renewals are off. End the session or refresh after 30 seconds.',
    OTHER_DEVICE: 'Pause on the other device, then refresh to resume here.',
    SESSION_ALREADY_OPEN: 'A session is already open. Refresh to check its status.',
    CREDITS_INSUFFICIENT: 'Add test credits, then start a new session.',
    AUTH_REQUIRED: 'Sign in again to continue.',
    CLIENT_UPDATE_REQUIRED: 'Update the app before starting a session.',
    ALREADY_COVERED: 'Your account already has managed access.',
    CONNECTION_LOST: 'Connection lost. Renewals stopped. Refresh to check your balance.',
  };
  const clock = seconds => {
    if (!Number.isFinite(seconds)) return '—';
    const pad = value => String(value).padStart(2, '0');
    const hours = Math.floor(seconds / 3600);
    return (hours ? hours + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
  };
  let action, busy = false, polling, accountId, checking = false;
  function render(state) {
    if (card.hidden || !state) return;
    const active = state.status === 'active';
    const paused = state.status === 'paused';
    const remote = active && !state.owned;
    personal.hidden = !state.requireChoice || active || !!state.error;
    personal.disabled = busy;
    const mode = state.managed ? 'managed' : state.requireChoice ? 'blocked' : 'byok';
    const plan = document.getElementById('planStatus');
    if (plan && !buy.disabled) plan.textContent = state.managed ? 'Managed AI and speech' :
      state.requireChoice ? 'Managed access stopped. Resume or choose personal keys.' : 'Your keys (BYOK)';
    window.dispatchEvent(new CustomEvent('usage-mode', { detail: mode }));
    const empty = state.remainingSeconds === 0;
    const offline = state.error || state.expired;
    const label = offline ? 'Check connection' : remote ? 'Other device' : active ? 'Running'
      : paused ? 'Paused' : empty ? 'No time left' : state.status === 'timed_out' ? 'Disconnected'
      : state.status === 'ended' ? 'Ended' : 'Ready';
    card.dataset.state = offline ? 'offline' : active ? 'active' : paused ? 'paused' : 'ready';
    if (find('.usage-state').textContent !== label) find('.usage-state').textContent = label;
    find('[data-time="balance"]').textContent = clock(state.remainingSeconds);
    find('[data-time="elapsed"]').textContent = clock(state.elapsedSeconds);
    find('.usage-help').textContent = offline
      ? messages[state.error] || 'Session status unavailable. Refresh before continuing.'
      : remote ? messages.OTHER_DEVICE
      : active ? 'Managed AI and speech are on. Test time runs even when muted.'
      : paused ? 'Time is paused. Resume here to continue on this device.'
      : empty ? 'Buy test credits to start. Personal keys still work at zero balance.'
      : 'Start to use Managed AI and speech. Test time runs even when muted.';
    action = offline || remote ? 'current' : active ? 'pause' : paused ? 'resume' : 'start';
    primary.textContent = busy ? 'Updating…' : { current: 'Refresh session', pause: 'Pause',
      resume: state.owned ? 'Resume' : 'Resume here', start: 'Start test session' }[action];
    primary.hidden = empty && action === 'start';
    primary.disabled = busy || (action === 'start' && !state.remainingSeconds);
    end.hidden = !state.owned || !(active || paused);
    end.disabled = busy;
    if (badge) {
      const live = active || paused;
      badge.textContent = live ? (offline ? 'Check' : paused ? 'Paused' : clock(state.remainingSeconds)) : 'Settings';
      hub.classList.toggle('usage-live', live);
      hub.dataset.usageState = card.dataset.state;
      hub.title = live ? label + ' · Session controls in Settings → Account' : 'Settings';
      hub.setAttribute('aria-label', hub.title);
    }
  }
  async function update(command) {
    if (busy || card.hidden) return;
    const current = accountId;
    const control = command !== 'snapshot';
    if (control) {
      busy = true;
      primary.disabled = end.disabled = true;
      primary.textContent = 'Updating…';
    }
    try {
      const state = await api.usageSession(command);
      if (accountId === current && (control || !busy)) {
        if (control) busy = false;
        render(state);
      }
    } catch {
      if (control) busy = false;
      render({ error: 'CONNECTION_LOST' });
    } finally { if (control) busy = false; }
  }
  primary.addEventListener('click', () => update(action));
  end.addEventListener('click', () => update('end'));
  window.addEventListener('hub-settings-opened', () => {
    if (!hub?.classList.contains('usage-live')) return;
    document.querySelector('.settings-nav-btn[data-panel="account"]')?.click();
    card.scrollIntoView({ block: 'start' });
  });
  setInterval(() => {
    if (!card.hidden && !checking) {
      checking = true;
      update('snapshot').finally(() => { checking = false; });
    }
  }, 1000);

  let refreshCount = 0;
  function monitorCheckout() {
    clearInterval(polling);
    refreshCount = 0;
    notice.textContent = 'Awaiting test payment. Your balance will refresh automatically.';
    polling = setInterval(async () => {
      if (card.hidden || ++refreshCount > 12) {
        clearInterval(polling);
        notice.textContent = 'Payment not confirmed. Refresh or reopen checkout to retry.';
        return;
      }
      await refresh();
    }, 10000);
  }
  window.addEventListener('focus', () => {
    if (!card.hidden && polling && refreshCount <= 12) refresh();
  });
  return function accountChanged(status, reopened = false) {
    accountId = status?.user?.id;
    card.hidden = !(status?.testCheckout && status.user && !status.user.entitlements?.managedAi);
    if (card.hidden || !status.checkoutPending) {
      clearInterval(polling);
      polling = null;
      notice.textContent = '';
    }
    if (card.hidden) {
      window.dispatchEvent(new CustomEvent('usage-mode', { detail: status?.user?.entitlements?.managedAi ? 'managed' : null }));
      if (badge) {
        badge.textContent = 'Settings';
        hub.classList.remove('usage-live');
        hub.title = 'Settings';
        hub.setAttribute('aria-label', 'Settings');
      }
      return;
    }
    const plan = status.testPlan;
    find('.usage-offer').textContent = plan
      ? '₹' + (plan.amountPaise / 100).toLocaleString('en-IN') + ' · ' + (plan.seconds / 60) +
        ' min · ' + (plan.validityDays ? plan.validityDays + ' days' : 'No expiry')
      : 'Pack unavailable. Refresh to try again.';
    if (status.monthlyLimit) find('.usage-offer').textContent += ' · ' + status.monthlyLimit + ' answers/month';
    buy.textContent = status.checkoutPending ? 'Reopen checkout' : 'Buy test credits';
    buy.disabled = !plan;
    if (status.checkoutPending && (!polling || reopened)) monitorCheckout();
    update('snapshot');
  };
};
