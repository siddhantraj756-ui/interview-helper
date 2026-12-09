const crypto = require('crypto');
const Razorpay = require('razorpay');

function isRazorpayConfigured() {
  return !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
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
  isRazorpayConfigured,
  getRazorpayClient,
  verifyWebhookSignature,
};
