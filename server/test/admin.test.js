'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startTestServer, request, testToken, closeDb, query } = require('./helpers');
const { upsertUser } = require('../src/users/service');
const { changeRole } = require('../scripts/admin-role');
const { createUsageService } = require('../src/usage/sessions');
const { createCreditService } = require('../src/credits/service');

test('roles, reasons, replay, session recovery, suspension, corrections, plans and audit', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook' });
  const ctx = await startTestServer();
  t.after(async () => { await ctx.close(); await closeDb(); });
  const tag = randomUUID().slice(0, 8);
  const ops = `ops-${tag}@opencluely.test`, viewer = `viewer-${tag}@opencluely.test`;
  const customer = `customer-${tag}@example.test`;
  const call = (who, method, path, body) => request(ctx.port, method, '/v1/admin' + path,
    { headers: who ? { Authorization: 'Bearer ' + testToken(who) } : {}, body });
  const user = await upsertUser({ loginSubject: 'test-subject:' + customer, email: customer });
  const operator = await upsertUser({ loginSubject: 'test-subject:' + ops, email: ops });
  await upsertUser({ loginSubject: 'test-subject:' + viewer, email: viewer });

  // No role, anonymous and wrong role are all refused by the server.
  assert.equal((await call(null, 'GET', '/me')).status, 401);
  assert.equal((await call(customer, 'GET', '/me')).status, 403);
  assert.equal((await call(customer, 'GET', '/accounts?q=' + customer)).status, 403);
  await assert.rejects(changeRole('grant', viewer, 'support', 'no'), /REASON_REQUIRED/);
  assert.equal(await changeRole('grant', viewer, 'support', 'Support rota for test week'), 'changed');
  assert.equal(await changeRole('grant', viewer, 'support', 'Support rota for test week'), 'unchanged');
  for (const role of ['credits', 'plans', 'finance']) await changeRole('grant', ops, role, 'Operations test fixture');
  assert.deepEqual((await call(viewer, 'GET', '/me')).json.roles, ['support']);
  const key = () => randomUUID();
  const grant = { reason: 'Compensate outage on 28 Dec', seconds: 600, validityDays: 30 };
  assert.equal((await call(viewer, 'POST', `/accounts/${user.id}/compensate`, { ...grant, requestKey: key() })).status, 403);

  // Search by email prefix, account ID, payment ID and provider order ID.
  const { rows: [plan] } = await query(`INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled)
    VALUES ('admin-${tag}',1,'Admin pack',100000,10800,60,true) RETURNING *`);
  const { rows: [payment] } = await query(`INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,
    plan_code,plan_name,plan_revision,grant_seconds,validity_days,idempotency_key,razorpay_order_id,razorpay_payment_id,paid_at)
    VALUES ($1,100000,'paid','razorpay_test',$2,$3,'Admin pack',1,10800,60,$4,$5,$6,now()) RETURNING *`,
  [user.id, plan.id, plan.code, key(), 'order_' + tag, 'pay_' + tag]);
  const wallet = createCreditService();
  const { grantIds: [purchase] } = await wallet.apply(user.id, { kind: 'grant', operationId: 'order:' + payment.id,
    sourceType: 'purchase', sourceId: payment.id, planId: plan.id, seconds: 10800 });
  for (const q of [`customer-${tag}`, user.id, payment.id, 'order_' + tag, 'pay_' + tag]) {
    const found = await call(viewer, 'GET', '/accounts?q=' + encodeURIComponent(q));
    assert.deepEqual(found.json.accounts.map(a => a.id), [user.id], q);
  }
  assert.equal((await call(viewer, 'GET', '/accounts?q=%25%25')).status, 400);
  assert.deepEqual((await call(viewer, 'GET', '/accounts?q=' + encodeURIComponent('%' + tag))).json.accounts, []);

  // Reason and request key are mandatory. A repeated key does not grant twice.
  assert.equal((await call(ops, 'POST', `/accounts/${user.id}/compensate`, { ...grant, reason: ' ', requestKey: key() })).json.error, 'REASON_REQUIRED');
  assert.equal((await call(ops, 'POST', `/accounts/${user.id}/compensate`, grant)).json.error, 'REQUEST_KEY_REQUIRED');
  assert.equal((await call(ops, 'POST', `/accounts/${operator.id}/compensate`, { ...grant, requestKey: key() })).json.error, 'SELF_ACTION');
  const once = key();
  const first = await call(ops, 'POST', `/accounts/${user.id}/compensate`, { ...grant, requestKey: once });
  assert.equal(first.status, 200);
  assert.equal((await call(ops, 'POST', `/accounts/${user.id}/compensate`, { ...grant, requestKey: once })).json.replayed, true);
  assert.equal((await wallet.balance(user.id)).availableSeconds, 11400);

  // Corrections cannot remove paid time and cannot overdraw a support grant.
  const correct = body => call(ops, 'POST', `/accounts/${user.id}/correct`, { reason: 'Granted to the wrong account', requestKey: key(), ...body });
  assert.equal((await correct({ grantId: purchase, seconds: 60 })).json.error, 'USE_REFUND_FOR_PURCHASE');
  assert.equal((await correct({ grantId: first.json.grantId, seconds: 601 })).json.error, 'GRANT_BALANCE_TOO_LOW');
  assert.equal((await correct({ grantId: first.json.grantId, seconds: 100 })).status, 200);
  assert.equal((await wallet.balance(user.id)).availableSeconds, 11300);

  // A stuck session is ended by an operator. Only confirmed time is charged.
  const session = randomUUID(), device = randomUUID();
  await createUsageService().run(user.id, 'start', { id: session, deviceId: device });
  const ended = await call(ops, 'POST', `/accounts/${user.id}/session/terminate`, { reason: 'Customer laptop crashed mid session', requestKey: key() });
  assert.equal(ended.status, 200);
  assert.equal(ended.json.session.status, 'ended');
  const after = await wallet.balance(user.id);
  assert.equal(after.reservedSeconds, 0);
  const { rows: [charged] } = await query('SELECT consumed_seconds FROM usage_sessions WHERE id=$1', [session]);
  assert.equal(after.availableSeconds, 11300 - charged.consumed_seconds);
  assert.ok(charged.consumed_seconds <= 30);
  assert.equal((await call(ops, 'POST', `/accounts/${user.id}/session/terminate`, { reason: 'Second click on stale page', requestKey: key() })).json.session, null);

  // Suspension ends the open session and blocks the account until restored.
  const second = randomUUID();
  await createUsageService().run(user.id, 'start', { id: second, deviceId: device });
  const suspend = await call(ops, 'POST', `/accounts/${user.id}/status`, { status: 'suspended', reason: 'Chargeback fraud review', requestKey: key() });
  assert.equal(suspend.json.previousStatus, 'active');
  assert.equal(suspend.json.session.status, 'ended');
  const credits = () => request(ctx.port, 'GET', '/v1/credits', { headers: { Authorization: 'Bearer ' + testToken(customer) } });
  assert.equal((await credits()).status, 403);
  assert.equal((await wallet.balance(user.id)).reservedSeconds, 0);
  await call(ops, 'POST', `/accounts/${user.id}/status`, { status: 'active', reason: 'Review cleared the account', requestKey: key() });
  assert.equal((await credits()).status, 200);

  // Plan revisions never rewrite the order that was sold under revision 1.
  const revise = await call(ops, 'POST', '/plans', { code: plan.code, name: 'Admin pack v2', pricePaise: 120000,
    seconds: 10800, validityDays: 90, reason: 'Price test for January', requestKey: key() });
  assert.equal(revise.json.revision, 2);
  assert.equal(revise.json.enabled, false);
  assert.equal((await call(viewer, 'POST', '/plans', { code: plan.code, name: 'x', pricePaise: 100, seconds: 60,
    reason: 'Viewer should not edit plans', requestKey: key() })).status, 403);
  const enable = await call(ops, 'POST', `/plans/${revise.json.id}/availability`, { enabled: true, reason: 'Launch v2 in test', requestKey: key() });
  assert.deepEqual(enable.json.retired.map(r => r.revision), [1]);
  const offers = (await request(ctx.port, 'GET', '/v1/billing/plans')).json.plans.filter(p => p.code === plan.code);
  assert.deepEqual(offers.map(p => [p.revision, p.amountPaise]), [[2, 120000]]);
  const { rows: [sold] } = await query('SELECT plan_revision,amount_paise,grant_seconds,validity_days FROM payments WHERE id=$1', [payment.id]);
  assert.deepEqual(sold, { plan_revision: 1, amount_paise: '100000', grant_seconds: 10800, validity_days: 60 });

  // Every change is attributed, explained and append-only.
  const detail = (await call(viewer, 'GET', '/accounts/' + user.id)).json;
  assert.deepEqual(detail.audit.map(a => a.action).reverse(), ['credits.compensate', 'credits.correct',
    'session.terminate', 'session.terminate', 'account.suspend', 'account.restore']);
  assert.ok(detail.audit.every(a => a.actor_label === ops && a.reason.length >= 5));
  assert.equal(detail.audit.find(a => a.action === 'session.terminate' && a.outcome === 'no_open_session').reference, null);
  const planLog = (await call(viewer, 'GET', '/audit?action=plan.')).json.entries;
  assert.deepEqual(planLog.map(a => a.action), ['plan.enable', 'plan.revise']);
  const { rows: [roleLog] } = await query(`SELECT actor_label,reference,outcome FROM admin_audit_logs
    WHERE action='role.grant' AND target_user_id=(SELECT id FROM users WHERE email=$1) ORDER BY id LIMIT 1`, [viewer]);
  assert.match(roleLog.actor_label, /^cli:/);
  await assert.rejects(query('UPDATE admin_audit_logs SET reason=$1', ['tampered']), /append-only/);
  await assert.rejects(query('DELETE FROM admin_audit_logs'), /append-only/);

  // Complimentary support time is reported separately from paid revenue.
  assert.equal((await call(viewer, 'GET', '/reports/summary')).status, 403);
  const report = (await call(ops, 'GET', '/reports/summary')).json;
  assert.ok(report.grossPaise >= 100000);
  assert.ok(report.complimentarySeconds >= 600);
  assert.ok(report.purchasedSeconds >= 10800);
  assert.equal(report.netPaise, report.grossPaise - report.refundedPaise);

  await changeRole('revoke', viewer, 'support', 'Rota ended');
  assert.equal((await call(viewer, 'GET', '/me')).status, 403);
});
