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
    <header><strong>Billing &amp; Credits</strong><span class="usage-state" role="status"></span></header>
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
    <div class="usage-warning" role="status" hidden></div>
    <select class="usage-packs" aria-label="Compare test packs" hidden></select>
    <footer>
      <div class="usage-pack"><strong>Test mode</strong><b data-pack-name></b>
        <div class="usage-offer" aria-live="polite"></div>
      </div>
    </footer>
    <p class="usage-terms">One-time pack · No real charge or auto-renewal. Time runs while active, even on mute. Pause or end to stop. Buying more time does not reset your monthly answer limit.</p>
    <div class="usage-notice" role="status"></div>
    <details class="usage-details">
      <summary>Balance, payments &amp; support</summary>
      <div data-totals></div>
      <div data-history>
        <div data-expiry></div>
        <div class="record-tabs" role="group" aria-label="History">
          <button data-view="payments" aria-pressed="true">Payments</button>
          <button data-view="sessions" aria-pressed="false">Sessions</button>
          <button data-view="ledger" aria-pressed="false">Credits</button>
        </div>
        <div data-entries></div>
        <button data-more hidden>Show older entries</button>
        <div data-feedback role="status"></div>
        <strong data-contact></strong>
      </div>
      <p>Test receipts are not tax invoices. For refund questions, copy the order reference from Payments and contact support.</p>
      <p>Missing credits? Refresh first. If the payment still shows as paid without credit, share the order reference with support. Never share keys or card details.</p>
    </details>`;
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
  const packs = find('.usage-packs');
  const terms = p => '₹' + (p.amountPaise / 100).toLocaleString('en-IN') + ' · ' + p.seconds/60 +
    ' min · ' + (p.validityDays ? p.validityDays + ' days' : 'No expiry');
  let billing, catalogue = [], cap, selected;
  function choosePack() {
    selected = catalogue.find(p => p.id === packs.value);
    find('[data-pack-name]').textContent = selected?.name || '';
    buy.dataset.planId = selected?.id || '';
    find('.usage-offer').textContent = selected ? terms(selected) + (cap ? ' · ' + cap + ' answers/month' : '')
      : 'Pack unavailable. Refresh to try again.';
  }
  packs.addEventListener('change', choosePack);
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
    const warning = find('.usage-warning');
    // Preserve the threshold across an interrupted connection. The connection
    // message takes precedence while offline, without a second live announcement.
    const low = state.owned && state.status === 'active' && state.remainingSeconds <= 1800;
    const threshold = [1,5,15,30].find(m => state.remainingSeconds <= m*60);
    const text = low ? (state.remainingSeconds ? threshold + ' min or less remaining. Add time before the session ends.' : 'Out of time. Add credits to restart.') : '';
    if (warning.textContent !== text) warning.textContent = text;
    warning.hidden = !text;
    if (hub) hub.classList.toggle('usage-low', !!text);
    if (billing) find('[data-totals]').textContent = 'Purchased ' + clock(billing.purchased) +
      ' · Consumed ' + clock(billing.consumed) + ' · Reserved ' + clock(state.reservedSeconds || 0) +
      ' (included in remaining)';
    const active = state.status === 'active';
    const paused = state.status === 'paused';
    const remote = active && !state.owned;
    personal.hidden = !state.requireChoice || active || !!state.error;
    personal.disabled = busy;
    const mode = state.managed ? 'managed' : state.requireChoice ? 'blocked' :
      state.preference === 'managed' ? 'selected' : 'byok';
    const plan = document.getElementById('planStatus');
    if (plan && !buy.disabled) plan.textContent = state.managed ? 'Managed AI and speech' :
      mode !== 'byok' ? 'Managed selected. Start or resume a session to continue.' : 'Your keys (BYOK)';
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
        if (control && find('.usage-details').open) records.load();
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
    notice.textContent = 'Finish test checkout in your browser. Return here to check your balance automatically, or select Refresh.';
    polling = setInterval(async () => {
      if (card.hidden || ++refreshCount > 12) {
        clearInterval(polling);
        notice.textContent = 'Still waiting for confirmation. Refresh before retrying. If you paid, check Payments for the order reference.';
        return;
      }
      await refresh();
    }, 10000);
  }
  window.addEventListener('focus', () => {
    if (!card.hidden && polling && refreshCount <= 12) refresh();
  });
  const records = createBillingHistory(card, api, clock);
  find('.usage-details').addEventListener('toggle', event => {
    if (event.target.open && !card.hidden) refresh();
  });
  return function accountChanged(status, reopened = false) {
    if (!card.hidden && status?.sessionPresent && !status.user && !status.needsReauth &&
        status.usageState?.owned && ['active','paused'].includes(status.usageState.status)) {
      // Do not hide Pause/End or relabel a running lease as BYOK when /me times out.
      render(status.usageState);
      return;
    }
    if (accountId !== status?.user?.id) {
      selected = null;
      billing = null;
      records.reset();
      find('[data-expiry]').textContent = '';
      find('[data-totals]').textContent = '';
      find('.usage-details').open = false;
      hub?.classList.remove('usage-low');
    }
    accountId = status?.user?.id;
    card.hidden = !(status?.testCheckout && status.user && !status.user.entitlements?.managedAi);
    if (card.hidden || !status.checkoutPending) {
      clearInterval(polling);
      polling = null;
      notice.textContent = '';
    }
    if (card.hidden) {
      window.dispatchEvent(new CustomEvent('usage-mode', { detail: status?.preference === 'personal' ? 'byok' : status?.user?.entitlements?.managedAi ? 'managed' : null }));
      if (badge) {
        badge.textContent = 'Settings';
        hub.classList.remove('usage-live');
        hub.title = 'Settings';
        hub.setAttribute('aria-label', 'Settings');
      }
      return;
    }
    catalogue = status.checkoutPending && status.testPlan ? [status.testPlan] : status.testPlans || [];
    cap = status.monthlyLimit;
    packs.replaceChildren(...catalogue.map(p => new Option(p.name + ' · ' + terms(p), p.id)));
    packs.hidden = catalogue.length < 2;
    packs.disabled = !!status.checkoutPending;
    if (!status.checkoutPending && catalogue.some(p => p.id === selected?.id)) packs.value = selected.id;
    else if (status.testPlan) packs.value = status.testPlan.id;
    choosePack();
    buy.textContent = status.checkoutPending ? 'Reopen checkout' : 'Buy test credits';
    buy.disabled = !selected;
    billing = status.overview;
    if (!billing) find('[data-totals]').textContent = '';
    find('[data-expiry]').textContent = billing ? billing.expiring.map(g =>
      clock(g.seconds) + ' expires ' + new Date(g.date).toLocaleString()).join(' · ') :
      'Balance details unavailable. Refresh to retry.';
    if (find('.usage-details').open) records.load();
    if (status.checkoutPending && (!polling || reopened)) monitorCheckout();
    const pending = billing?.payments?.find(p => p.id === status.pendingPaymentId);
    if (status.confirmedPayment?.status === 'paid') {
      notice.dataset.kind = 'paid';
      notice.textContent = 'Payment confirmed · ' + status.confirmedPayment.seconds / 60 + ' minutes credited. View your receipt in Payments.';
    } else {
      delete notice.dataset.kind;
    }
    if (status.checkoutPending && pending?.attempt === 'failed')
      notice.textContent = 'Payment failed. Reopen checkout to retry.';
    update('snapshot');
  };
};

function createBillingHistory(card, api, clock) {
  const find = selector => card.querySelector(selector);
  const list = find('[data-entries]');
  const feedback = find('[data-feedback]');
  const more = find('[data-more]');
  const contact = find('[data-contact]');
  const tabs = card.querySelectorAll('[data-view]');
  let view = 'payments', next, version = 0;
  const date = value => new Date(value).toLocaleString();
  const sources = { purchase:'Purchase', trial:'Trial', promotion:'Promotion', support:'Support credit' };

  function entry(row) {
    const item = document.createElement('article');
    function add(tag, value) {
      const element = document.createElement(tag);
      element.textContent = value;
      item.append(element);
      return element;
    }
    function action(label, handler) {
      const button = add('button', label);
      button.type = 'button';
      button.onclick = async () => {
        button.disabled = true;
        try {
          const message = await handler();
          if (item.isConnected) feedback.textContent = message;
        } catch {
          if (item.isConnected) feedback.textContent = 'Please retry.';
        } finally { button.disabled = false; }
      };
      return button;
    }
    let ref = row.id;
    if (view === 'payments') {
      const status = row.status === 'pending' && row.attempt === 'failed' ? 'Attempt failed · retry checkout' : row.status;
      add('strong', row.plan_name + ' · ' + row.currency + ' ' + (row.amount_paise/100).toFixed(2) + ' · ' + status);
      add('div', date(row.paid_at || row.created_at) + ' · ' + clock(row.grant_seconds));
      ref = row.razorpay_order_id || row.id;
      if (row.paid_at && ['paid','refunded'].includes(row.status)) {
        action('Save test receipt', async () => {
          const result = await api.billingReceipt(row.id);
          return result === 'saved' ? 'Test receipt saved.' : result === 'cancelled' ? 'Save cancelled.' : 'Could not save receipt. Retry as a .txt file.';
        }).dataset.receipt = row.id;
      }
    } else if (view === 'sessions') {
      add('strong', clock(row.consumed_seconds) + ' charged · ' + row.status.replace('_',' '));
      add('div', date(row.started_at) + ' – ' + (row.ended_at ? date(row.ended_at) : 'In progress'));
      if (!row.pauses_tracked) add('div', 'Earlier pause details unavailable.');
      for (const pause of row.pauses || []) add('div', 'Paused ' + date(pause.start) + ' – ' + (pause.end ? date(pause.end) : 'now'));
    } else {
      const labels = { grant:sources[row.source_type], consume:'Session usage', expire:'Expired',
        reverse:row.payment_status === 'refunded' ? 'Refund' : 'Reversal' };
      add('strong', labels[row.kind] + ' · ' + (row.seconds > 0 ? '+' : '−') + clock(Math.abs(row.seconds)));
      add('div', date(row.occurred_at) + (row.kind === 'grant' ? '' : ' · ' + sources[row.source_type]));
      ref = row.session_id || row.order_ref || 'ledger-' + row.id;
    }
    add('div', ref).className = 'record-ref';
    action('Copy reference', async () => await api.copyToClipboard(ref) ? 'Reference copied.' : 'Select and copy the reference above.');
    return item;
  }

  function reset(selected = 'payments') {
    version++;
    view = selected;
    next = null;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));
    list.replaceChildren();
    contact.textContent = feedback.textContent = '';
    more.hidden = true;
  }

  async function load(cursor = null) {
    if (!cursor) reset(view);
    const request = ++version;
    more.disabled = true;
    feedback.textContent = 'Loading…';
    const result = await api.billingHistory(view, cursor).catch(() => null);
    if (request !== version) return;
    more.disabled = false;
    if (!result) {
      feedback.textContent = 'History unavailable. Refresh to retry.';
      return;
    }
    contact.textContent = result.support ? 'Billing support · ' + result.support : 'Contact your account administrator for billing help.';
    feedback.textContent = '';
    if (!result.entries.length && !cursor) list.textContent = view === 'ledger' ? 'No credit changes yet' : 'No ' + view + ' yet';
    if (!cursor && view === 'ledger' && result.entries.length) list.textContent = 'Total credit changes · includes held time. Temporary holds and releases have no net effect.';
    list.append(...result.entries.map(entry));
    next = result.next;
    more.hidden = !next;
  }
  for (const tab of tabs) tab.onclick = () => { view = tab.dataset.view; load(); };
  more.onclick = () => load(next);
  return { reset, load };
}
