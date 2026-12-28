'use strict';

const express = require('express');
const router = express.Router();

// The page holds no data. Every request carries the operator's Clerk token and
// the API enforces roles. All rendered values use textContent.
router.get('/', (_req, res) => {
  const key = process.env.CLERK_PUBLISHABLE_KEY || '';
  res.set({ 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff' }).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenCluely · Operations</title>
<style>
body{margin:0;font:14px/1.45 "Segoe UI",system-ui,sans-serif;background:#f4f6fa;color:#172033}
header{display:flex;gap:12px;align-items:center;padding:12px 20px;background:#14213d;color:#fff}
header b{flex:1}main{max-width:1180px;margin:0 auto;padding:16px 20px}
nav button,button{border:0;border-radius:8px;padding:7px 12px;background:#2547b8;color:#fff;cursor:pointer;font:inherit}
button.ghost{background:#e3e8f3;color:#172033}button.warn{background:#b42318}button:disabled{opacity:.5;cursor:default}
nav{display:flex;gap:8px;margin-bottom:14px}section{background:#fff;border-radius:12px;padding:14px 16px;margin-bottom:14px;box-shadow:0 1px 3px #0001;overflow-x:auto}
h2{font-size:16px;margin:0 0 10px}h3{font-size:14px;margin:14px 0 6px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid #edf0f5;vertical-align:top}
th{color:#5b6478;font-weight:600}form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}
input,select{font:inherit;padding:6px 8px;border:1px solid #c9d0de;border-radius:7px}input[name=reason]{min-width:240px;flex:1}
.status{padding:8px 12px;border-radius:8px;margin-bottom:12px}.ok{background:#e7f6ec;color:#11602d}.err{background:#fdecea;color:#912018}
.muted{color:#6b7385}.pill{display:inline-block;padding:1px 8px;border-radius:99px;background:#e3e8f3;margin-right:4px}
#signin{max-width:420px;margin:8vh auto}
</style></head><body>
<header><b>OpenCluely operations · test mode</b><span id="who"></span><button class="ghost" id="signout" hidden>Sign out</button></header>
<main>
<div id="signin"><section><h2>Sign in</h2><p class="muted" id="signinNote">Operators sign in with their OpenCluely account. Access depends on server roles.</p><div id="clerk"></div></section></div>
<div id="app" hidden>
<div id="status" hidden></div>
<nav><button data-tab="accounts">Accounts</button><button data-tab="ops" class="ghost">Operations</button><button data-tab="plans" class="ghost">Plans</button><button data-tab="reports" class="ghost">Reports & audit</button></nav>
<div id="tab-accounts"><section><h2>Find an account</h2>
<form id="searchForm"><input name="q" placeholder="Email, account ID, payment ID, order_… or pay_…" style="flex:1" required minlength="3"><button>Search</button></form>
<table id="results"></table></section><div id="account"></div></div>
<div id="tab-ops" hidden></div>
<div id="tab-plans" hidden></div>
<div id="tab-reports" hidden></div>
</div></main>
<script>
const PUBLISHABLE_KEY = ${JSON.stringify(key).replace(/</g, '\\u003c')};
let tokenProvider = null, me = null, currentAccount = null;
const $ = s => document.querySelector(s);
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'on') for (const [e, f] of Object.entries(v)) node.addEventListener(e, f);
    else if (k === 'class') node.className = v;
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) node.append(c instanceof Node ? c : String(c));
  return node;
}
const can = role => me?.roles.includes(role);
const rupees = p => 'INR ' + (Number(p) / 100).toFixed(2);
const hms = s => { s = Number(s) || 0; const sign = s < 0 ? '-' : ''; s = Math.abs(s);
  return sign + Math.floor(s / 3600) + 'h ' + String(Math.floor(s % 3600 / 60)).padStart(2, '0') + 'm ' + String(s % 60).padStart(2, '0') + 's'; };
const when = d => d ? new Date(d).toLocaleString() : '—';
function show(message, ok) { const s = $('#status'); s.hidden = false; s.className = 'status ' + (ok ? 'ok' : 'err'); s.textContent = message; }
async function api(method, path, body) {
  const token = await tokenProvider();
  const response = await fetch('/v1/admin' + path, { method, headers: { Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'HTTP ' + response.status), { status: response.status });
  return data;
}
function table(headers, rows) {
  return el('table', {}, el('tr', {}, headers.map(h => el('th', {}, h))),
    rows.length ? rows.map(r => el('tr', {}, r.map(c => el('td', {}, c)))) : el('tr', {}, el('td', { colspan: headers.length, class: 'muted' }, 'None')));
}
// Every change form asks for a reason and sends one request key per submission.
function actionForm(label, fields, submit, cls) {
  const form = el('form', {}, fields, el('input', { name: 'reason', placeholder: 'Reason (required)', required: true, minlength: 5, maxlength: 500 }),
    el('button', { class: cls }, label));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const button = form.querySelector('button'); button.disabled = true;
    try {
      await submit({ ...data, requestKey: crypto.randomUUID() });
      show(label + ' recorded.', true);
      if (currentAccount) await openAccount(currentAccount);
    } catch (err) { show(label + ' failed: ' + err.message, false); }
    finally { button.disabled = false; }
  });
  return form;
}
async function search(q) {
  const { accounts } = await api('GET', '/accounts?q=' + encodeURIComponent(q));
  $('#results').replaceWith(Object.assign(table(['Email', 'Status', 'Created', ''], accounts.map(a => [a.email || '—', a.status, when(a.created_at),
    el('button', { class: 'ghost', on: { click: () => openAccount(a.id) } }, 'Open')])), { id: 'results' }));
}
async function openAccount(id) {
  currentAccount = id;
  const a = await api('GET', '/accounts/' + id);
  const u = a.user, w = a.wallet || {};
  const root = el('div', { id: 'account' });
  root.append(el('section', {}, el('h2', {}, u.email || u.id),
    el('p', {}, el('span', { class: 'pill' }, u.status), u.complimentary ? el('span', { class: 'pill' }, 'complimentary') : null,
      u.roles.map(r => el('span', { class: 'pill' }, 'role: ' + r)), el('span', { class: 'muted' }, ' Account ' + u.id)),
    el('p', {}, 'Available ' + hms(w.available_seconds) + ' · held ' + hms(w.reserved_seconds) +
      ' · open session: ' + (a.openSession ? a.openSession.status + ' since ' + when(a.openSession.started_at) : 'none'))));
  if (can('credits') && u.id !== me.id) {
    root.append(el('section', {}, el('h2', {}, 'Account actions'),
      el('h3', {}, 'Resolve session'), actionForm('End open session', [], b => api('POST', '/accounts/' + id + '/session/terminate', b)),
      el('h3', {}, 'Access'), actionForm(u.status === 'suspended' ? 'Restore account' : 'Suspend account', [],
        b => api('POST', '/accounts/' + id + '/status', { ...b, status: u.status === 'suspended' ? 'active' : 'suspended' }), u.status === 'suspended' ? '' : 'warn'),
      el('h3', {}, 'Compensate'), actionForm('Grant support time', [el('input', { name: 'minutes', type: 'number', min: 1, max: 720, placeholder: 'Minutes', required: true }),
        el('input', { name: 'validityDays', type: 'number', min: 1, max: 365, placeholder: 'Valid days (optional)' })],
        b => api('POST', '/accounts/' + id + '/compensate', { reason: b.reason, requestKey: b.requestKey, seconds: Number(b.minutes) * 60,
          validityDays: b.validityDays ? Number(b.validityDays) : null })),
      el('h3', {}, 'Correct non-purchase time'), actionForm('Remove time', [
        el('select', { name: 'grantId', required: true }, el('option', { value: '' }, 'Grant…'),
          a.grants.filter(g => g.source_type !== 'purchase' && g.available_seconds > 0).map(g => el('option', { value: g.id }, g.source_type + ' · ' + hms(g.available_seconds) + ' left'))),
        el('input', { name: 'seconds', type: 'number', min: 1, placeholder: 'Seconds', required: true })],
        b => api('POST', '/accounts/' + id + '/correct', { ...b, seconds: Number(b.seconds) }), 'warn')));
  }
  root.append(el('section', {}, el('h2', {}, 'Payments'), table(['Order', 'Plan', 'Amount', 'Refunded', 'Status', 'Paid', 'Attempts', can('finance') ? 'Refund' : ''],
    a.payments.map(p => [p.razorpay_order_id || p.id, p.plan_name, rupees(p.amount_paise), rupees(p.refunded_paise), p.status, when(p.paid_at),
      (p.attempts || []).map(t => t.status).join(', ') || '—',
      can('finance') && p.status === 'paid' && u.id !== me.id ? actionForm('Refund', [el('input', { name: 'rupees', type: 'number', min: 1, step: '0.01',
        max: (p.amount_paise - p.refunded_paise) / 100, placeholder: 'INR', required: true })],
        b => api('POST', '/payments/' + p.id + '/refunds', { reason: b.reason, requestKey: b.requestKey, amountPaise: Math.round(Number(b.rupees) * 100) })) : '']))));
  root.append(el('section', {}, el('h2', {}, 'Refunds and disputes'), table(['Kind', 'Amount', 'Time share', 'Held', 'Reversed', 'Status', 'Reference', 'Created', ''],
    a.refunds.map(r => [r.kind, rupees(r.amount_paise), hms(r.seconds), hms(r.held_seconds), r.reversed_seconds == null ? '—' : hms(r.reversed_seconds),
      r.status + (r.failure_code ? ' (' + r.failure_code + ')' : ''), r.provider_ref || '—', when(r.created_at),
      !can('finance') || u.id === me.id ? '' : r.status === 'review'
        ? el('div', {}, r.requested_by === me.id ? el('p', { class: 'muted' }, 'Another finance operator must approve.')
            : actionForm('Approve', [], b => api('POST', '/refunds/' + r.id + '/approve', b)),
          actionForm('Reject', [], b => api('POST', '/refunds/' + r.id + '/reject', b), 'warn'))
        : r.kind === 'refund' && ['pending', 'processing'].includes(r.status)
          ? el('button', { class: 'ghost', on: { click: () => api('POST', '/refunds/' + r.id + '/sync').then(() => openAccount(id), e => show('Sync failed: ' + e.message)) } }, 'Check status') : '']))));
  root.append(el('section', {}, el('h2', {}, 'Credit grants'), table(['Source', 'Reference', 'Original', 'Available', 'Held', 'Granted', 'Expires'],
    a.grants.map(g => [g.source_type, g.source_id, hms(g.original_seconds), hms(g.available_seconds), hms(g.reserved_seconds), when(g.granted_at), when(g.expires_at)]))));
  root.append(el('section', {}, el('h2', {}, 'Sessions'), table(['Status', 'Started', 'Ended', 'Charged', 'Held'],
    a.sessions.map(s => [s.status, when(s.started_at), when(s.ended_at), hms(s.consumed_seconds), hms(s.held_seconds)]))));
  root.append(el('section', {}, el('h2', {}, 'Audit trail'), table(['When', 'Operator', 'Action', 'Reason', 'Reference', 'Outcome'],
    a.audit.map(x => [when(x.occurred_at), x.actor_label, x.action, x.reason, x.reference || '—', x.outcome]))));
  $('#account').replaceWith(root);
}
const ISSUES = {
  paid_without_grant: ['Paid order without time', 'finance', 'Grant purchased time', f => '/ops/payments/' + f.reference + '/recover'],
  uncaptured_payment: ['Payment authorized but not captured', 'finance', 'Check with Razorpay', f => '/ops/payments/' + f.reference + '/recover'],
  duplicate_capture: ['Customer charged twice', 'finance', 'Refund second charge', f => '/ops/captures/' + f.reference + '/refund'],
  stuck_session: ['Session past its authorization', 'credits', 'End session and release holds', f => '/ops/accounts/' + f.userId + '/release'],
  orphan_hold: ['Held time without an owner', 'credits', 'Release holds', f => '/ops/accounts/' + f.userId + '/release'],
  refund_unsettled: ['Refund not settled', 'finance', null],
  refund_awaiting_approval: ['Refund awaiting a second approver', 'finance', null],
  grant_without_payment: ['Purchased time without a paid order', null, null],
  ledger_mismatch: ['Wallet does not match ledger', null, null],
  failed_webhook: ['Provider event failed', null, null],
  abnormal_spend: ['Unusual usage', null, null],
};
async function loadOps() {
  const o = await api('GET', '/ops');
  const root = el('div', { id: 'tab-ops' });
  root.append(el('section', {}, el('h2', {}, 'Open issues · ' + o.findings.length),
    el('p', { class: 'muted' }, 'Checked ' + when(o.checkedAt) + '. Automatic reconciliation last ran ' + when(o.lastSweepAt) +
      '. Pending orders and refunds are re-checked with Razorpay automatically; the issues below need an operator or an investigation.'),
    table(['Severity', 'Issue', 'Reference', 'Since', 'Account', 'Action'], o.findings.map(f => {
      const [label, role, action, path] = ISSUES[f.kind] || [f.kind, null, null];
      const self = f.userId && f.userId === me.id;
      return [el('span', { class: 'pill' }, f.severity), label, f.reference, when(f.openedAt),
        f.userId ? el('button', { class: 'ghost', on: { click: () => { tab('accounts'); openAccount(f.userId).catch(e => show(e.message)); } } }, 'Open') : '—',
        action && can(role) && !self ? actionForm(action, [], b => api('POST', path(f), b).then(loadOps)) : el('span', { class: 'muted' }, action ? 'Needs ' + role + ' role' : 'Investigate')];
    }))));
  $('#tab-ops').replaceWith(root);
}
async function loadPlans() {
  const { plans } = await api('GET', '/plans');
  const root = el('div', { id: 'tab-plans' });
  root.append(el('section', {}, el('h2', {}, 'Plan revisions'), el('p', { class: 'muted' }, 'Orders keep the terms they were bought under. Enabling a revision retires other revisions of the same code.'),
    table(['Code', 'Rev', 'Name', 'Price', 'Time', 'Validity', 'Orders', 'Enabled', can('plans') ? 'Change' : ''],
      plans.map(p => [p.code, p.revision, p.name, rupees(p.price_paise), hms(p.seconds + p.bonus_seconds), p.validity_days ? p.validity_days + ' days' : 'none', p.orders,
        p.enabled ? 'yes' : 'no', can('plans') ? actionForm(p.enabled ? 'Disable' : 'Enable', [], b => api('POST', '/plans/' + p.id + '/availability', { ...b, enabled: !p.enabled }).then(loadPlans), p.enabled ? 'warn' : '') : '']))));
  if (can('plans')) root.append(el('section', {}, el('h2', {}, 'New revision (created disabled)'), actionForm('Create revision', [
    el('input', { name: 'code', placeholder: 'code', required: true, pattern: '[a-z0-9_-]{2,40}' }), el('input', { name: 'name', placeholder: 'Display name', required: true }),
    el('input', { name: 'rupees', type: 'number', min: 1, placeholder: 'Price INR', required: true }), el('input', { name: 'minutes', type: 'number', min: 1, placeholder: 'Minutes', required: true }),
    el('input', { name: 'validityDays', type: 'number', min: 1, placeholder: 'Validity days' })],
    b => api('POST', '/plans', { reason: b.reason, requestKey: b.requestKey, code: b.code, name: b.name, pricePaise: Math.round(Number(b.rupees) * 100),
      seconds: Number(b.minutes) * 60, validityDays: b.validityDays ? Number(b.validityDays) : null }).then(loadPlans))));
  $('#tab-plans').replaceWith(root);
}
async function loadReports() {
  const root = el('div', { id: 'tab-reports' });
  if (can('finance')) {
    const r = await api('GET', '/reports/summary');
    root.append(el('section', {}, el('h2', {}, 'Last 30 days · ' + r.mode), table(['Measure', 'Value'], [
      ['Paid orders', r.paidOrders], ['Gross', rupees(r.grossPaise)], ['Refunded and lost disputes', rupees(r.refundedPaise)], ['Net', rupees(r.netPaise)],
      ['Purchased time', hms(r.purchasedSeconds)], ['Complimentary time (not revenue)', hms(r.complimentarySeconds)], ['Time used', hms(r.consumedSeconds)]])));
  }
  const log = await api('GET', '/audit');
  root.append(el('section', {}, el('h2', {}, 'Recent operator actions'), table(['When', 'Operator', 'Action', 'Reason', 'Account', 'Reference', 'Outcome'],
    log.entries.map(x => [when(x.occurred_at), x.actor_label, x.action, x.reason, x.target_user_id || '—', x.reference || '—', x.outcome]))));
  $('#tab-reports').replaceWith(root);
}
function tab(name) {
  for (const b of document.querySelectorAll('nav button')) b.className = b.dataset.tab === name ? '' : 'ghost';
  for (const t of ['accounts', 'ops', 'plans', 'reports']) $('#tab-' + t).hidden = t !== name;
  const load = { ops: loadOps, plans: loadPlans, reports: loadReports }[name];
  (load ? load() : Promise.resolve()).catch(e => show(e.message));
}
async function startAdmin(provider) {
  tokenProvider = provider;
  try { me = await api('GET', '/me'); }
  catch (err) { $('#signinNote').textContent = err.status === 403 ? 'This account has no operator role.' : 'Sign-in failed: ' + err.message; return; }
  $('#signin').hidden = true; $('#app').hidden = false;
  $('#who').textContent = me.email + ' · ' + me.roles.join(', ');
}
window.startAdmin = startAdmin;
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => tab(b.dataset.tab));
$('#searchForm').addEventListener('submit', e => { e.preventDefault(); search(new FormData(e.target).get('q')).catch(err => show('Search failed: ' + err.message)); });
function loadScript(src, attrs = {}) {
  return new Promise((resolve, reject) => { const s = el('script', { src, crossorigin: 'anonymous', ...attrs });
    s.onload = resolve; s.onerror = () => reject(new Error('Failed to load ' + src)); document.head.append(s); });
}
(async () => {
  if (!PUBLISHABLE_KEY) { $('#signinNote').textContent = 'Sign-in is not configured on this server.'; return; }
  try {
    const host = atob(PUBLISHABLE_KEY.split('_').slice(2).join('_')).replace(/\\$$/, '');
    await loadScript('https://' + host + '/npm/@clerk/ui@1/dist/ui.browser.js');
    await loadScript('https://' + host + '/npm/@clerk/clerk-js@6/dist/clerk.browser.js', { 'data-clerk-publishable-key': PUBLISHABLE_KEY });
    const Ctor = window.Clerk;
    const clerk = typeof Ctor === 'function' ? new Ctor(PUBLISHABLE_KEY) : Ctor;
    await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
    const begin = () => { $('#signout').hidden = false; return startAdmin(() => clerk.session.getToken()); };
    $('#signout').addEventListener('click', () => clerk.signOut().then(() => location.reload()));
    if (clerk.session) return begin();
    clerk.mountSignIn($('#clerk'), { routing: 'hash', forceRedirectUrl: location.href, fallbackRedirectUrl: location.href });
    clerk.addListener(({ session }) => { if (session && !me) begin(); });
  } catch (err) { $('#signinNote').textContent = err.message; }
})();
</script></body></html>`);
});

module.exports = router;
