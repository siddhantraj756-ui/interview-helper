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
*{box-sizing:border-box}[hidden]{display:none!important}
body{background:#f2f5fa;color:#182942}
header{padding:16px max(20px,calc((100% - 1140px)/2));flex-wrap:wrap;background:#10253e}
header b{font-size:17px;min-width:200px}#who{font-size:13px;color:#d7e4f4;overflow-wrap:anywhere}
nav{flex-wrap:wrap;gap:5px;padding:5px;background:#e3eaf4;border-radius:12px}
nav button{flex:auto;font-weight:600}nav button.ghost{background:transparent}
button{min-height:36px;font-weight:600}button:hover:not(:disabled){filter:brightness(.93)}
:focus-visible{outline:3px solid #65a3ff;outline-offset:2px}
section{border:1px solid #dee6f1;padding:20px;box-shadow:0 2px 5px #17314a06}
h2{font-size:18px;overflow-wrap:anywhere}h3{color:#445977}
th{background:#f3f6fa;white-space:nowrap}th,td{padding:10px;vertical-align:middle}
td{overflow-wrap:anywhere;min-width:84px}tr:hover td{background:#f8faff}
input,select{background:white;min-height:36px;max-width:100%;min-width:0}input[name=reason]{min-width:0;width:230px}
td form{min-width:205px;max-width:240px}td form>*{width:100%}
label{display:grid;gap:4px;color:#465872;font-size:12px;font-weight:600;max-width:100%}
label input,label select{font-size:14px;font-weight:400;color:#152a44}
form{gap:10px;align-items:end}
#status{position:sticky;top:8px;z-index:3;box-shadow:0 2px 8px #11223318}
.pill{font-weight:600;padding:4px 10px;background:#e4efff;color:#20488a}
.danger{background:#ffe7e4;color:#982217}
dialog{max-width:min(440px,92vw);width:100%;border:0;border-radius:16px;padding:24px;color:inherit;box-shadow:0 20px 70px #00163340}
dialog::backdrop{background:#0d233f85}dialog p{white-space:pre-line;overflow-wrap:anywhere}dialog form{justify-content:flex-end}
.actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.actions>div{padding:14px;background:#f6f8fc;border-radius:10px}.actions h3{margin:0 0 10px}
.actions label{flex:1 1 130px}.actions input,.actions select{width:100%}
@media(max-width:600px){main{padding:10px}section{padding:12px}nav button{width:44%}header{padding:12px}#who{order:3}#searchForm input{flex-basis:100%!important}}
@media(max-width:600px){
  #results{display:block}#results tr:first-child{display:none}
  #results tr{display:grid;grid-template-columns:1fr auto;gap:4px 8px;border-top:1px solid #dee6f1;padding:10px 0}
  #results td{min-width:0;border:0;padding:0}#results td:first-child{grid-column:1/-1;font-weight:600}
  #results td:nth-child(3)::before{content:'Created · '}#results td:nth-child(3){color:#50637d;grid-column:1}
  #results td:nth-child(4){grid-column:2;grid-row:2/4}
  #searchForm button{width:100%}
}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:12px 0;overflow-wrap:anywhere}
section>button+button{margin-left:8px}
@media(max-width:820px){.actions{grid-template-columns:1fr}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}
.metrics div{background:#f2f6fc;border-radius:9px;padding:12px;color:#4e607a}
.metrics strong{display:block;font-size:19px;color:#14213d;font-variant-numeric:tabular-nums}
#tab-reports td{font-variant-numeric:tabular-nums}
.coverage{background:#fff5d9;color:#6b4817;padding:10px;border-radius:8px}
</style></head><body>
<header><b>OpenCluely operations · ${require('../usage/meter').environment()} mode</b><span id="who"></span><button class="ghost" id="signout" hidden>Sign out</button></header>
<main>
<div id="signin"><section><h2>Sign in</h2><p class="muted" id="signinNote">Operators sign in with their OpenCluely account. Access depends on server roles.</p><div id="clerk"></div></section></div>
<div id="app" hidden>
<dialog aria-labelledby="confirmTitle"><h2 id="confirmTitle"></h2><p></p><form method="dialog"><button class="ghost" value="cancel" autofocus>Cancel</button><button value="confirm">Confirm</button></form></dialog>
<div id="status" role="status" hidden></div>
<nav><button data-tab="accounts">Accounts</button><button data-tab="ops" class="ghost">Operations</button><button data-tab="plans" class="ghost">Plans</button><button data-tab="reports" class="ghost">Reports & audit</button></nav>
<div id="tab-accounts"><section><h2>Find an account</h2>
<form id="searchForm"><input type="search" aria-label="Find an account" name="q" placeholder="Email, account ID, payment ID, order_… or pay_…" style="flex:1" required minlength="3"><button>Search</button></form>
<p class="muted" id="resultNote" role="status">Search by email prefix, account ID, order or payment reference.</p>
<table id="results"></table></section><div id="account"></div></div>
<div id="tab-ops" hidden></div>
<div id="tab-plans" hidden></div>
<div id="tab-reports" hidden></div>
</div></main>
<script>
const PUBLISHABLE_KEY = ${JSON.stringify(key).replace(/</g, '\\u003c')};
let tokenProvider = null, me = null, currentAccount = null;
let searchVersion = 0, accountVersion = 0, activeTab = 'accounts';
const readable = error => ({
  REASON_REQUIRED:'Enter at least five characters for the reason.',
  ADMIN_FORBIDDEN:'Your role does not allow this action.',
  BILLING_NOT_CONFIGURED:'Billing is unavailable in this environment.',
  SECOND_APPROVER_REQUIRED:'Ask a different finance operator to approve.',
  INVALID_SECONDS:'Check the amount of time and try again.',
  AUTH_REQUIRED:'Sign in again to continue.'
}[error.message] || error.message.replaceAll('_',' '));
function confirmChange(form, label, reason) {
  // A close event can arrive after another action opens. Isolate each decision.
  const dialog = $('dialog').cloneNode(true), row = form.closest('tr');
  $('dialog').replaceWith(dialog);
  const target = form.closest('#account')?.querySelector('h2')?.textContent;
  const summary = Array.from(form.querySelectorAll('label')).filter(l => l.lastChild.name !== 'reason' && l.lastChild.value)
    .map(l => l.firstChild.textContent + ' · ' + (l.lastChild.selectedOptions?.[0]?.textContent || l.lastChild.value));
  $('#confirmTitle').textContent = label + '?';
  dialog.querySelector('p').textContent = [target, row && Array.from(row.cells).slice(0,-1).map(c=>c.innerText).join(' · '),
    ...summary, 'Reason · '+reason, label === 'Suspend account' ? 'This also ends any open session.' : null,
    label === 'Enable' ? 'Other revisions of this plan will be retired.' : null].filter(Boolean).join('\\n');
  dialog.returnValue = '';
  const submit = dialog.querySelector('[value=confirm]');
  submit.textContent = label;
  submit.className = form.querySelector('button').className;
  return new Promise(resolve => {
    dialog.addEventListener('close',()=>resolve(dialog.isConnected && dialog.returnValue==='confirm'),{once:true});
    dialog.showModal();
  });
}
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
  const field = node => {
    const label = node.placeholder || 'Credit grant';
    if (node.tagName === 'INPUT') node.placeholder = node.name === 'reason' ? 'Why is this needed?' : '';
    return el('label',{},label,node);
  };
  const form = el('form', { 'aria-label':label }, fields.map(field), field(el('input', { name:'reason', placeholder:'Reason (required)', required:true, minlength:5, maxlength:500 })),
    el('button', { class: cls }, label));
  let pending = false, previous, key;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (pending) return;
    data.reason = data.reason.trim();
    if (data.reason.length < 5) return show('Enter at least five characters for the reason.');
    pending = true;
    const button = form.querySelector('button');
    const target = form.closest('#account') ? currentAccount : null;
    try {
      if (!await confirmChange(form,label,data.reason) || !form.isConnected) return;
      button.disabled = true;
      button.textContent = 'Saving…';
      const signature = JSON.stringify(data);
      if (previous !== signature) { previous = signature; key = crypto.randomUUID(); }
      const result = await submit({ ...data, requestKey:key });
      show(label + ' recorded.' + (result?.status ? ' Status · ' + result.status : ''),true);
      try {
        if (target && target === currentAccount) await openAccount(target);
        else if (form.closest('#tab-plans')) await loadPlans();
        else if (form.closest('#tab-ops')) await loadOps();
      } catch { show('Change recorded. Refresh the view to see the latest details.'); }
    } catch (err) { show(label + ' · ' + readable(err)); }
    finally { pending = false; button.disabled = false; button.textContent = label; }
  });
  return form;
}
async function search(q) {
  const version = ++searchVersion;
  currentAccount = null;
  accountVersion++;
  $('#account').replaceChildren();
  $('#results').replaceChildren();
  $('#status').hidden = true;
  $('#resultNote').textContent = 'Searching…';
  let accounts;
  try { ({ accounts } = await api('GET', '/accounts?q=' + encodeURIComponent(q.trim()))); }
  catch (error) { if (version === searchVersion) throw error; return; }
  if (version !== searchVersion) return;
  $('#resultNote').textContent = accounts.length ? 'Matching accounts · ' + accounts.length : 'No matching accounts. Check the spelling or reference.';
  $('#results').replaceWith(Object.assign(table(['Email', 'Status', 'Created', ''], accounts.map(a => [a.email || '—', a.status, when(a.created_at),
    el('button', { class: 'ghost', on: { click: () => openAccount(a.id).catch(e=>show(readable(e))) } }, 'Open')])), { id: 'results' }));
}
async function openAccount(id) {
  const version = ++accountVersion;
  if (currentAccount !== id) $('#account').replaceChildren();
  currentAccount = id;
  const a = await api('GET', '/accounts/' + id);
  if (version !== accountVersion) return;
  const u = a.user, w = a.wallet || {};
  const root = el('div', { id: 'account' });
  root.append(el('section', {}, el('h2', {}, u.email || u.id),
    el('button',{ class:'ghost',on:{click:()=>openAccount(id).catch(e=>show(readable(e)))} },'Refresh account'),
    el('p', {}, el('span', { class: u.status==='suspended'?'pill danger':'pill' }, u.status), u.complimentary ? el('span', { class: 'pill' }, 'complimentary') : null,
      u.roles.map(r => el('span', { class: 'pill' }, 'role: ' + r)), el('span', { class: 'muted' }, ' Account ' + u.id)),
    el('p', {}, 'Available ' + hms(w.available_seconds) + ' · held ' + hms(w.reserved_seconds) +
      ' · open session: ' + (a.openSession ? a.openSession.status + ' since ' + when(a.openSession.started_at) : 'none'))));
  if (can('credits') && u.id !== me.id) {
    root.append(el('section', {}, el('h2', {}, 'Account actions'),
      el('h3', {}, 'Resolve session'), a.openSession ? actionForm('End open session', [], b => api('POST', '/accounts/' + id + '/session/terminate', b),'warn') : el('p',{class:'muted'},'No open session.'),
      el('h3', {}, 'Access'), actionForm(u.status === 'suspended' ? 'Restore account' : 'Suspend account', [],
        b => api('POST', '/accounts/' + id + '/status', { ...b, status: u.status === 'suspended' ? 'active' : 'suspended' }), u.status === 'suspended' ? '' : 'warn'),
      el('h3', {}, 'Compensate'), actionForm('Grant support time', [el('input', { name: 'minutes', type: 'number', min: 1, max: 720, placeholder: 'Minutes', required: true }),
        el('input', { name: 'validityDays', type: 'number', min: 1, max: 365, placeholder: 'Valid days (optional)' })],
        b => api('POST', '/accounts/' + id + '/compensate', { reason: b.reason, requestKey: b.requestKey, seconds: Number(b.minutes) * 60,
          validityDays: b.validityDays ? Number(b.validityDays) : null })),
      el('h3', {}, 'Correct non-purchase time'), actionForm('Remove time', [
        el('select', { name: 'grantId', required: true }, el('option', { value: '' }, 'Choose a grant'),
          a.grants.filter(g => g.source_type !== 'purchase' && g.available_seconds > 0 && (!g.expires_at || Date.parse(g.expires_at)>Date.now()))
            .map(g => el('option', { value: g.id }, g.source_type + ' · ' + hms(g.available_seconds) + ' left · ' + when(g.granted_at) + ' · ' + g.id.slice(0,8)))),
        el('input', { name: 'seconds', type: 'number', min: 1, placeholder: 'Seconds', required: true })],
        b => api('POST', '/accounts/' + id + '/correct', { ...b, seconds: Number(b.seconds) }), 'warn')));
    const section = root.lastChild, groups = el('div',{class:'actions'});
    for (const title of section.querySelectorAll('h3')) {
      const control = title.nextElementSibling;
      if (control.querySelector('select')?.options.length === 1) control.replaceChildren(el('p',{class:'muted'},'No non-purchase time available.'));
      groups.append(el('div',{},title,control));
    }
    section.append(groups);
  }
  root.append(el('section', {}, el('h2', {}, 'Payments'), table(['Order', 'Plan', 'Amount', 'Refunded', 'Status', 'Paid', 'Attempts', can('finance') ? 'Refund' : ''],
    a.payments.map(p => [el('div',{},p.razorpay_order_id || p.id,el('div',{class:'muted'},p.razorpay_payment_id || '')), p.plan_name, rupees(p.amount_paise), rupees(p.refunded_paise), p.status, when(p.paid_at),
      (p.attempts || []).map(t => t.status).join(', ') || '—',
      can('finance') && p.status === 'paid' && u.id !== me.id ?
        a.refunds.some(r=>r.payment_id===p.id && ['review','pending','processing'].includes(r.status)) ? 'Refund in progress' : actionForm('Refund', [el('input', { name: 'rupees', type: 'number', min: 1, step: '0.01',
        max: (p.amount_paise - p.refunded_paise) / 100, placeholder: 'INR', required: true })],
        b => api('POST', '/payments/' + p.id + '/refunds', { reason: b.reason, requestKey: b.requestKey, amountPaise: Math.round(Number(b.rupees) * 100) })) : '']))));
  root.append(el('section', {}, el('h2', {}, 'Refunds and disputes'), table(['Kind', 'Amount', 'Time share', 'Held', 'Reversed', 'Status', 'Reference', 'Created', ''],
    a.refunds.map(r => [r.kind, rupees(r.amount_paise), hms(r.seconds), hms(r.held_seconds), r.reversed_seconds == null ? '—' : hms(r.reversed_seconds),
      r.status + (r.failure_code ? ' (' + r.failure_code + ')' : ''), el('div',{},r.provider_ref || r.id,el('div',{class:'muted'},a.payments.find(p=>p.id===r.payment_id)?.razorpay_order_id || r.payment_id),el('div',{},r.reason)), when(r.created_at),
      !can('finance') || u.id === me.id ? '' : r.kind === 'refund' && r.status === 'review'
        ? el('div', {}, r.requested_by === me.id ? el('p', { class: 'muted' }, 'Another finance operator must approve.')
            : actionForm('Approve', [], b => api('POST', '/refunds/' + r.id + '/approve', b)),
          actionForm('Reject', [], b => api('POST', '/refunds/' + r.id + '/reject', b), 'warn'))
        : r.kind === 'refund' && ['pending', 'processing'].includes(r.status)
          ? el('button', { class: 'ghost', on: { click: async event => {
              const button = event.currentTarget;
              button.disabled = true;
              button.textContent = 'Checking…';
              try {
                const updated = await api('POST', '/refunds/' + r.id + '/sync');
                if (root.isConnected) {
                  await openAccount(id);
                  show('Refund status · ' + updated.status, true);
                }
              } catch (error) { show('Check status · ' + readable(error)); }
              finally { button.disabled = false; button.textContent = 'Check status'; }
            } } }, 'Check status') : '']))));
  root.append(el('section', {}, el('h2', {}, 'Credit grants'), table(['Source', 'Reference', 'Original', 'Available', 'Held', 'Granted', 'Expires'],
    a.grants.map(g => [g.source_type, g.source_id, hms(g.original_seconds), hms(g.available_seconds), hms(g.reserved_seconds), when(g.granted_at), when(g.expires_at)]))));
  root.append(el('section', {}, el('h2', {}, 'Sessions'), table(['Reference','Status', 'Started', 'Ended', 'Charged', 'Held'],
    a.sessions.map(s => [s.id,s.status, when(s.started_at), when(s.ended_at), hms(s.consumed_seconds), hms(s.held_seconds)]))));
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
    el('button',{class:'ghost',on:{click:()=>tab('ops')}},'Refresh issues'),
    el('p', { class: 'muted' }, 'Checked ' + when(o.checkedAt) + '.' +
      (o.lastSweepAt ? ' Last recorded alert · ' + when(o.lastSweepAt) + '.' : '') +
      (o.findings.length ? ' Review each issue before taking action.' : ' No issues need attention.')),
    table(['Severity', 'Issue', 'Reference', 'Since', 'Account', 'Action'], o.findings.map(f => {
      const [label, role, action, path] = ISSUES[f.kind] || [f.kind, null, null];
      const self = f.userId && f.userId === me.id;
      return [el('span', { class: f.severity==='critical'?'pill danger':'pill' }, f.severity), label, f.reference, when(f.openedAt),
        f.userId ? el('button', { class: 'ghost', on: { click: () => { tab('accounts'); openAccount(f.userId).catch(e => show(e.message)); } } }, 'Open') : '—',
        action && can(role) && !self ? actionForm(action, [], b => api('POST', path(f), b), action.includes('Refund') || action.includes('End session') ? 'warn' : '') : el('span', { class: 'muted' }, self ? 'Ask another operator' : action ? 'Needs ' + role + ' role' : 'Investigate')];
    }))));
  root.hidden = activeTab !== 'ops';
  $('#tab-ops').replaceWith(root);
}
async function loadPlans() {
  const { plans } = await api('GET', '/plans');
  const root = el('div', { id: 'tab-plans' });
  root.append(el('section', {}, el('h2', {}, 'Plan revisions'), el('p', { class: 'muted' }, 'Orders keep the terms they were bought under. Enabling a revision retires other revisions of the same code.'),
    table(['Code', 'Rev', 'Name', 'Price', 'Time', 'Validity', 'Orders', 'Enabled', can('plans') ? 'Change' : ''],
      plans.map(p => [p.code, p.revision, p.name, rupees(p.price_paise), hms(p.seconds + p.bonus_seconds), p.validity_days ? p.validity_days + ' days' : 'none', p.orders,
        p.enabled ? 'yes' : 'no', can('plans') ? actionForm(p.enabled ? 'Disable' : 'Enable', [], b => api('POST', '/plans/' + p.id + '/availability', { ...b, enabled: !p.enabled }), p.enabled ? 'warn' : '') : '']))));
  if (can('plans')) root.append(el('section', {}, el('h2', {}, 'New revision (created disabled)'), actionForm('Create revision', [
    el('input', { name: 'code', placeholder: 'code', required: true, pattern: '[a-z0-9_-]{2,40}' }), el('input', { name: 'name', placeholder: 'Display name', required: true }),
    el('input', { name: 'rupees', type: 'number', min: 1, step:'0.01',max:100000,placeholder: 'Price INR', required: true }), el('input', { name: 'minutes', type: 'number', min: 1, max:6000,placeholder: 'Minutes', required: true }),
    el('input', { name: 'validityDays', type: 'number', min: 1,max:3650, placeholder: 'Validity days' })],
    b => api('POST', '/plans', { reason: b.reason, requestKey: b.requestKey, code: b.code, name: b.name, pricePaise: Math.round(Number(b.rupees) * 100),
      seconds: Number(b.minutes) * 60, validityDays: b.validityDays ? Number(b.validityDays) : null }))));
  root.hidden = activeTab !== 'plans';
  $('#tab-plans').replaceWith(root);
}
function usageTable(title, rows) {
  return table([title,'Attempts','Failed','Cancelled','Open','Input tokens','Output tokens','Images','Speech (s)','Unpriced','Est. INR'],
    rows.map(([label,x]) => [label,x.attempts,x.failures,x.cancelled,x.unfinished,x.inputTokens,x.outputTokens,x.images,
      x.speechSeconds.toFixed(2),x.unpriced,x.costInr === null ? 'Incomplete' : x.costInr.toFixed(5)]));
}
async function loadReports(from = '') {
  const root = el('div', { id: 'tab-reports' });
  if (can('finance')) {
    const r = await api('GET', '/reports/summary' + (from ? '?from=' + encodeURIComponent(from) : ''));
    const a = r.analytics, totals = a.total;
    const price = n => n === null ? 'Incomplete' : 'INR ' + n.toFixed(2);
    const card = (label,value) => el('div',{},label,el('strong',{},value));
    const reload = value => loadReports(value).catch(e => show(readable(e)));
    root.append(el('section',{},el('h2',{},r.mode === 'razorpay_test' ? 'Test activity · simulated revenue' : 'Live activity'),
      el('p',{class:'muted'},when(r.from) + ' – ' + when(r.to)),
      el('button',{class:'ghost',on:{click:()=>reload(from)}},'Refresh'),
      a.trackingSince && !a.completePeriod ? el('button',{on:{click:()=>reload(a.trackingSince)}},'Since tracking began') : null,
      from ? el('button',{on:{click:()=>reload('')}},'Last 30 days') : null,
      el('div',{class:'metrics'},
        card('Active users',a.activeUsers),card('Paying users',r.payingUsers),card('Active sessions now',a.activeSessions),
        card('Outstanding time now',hms(a.outstandingSeconds)),card('Net sales',rupees(r.netPaise)),
        card('Provider cost',price(totals.costInr)),card('Estimated margin',price(a.marginInr)),
        card('Margin rate',a.marginPercent === null ? '—' : a.marginPercent.toFixed(2)+'%')),
      !a.completePeriod ? el('p',{class:'coverage'},'Tracking began during this period. Select a covered period to estimate margin.') : null,
      totals.unpriced || totals.unfinished ? el('p',{class:'coverage'},totals.unpriced+' attempts lack rates or token counts. '+
        totals.unfinished+' attempts are open. Priced usage so far · '+price(totals.knownCostInr)) : null,
      el('p',{class:'muted'},'Active users had a session or provider activity. Outstanding time includes holds. Margin subtracts estimated provider costs from net sales and excludes fees, tax and hosting.')));
    root.append(el('section', {}, el('h2', {}, 'Sales and credits'), table(['Measure', 'Value'], [
      ['Paid orders', r.paidOrders], ['Gross', rupees(r.grossPaise)], ['Refunded and lost disputes', rupees(r.refundedPaise)], ['Net', rupees(r.netPaise)],
      ['Purchased time', hms(r.purchasedSeconds)], ['Complimentary time (not revenue)', hms(r.complimentarySeconds)], ['Time used', hms(r.consumedSeconds)]])));
    root.append(el('section',{},el('h2',{},'Provider usage'),
      el('p',{class:'muted'},'Includes complimentary usage. Fallback calls count separately. Image tokens are included in input.'),
      usageTable('Provider / model',a.providers.map(p=>[p.provider+' / '+p.model,p]).concat([['Total',totals]]))));
    root.append(el('section',{},el('h2',{},'Recent sessions · latest 50 with provider usage'),
      usageTable('Session / last attempt',a.sessions.map(s=>[el('div',{},el('code',{},s.sessionId),el('div',{class:'muted'},when(s.latest))),s]))));
  }
  const log = await api('GET', '/audit');
  root.append(el('section', {}, el('h2', {}, 'Recent operator actions'), table(['When', 'Operator', 'Action', 'Reason', 'Account', 'Reference', 'Outcome'],
    log.entries.map(x => [when(x.occurred_at), x.actor_label, x.action, x.reason, x.target_user_id || '—', x.reference || '—', x.outcome]))));
  root.hidden = $('button[data-tab="reports"]').classList.contains('ghost');
  $('#tab-reports').replaceWith(root);
}
function tab(name) {
  activeTab = name;
  $('#status').hidden = true;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-pressed',String(b.dataset.tab===name));
  for (const b of document.querySelectorAll('nav button')) b.className = b.dataset.tab === name ? '' : 'ghost';
  for (const t of ['accounts', 'ops', 'plans', 'reports']) $('#tab-' + t).hidden = t !== name;
  const load = { ops: loadOps, plans: loadPlans, reports: loadReports }[name];
  (load ? load() : Promise.resolve()).catch(e => show(e.message));
}
async function startAdmin(provider, signOut) {
  tokenProvider = provider;
  const exit = $('#signout');
  exit.hidden = !signOut;
  exit.onclick = async () => {
    exit.disabled = true;
    try { await signOut(); location.reload(); }
    catch {
      exit.disabled = false;
      if ($('#app').hidden) $('#signinNote').textContent = 'Sign out failed. Try again.';
      else show('Sign out failed. Try again.');
    }
  };
  try { me = await api('GET', '/me'); }
  catch (err) { $('#signinNote').textContent = err.status === 403 ? 'This account has no operator role.' : 'Sign-in failed: ' + err.message; return; }
  $('#signin').hidden = true; $('#app').hidden = false;
  $('#who').textContent = me.email + ' · ' + me.roles.join(', ');
  tab('accounts');
}
window.startAdmin = startAdmin;
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => tab(b.dataset.tab));
$('#searchForm').addEventListener('submit', e => { e.preventDefault(); search(new FormData(e.target).get('q')).catch(err => { $('#resultNote').textContent = 'Search failed. Try again.'; show(readable(err)); }); });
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
    const begin = () => startAdmin(() => clerk.session.getToken(), () => clerk.signOut());
    if (clerk.session) return begin();
    clerk.mountSignIn($('#clerk'), { routing: 'hash', forceRedirectUrl: location.href, fallbackRedirectUrl: location.href });
    clerk.addListener(({ session }) => { if (session && !me) begin(); });
  } catch (err) { $('#signinNote').textContent = err.message; }
})();
</script></body></html>`);
});

module.exports = router;
