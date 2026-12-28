'use strict';

// Started by `node scripts/test-postgres.js --admin-preview`. Seeds a disposable
// database, simulates Razorpay test refunds and serves /admin for browser checks.
const { randomUUID } = require('node:crypto');
Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_preview',
  RAZORPAY_KEY_SECRET: 'preview', RAZORPAY_WEBHOOK_SECRET: 'preview', CLERK_PUBLISHABLE_KEY: '' });
const gateway = require('../src/billing/razorpay');
const { createApp } = require('../src/app');
const { query, close } = require('../src/db');
const { upsertUser } = require('../src/users/service');
const { changeRole } = require('./admin-role');
const { createCreditService } = require('../src/credits/service');
const { createUsageService } = require('../src/usage/sessions');

const refunds = new Map();
gateway.getRazorpayClient = () => ({
  orders: {
    async fetch(id) {
      const { rows:[p] } = await query('SELECT id,user_id FROM payments WHERE razorpay_order_id=$1',[id]);
      return { id, receipt:p.id, amount:100000, currency:'INR', status:'paid', amount_paid:100000,
        notes:{user_id:p.user_id,payment_id:p.id,mode:'razorpay_test'} };
    },
    fetchPayments: async id => ({items:[{id:'pay_previewd',order_id:id,amount:100000,currency:'INR',status:'captured',captured:true}]}),
  },
  payments: {
    fetch: async id => ({ id, order_id: 'order_previewa', amount: 100000, amount_refunded: 0, status: 'captured' }),
    fetchMultipleRefund: async id => ({ items: [...refunds.values()].filter(r => r.payment_id === id) }),
    refund: async (id, body) => {
      const refund = { id: 'rfnd_preview' + (refunds.size + 1), payment_id: id, amount: body.amount,
        receipt: body.receipt, notes: body.notes, status: body.amount === 12500 ? 'pending' : 'processed' };
      refunds.set(refund.id, refund);
      return refund;
    },
  },
  refunds: { fetch: async id => ({ ...refunds.get(id), status:'processed' }) },
});

async function seed() {
  const people = {};
  for (const [name, roles] of [['ops', ['support', 'credits', 'finance', 'plans']], ['finance2', ['finance']],
    ['viewer', ['support']], ['customer', []]]) {
    const email = name + '@preview.opencluely.test';
    people[name] = await upsertUser({ loginSubject: 'test-subject:' + email, email });
    for (const role of roles) await changeRole('grant', email, role, 'Admin preview fixture');
  }
  await query(`UPDATE users SET email='<img src=x onerror=alert(1)>@preview.opencluely.test' WHERE id=$1`, [people.viewer.id]);
  const { rows: [plan] } = await query(`INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled)
    VALUES ('professional',1,'Professional',100000,10800,60,true) RETURNING *`);
  const wallet = createCreditService();
  for (const ref of ['a', 'b']) {
    const { rows: [payment] } = await query(`INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,
      plan_code,plan_name,plan_revision,grant_seconds,validity_days,idempotency_key,razorpay_order_id,razorpay_payment_id,paid_at)
      VALUES ($1,100000,'paid','razorpay_test',$2,'professional','Professional',1,10800,60,$3,$4,$5,now()) RETURNING id`,
    [people.customer.id, plan.id, randomUUID(), 'order_preview' + ref, 'pay_preview' + ref]);
    await wallet.apply(people.customer.id, { kind: 'grant', operationId: 'order:' + payment.id, sourceType: 'purchase',
      sourceId: payment.id, planId: plan.id, seconds: 10800 });
  }
  await createUsageService().run(people.customer.id, 'start', { id: randomUUID(), deviceId: randomUUID() });

  // Reconciliation fixtures: a lost grant, a second capture and an unowned hold.
  const stranded = await upsertUser({ loginSubject: 'test-subject:stranded@preview.opencluely.test',
    email: 'stranded@preview.opencluely.test' });
  await query(`INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,plan_code,plan_name,plan_revision,
    grant_seconds,validity_days,idempotency_key,razorpay_order_id,razorpay_payment_id,paid_at)
    VALUES ($1,100000,'paid','razorpay_test',$2,'professional','Professional',1,10800,60,$3,'order_previewc','pay_previewc',now())`,
  [stranded.id, plan.id, randomUUID()]);
  await query(`INSERT INTO payment_attempts(razorpay_payment_id,payment_id,status)
    SELECT 'pay_previewdup',id,'captured' FROM payments WHERE razorpay_order_id='order_previewa'`);
  await wallet.apply(people.customer.id, { kind: 'reserve', operationId: 'orphan:preview', seconds: 600 });
  return people;
}

module.exports = { seed };
if (require.main === module) (async () => {
  const people = await seed();
  const port = Number(process.env.ADMIN_PREVIEW_PORT || 8799);
  const server = createApp().listen(port, '127.0.0.1');
  console.log(`[admin-preview] http://127.0.0.1:${port}/admin  customer=${people.customer.id}`);
  const minutes = Number(process.env.ADMIN_PREVIEW_MINUTES || 20);
  setTimeout(() => server.close(() => close().then(() => process.exit(0))), minutes * 60000);
})().catch(err => { console.error(err); process.exit(1); });
