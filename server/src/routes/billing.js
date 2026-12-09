const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { getActiveSubscription, toPublicUser, hasFreeAccess } = require('../users/service');
const { createCheckout } = require('../billing/service');
const { getPlanConfig } = require('../config/access');
const { isRazorpayConfigured } = require('../billing/razorpay');
const { query } = require('../db');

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

router.post('/checkout', requireAuth, async (req, res) => {
  try {
    if (hasFreeAccess(req.auth.user.email)) {
      return res.json({
        complimentary: true,
        message: 'This account has free tester access. No payment required.',
        entitlements: { managedAi: true, byok: true, complimentary: true },
      });
    }

    const checkout = await createCheckout({
      userId: req.auth.user.id,
      idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey || null,
    });

    const publicApiUrl = (process.env.PUBLIC_API_URL || `http://127.0.0.1:${process.env.PORT || 8787}`)
      .replace(/\/$/, '')
      .replace('://localhost', '://127.0.0.1');

    res.json({
      complimentary: false,
      paymentId: checkout.paymentId,
      orderId: checkout.orderId,
      amountPaise: checkout.amountPaise,
      currency: checkout.currency,
      keyId: checkout.keyId,
      plan: checkout.plan,
      checkoutUrl: `${publicApiUrl}/billing/pay/${checkout.paymentId}`,
    });
  } catch (err) {
    res.status(err.status || 500).json({
      error: err.code || 'CHECKOUT_FAILED',
      message: err.expose ? err.message : err.message || 'Checkout failed',
    });
  }
});

router.get('/pay/:paymentId', async (req, res) => {
  try {
    const result = await query(
      `SELECT p.id, p.amount_paise, p.currency, p.status, p.razorpay_order_id, u.email
       FROM payments p
       JOIN users u ON u.id = p.user_id
       WHERE p.id = $1
       LIMIT 1`,
      [req.params.paymentId]
    );
    const payment = result.rows[0];
    if (!payment) {
      return res.status(404).send('Payment not found');
    }
    if (!payment.razorpay_order_id || !process.env.RAZORPAY_KEY_ID) {
      return res.status(503).send('Billing is not configured');
    }

    const plan = getPlanConfig();
    const amountLabel = `₹${(Number(payment.amount_paise) / 100).toFixed(0)}`;

    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenCluely Checkout</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; font-family:Segoe UI,system-ui,sans-serif; background:#0b0f14; color:#e8eef7; }
    .card { width:min(420px, calc(100vw - 2rem)); padding:1.5rem; border-radius:16px; background:#121821; border:1px solid rgba(255,255,255,.08); }
    button { width:100%; border:0; border-radius:10px; padding:.85rem 1rem; font:inherit; cursor:pointer; background:#3b82f6; color:#fff; }
    .muted { color:#9db0c7; }
    .ok { color:#8dffa8; }
    .err { color:#ff8d8d; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${plan.name}</h1>
    <p class="muted">${amountLabel} for ${plan.intervalDays} days of managed AI access.</p>
    <p id="status" class="muted">${payment.status === 'paid' ? 'Already paid. You can return to OpenCluely.' : 'Click below to pay securely with Razorpay.'}</p>
    <button id="payBtn" ${payment.status === 'paid' ? 'disabled' : ''}>Pay ${amountLabel}</button>
  </main>
  <script>
    const OPTIONS = {
      key: ${JSON.stringify(process.env.RAZORPAY_KEY_ID)},
      amount: ${Number(payment.amount_paise)},
      currency: ${JSON.stringify(payment.currency)},
      name: 'OpenCluely',
      description: ${JSON.stringify(plan.name)},
      order_id: ${JSON.stringify(payment.razorpay_order_id)},
      prefill: { email: ${JSON.stringify(payment.email || '')} },
      handler: function () {
        document.getElementById('status').className = 'ok';
        document.getElementById('status').textContent = 'Payment submitted. Return to OpenCluely and click Refresh. Access activates after webhook confirmation.';
        document.getElementById('payBtn').disabled = true;
      },
      theme: { color: '#3b82f6' }
    };
    document.getElementById('payBtn').addEventListener('click', function () {
      const rzp = new Razorpay(OPTIONS);
      rzp.on('payment.failed', function (response) {
        document.getElementById('status').className = 'err';
        document.getElementById('status').textContent = response.error?.description || 'Payment failed';
      });
      rzp.open();
    });
  </script>
</body>
</html>`);
  } catch (err) {
    res.status(500).send(err.message || 'Checkout page failed');
  }
});

module.exports = router;
