'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { requireRole } = require('../admin/roles');
const admin = require('../admin/service');
const refunds = require('../billing/refunds');
const ops = require('../ops/reconcile');
const { isRazorpayConfigured } = require('../billing/razorpay');

const router = express.Router();

function endpoint(role, handler, { billing = false } = {}) {
  return [requireAuth, requireRole(role), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (billing && !isRazorpayConfigured()) return res.status(503).json({ error: 'BILLING_NOT_CONFIGURED' });
    try {
      res.json(await handler(req));
    } catch (err) {
      if (err.expose) return res.status(err.status || 400).json({ error: err.code });
      console.error('[admin] request failed');
      res.status(500).json({ error: 'ADMIN_ACTION_FAILED' });
    }
  }];
}

router.get('/me', endpoint(null, req => ({ id: req.admin.id, email: req.admin.label, roles: req.admin.roles })));
router.get('/accounts', endpoint(null, req => admin.search(req.query.q).then(accounts => ({ accounts }))));
router.get('/accounts/:id', endpoint(null, req => admin.account(req.params.id)));
router.get('/audit', endpoint(null, req => admin.auditLog(req.query)));

router.post('/accounts/:id/session/terminate', endpoint('credits', req => admin.terminate(req.admin, req.params.id, req.body)));
router.post('/accounts/:id/status', endpoint('credits', req => admin.setStatus(req.admin, req.params.id, req.body)));
router.post('/accounts/:id/compensate', endpoint('credits', req => admin.compensate(req.admin, req.params.id, req.body)));
router.post('/accounts/:id/correct', endpoint('credits', req => admin.correct(req.admin, req.params.id, req.body)));

router.get('/plans', endpoint(null, () => admin.plans().then(plans => ({ plans }))));
router.post('/plans', endpoint('plans', req => admin.revisePlan(req.admin, req.body)));
router.post('/plans/:id/availability', endpoint('plans', req => admin.setPlanAvailability(req.admin, req.params.id, req.body)));

router.get('/reports/summary', endpoint('finance', req => admin.report(req.query)));
router.post('/payments/:id/refunds', endpoint('finance', req => refunds.request(req.admin, req.params.id, req.body), { billing: true }));
router.post('/refunds/:id/approve', endpoint('finance', req => refunds.approve(req.admin, req.params.id, req.body), { billing: true }));
router.post('/refunds/:id/reject', endpoint('finance', req => refunds.reject(req.admin, req.params.id, req.body), { billing: true }));
router.post('/refunds/:id/sync', endpoint('finance', req => refunds.sync(req.params.id), { billing: true }));

router.get('/ops', endpoint(null, () => ops.overview()));
router.post('/ops/payments/:id/recover', endpoint('finance', req => ops.recoverPayment(req.admin, req.params.id, req.body), { billing: true }));
router.post('/ops/captures/:id/refund', endpoint('finance', req => ops.refundDuplicate(req.admin, req.params.id, req.body), { billing: true }));
router.post('/ops/accounts/:id/release', endpoint('credits', req => ops.releaseHolds(req.admin, req.params.id, req.body)));

module.exports = router;
