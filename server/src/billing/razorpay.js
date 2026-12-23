const crypto = require('crypto');
const Razorpay = require('razorpay');

function isRazorpayConfigured(env = process.env) {
  return env.PAYMENT_PROVIDER === 'razorpay_test' &&
    env.NODE_ENV !== 'production' && env.RAILWAY_ENVIRONMENT_NAME !== 'production' &&
    env.RAILWAY_ENVIRONMENT_ID !== '83ec2390-3118-480b-887a-04afc0e7b1d9' &&
    /^rzp_test_[a-z0-9]+$/i.test(env.RAZORPAY_KEY_ID || '') &&
    !!env.RAZORPAY_KEY_SECRET?.trim() && !!env.RAZORPAY_WEBHOOK_SECRET?.trim();
}

function getRazorpayClient() {
  if (!isRazorpayConfigured()) {
    throw Object.assign(new Error('Razorpay is not configured'), {
      status: 503,
      code: 'BILLING_NOT_CONFIGURED',
      expose: true,
    });
  }

  return new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
  });
}

function signCheckoutLink(id, expires) {
  return crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update('checkout:' + id + ':' + expires).digest('hex');
}

function matches(expected, actual) {
  return typeof actual === 'string' && /^[0-9a-f]{64}$/.test(actual) &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

function verifyCallback(orderId, paymentId, signature) {
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(orderId + '|' + paymentId).digest('hex');
  return matches(expected, signature);
}

function verifyWebhookSignature(rawBody, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    throw Object.assign(new Error('RAZORPAY_WEBHOOK_SECRET is not set'), {
      status: 503,
      code: 'BILLING_NOT_CONFIGURED',
      expose: true,
    });
  }
  if (!signature) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');

  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  matches, signCheckoutLink, verifyCallback,
  isRazorpayConfigured,
  getRazorpayClient,
  verifyWebhookSignature,
};
