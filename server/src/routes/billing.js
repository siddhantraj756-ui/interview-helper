const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { getActiveSubscription, toPublicUser, hasFreeAccess } = require('../users/service');
const billing = require('../billing/service');
const { getPlanConfig } = require('../config/access');
const { isRazorpayConfigured } = require('../billing/razorpay');
const gateway = require('../billing/razorpay');

const router = express.Router();

router.get('/plan', (_req, res) => {
  const plan = getPlanConfig();
  res.json({
    ...plan,
    priceLabel: `₹${(plan.pricePaise / 100).toFixed(0)} / ${plan.intervalDays} days`,
    razorpayConfigured: isRazorpayConfigured(),
  });
});

router.get('/subscription', requireAuth, async (req, res, next) => {
  try {
    const subscription = await getActiveSubscription(req.auth.user.id);
    const me = toPublicUser(req.auth.user, subscription, req.auth.profile);
    res.json({
      subscription: me.subscription,
      entitlements: me.entitlements,
    });
  } catch (err) {
    next(err);
  }
});


function endpoint(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isRazorpayConfigured()) return res.status(503).json({ error: 'BILLING_NOT_CONFIGURED' });
    try {
      await handler(req, res);
    } catch (err) {
      if (err.expose) return res.status(err.status).json({ error: err.code });
      res.status(502).json({ error: 'CHECKOUT_UNAVAILABLE' });
    }
  };
}

function summary(row) {
  return { paymentId: row.id, status: row.status, planId: row.plan_id,
    amountPaise: Number(row.amount_paise), currency: row.currency, seconds: row.grant_seconds };
}

const records = require('../billing/history');
router.get('/history', requireAuth, endpoint(records.history));
router.get('/payments/:id/receipt', requireAuth, endpoint(records.receipt));
router.get('/plans', endpoint(async (_req, res) => res.json({ plans: await billing.plans() })));

router.get('/overview', requireAuth, endpoint(async (req, res) => {
  const { query } = require('../db');
  const user = [req.auth.user.id];
  const [grants, spent, payments] = await Promise.all([
    query(`SELECT source_type,original_seconds,available_seconds,reserved_seconds,expires_at
      FROM credit_grants WHERE user_id=$1 ORDER BY expires_at NULLS LAST`, user),
    query(`SELECT COALESCE(SUM(-reserved_delta),0)::int AS seconds FROM credit_ledger
      WHERE user_id=$1 AND kind='consume'`, user),
    query(`SELECT id, plan_name, amount_paise, grant_seconds, status, created_at,
      (SELECT status FROM payment_attempts WHERE payment_id=p.id ORDER BY updated_at DESC LIMIT 1) AS attempt
      FROM payments p WHERE user_id=$1 AND provider_mode='razorpay_test'
      ORDER BY created_at DESC LIMIT 20`, user)
  ]);
  const expiring = grants.rows.filter(g => g.expires_at > new Date() && g.available_seconds + g.reserved_seconds > 0);
  res.json({
    purchased: grants.rows.reduce((n,g) => n + (g.source_type === 'purchase' ? g.original_seconds : 0),0),
    consumed: spent.rows[0].seconds,
    expiring: expiring.map(g => ({seconds:g.available_seconds+g.reserved_seconds, date:g.expires_at})),
    payments: payments.rows
  });
}));

router.post('/checkout', requireAuth, endpoint(async (req, res) => {
  if (hasFreeAccess(req.auth.user.email)) billing.fail('COMPLIMENTARY_ACCESS', 403);
  const row = await billing.createCheckout({
    userId: req.auth.user.id, planId: req.body?.planId,
    idempotencyKey: req.get('idempotency-key') || req.body?.idempotencyKey,
  });
  if (row.status !== 'pending') return res.json(summary(row));
  const url = new URL('/billing/pay/' + row.id,
    process.env.PUBLIC_API_URL || 'http://127.0.0.1:' + (process.env.PORT || 8787));
  const expires = Date.now() + 900000;
  url.searchParams.set('expires', expires);
  url.searchParams.set('sig', gateway.signCheckoutLink(row.id, expires));
  res.json({ ...summary(row), checkoutUrl: url.href });
}));

router.get('/payments/:id', requireAuth, endpoint(async (req, res) => {
  res.json(summary(await billing.getPayment(req.params.id, req.auth.user.id)));
}));

router.post('/payments/:id/refresh', requireAuth, endpoint(async (req, res) => {
  const row = await billing.getPayment(req.params.id, req.auth.user.id);
  res.json(summary(row.status === 'pending' && row.razorpay_order_id
    ? await billing.reconcile(row.razorpay_order_id) : row));
}));

router.post('/confirm/:id', endpoint(async (req, res) => {
  const row = await billing.getPayment(req.params.id);
  const { razorpay_order_id: order, razorpay_payment_id: payment, razorpay_signature: sig } = req.body || {};
  if (!order || order !== row.razorpay_order_id || typeof payment !== 'string' ||
      !gateway.verifyCallback(row.razorpay_order_id, payment, sig)) billing.fail('INVALID_SIGNATURE', 400);
  const confirmed = await billing.reconcile(order, payment);
  res.json({ status: confirmed.status });
}));

router.get('/pay/:id', endpoint(async (req, res) => {
  const expires = Number(req.query.expires);
  if (!Number.isSafeInteger(expires) || expires <= Date.now() ||
      !gateway.matches(gateway.signCheckoutLink(req.params.id, expires), req.query.sig)) {
    billing.fail('INVALID_CHECKOUT_LINK', 403);
  }
  const row = await billing.getPayment(req.params.id);
  if (row.status !== 'pending' || !row.razorpay_order_id) billing.fail('CHECKOUT_CLOSED');
  const options = JSON.stringify({
    key: process.env.RAZORPAY_KEY_ID, name: 'OpenCluely', description: row.plan_name,
    order_id: row.razorpay_order_id, amount: Number(row.amount_paise), currency: row.currency,
  }).replace(/</g, '\\u003c');
  res.set('Referrer-Policy', 'no-referrer').set('X-Frame-Options', 'DENY').type('html').send(`<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenCluely · Test checkout</title>
<style>
*{box-sizing:border-box}body{background:#0b101a;color:#edf3ff;font:16px/1.5 system-ui;margin:0;padding:clamp(12px,5vw,54px) 14px}
main{margin:auto;max-width:470px;background:#151f30;border:1px solid #30405b;border-radius:22px;padding:clamp(18px,5vw,32px)}
header,section{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
header{font-weight:700}small{font-size:12px;border-radius:14px;background:#3a3022;color:#ffda97;padding:4px 10px}
h1{font-size:30px;line-height:1.2;margin:26px 0 6px;letter-spacing:-.7px}
p{color:#c0cee2;font-size:14px;margin:8px 0 18px}
section{border-block:1px solid #344155;margin:22px 0;padding:16px 0}b{font-size:24px}
button{width:100%;border:0;border-radius:12px;background:#aecfff;color:#12223c;font:inherit;font-weight:700;cursor:pointer;padding:14px}
button:hover{background:#cee2ff}button:disabled{opacity:.65;cursor:progress}button:focus-visible{outline:3px solid white;outline-offset:4px}
#result{margin:14px 0 0}#result[data-paid]{color:#9de7cb}
</style>
<main><header>OpenCluely <small>Razorpay · Test mode</small></header>
<h1>${row.grant_seconds / 60} Managed minutes</h1>
<p>${row.validity_days ? 'Valid for ' + row.validity_days + ' days from payment' : 'No expiry'} · No auto-renewal</p>
<section><span>One-time test total</span><b>₹${(row.amount_paise / 100).toLocaleString('en-IN',{minimumFractionDigits:2})}</b></section>
<p>Use test details only. No real money will be charged. Your time starts when you start a session in the app.</p>
<button id="pay" type="button">Continue to test payment</button>
<p role="status" id="result">After checkout, return to Settings → Account → Billing &amp; Credits and select Refresh.</p></main>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
const button = document.querySelector('#pay');
const result = document.querySelector('#result');
button.onclick = () => {
  if (!window.Razorpay) { result.textContent = 'Reload to try again.'; return; }
  button.disabled = true;
  try { new Razorpay({ ...${options}, modal: { ondismiss() { button.disabled = false; result.textContent = 'Checkout cancelled. No payment confirmed. Choose Continue to retry or return to the app.'; } },
    async handler(data) {
      button.hidden = true;
      result.textContent = 'Waiting for confirmation. You can return to the app and refresh your balance.';
      try {
        const response = await fetch('/v1/billing/confirm/${row.id}', {
          method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
        });
        if (response.ok && (await response.json()).status === 'paid') {
          result.textContent = 'Test payment confirmed. ${row.grant_seconds / 60} minutes added. Return to the app and select Refresh to view your balance and receipt.';
          result.setAttribute('data-paid','');
          return;
        }
      } catch {}
      result.textContent = 'Payment confirmation is pending. Return to the app and select Refresh. Check Payments before trying again.';
    }
  }).open(); } catch {
    button.disabled = false;
    result.textContent = 'Checkout could not open. Check your connection and try again.';
  }
};
</script>`);
}));

module.exports = router;
