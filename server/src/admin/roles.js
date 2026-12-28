'use strict';

const { query } = require('../db');

const ROLES = ['support', 'credits', 'finance', 'plans'];

async function rolesFor(userId) {
  const { rows } = await query('SELECT role FROM admin_roles WHERE user_id=$1 ORDER BY role', [userId]);
  return rows.map(r => r.role);
}

// Any role may read support data. Each change names the one role it needs.
function requireRole(role) {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try {
      const roles = await rolesFor(req.auth.user.id);
      if (!roles.length || (role && !roles.includes(role))) {
        return res.status(403).json({ error: 'ADMIN_FORBIDDEN' });
      }
      req.admin = { id: req.auth.user.id, label: req.auth.user.email || req.auth.user.id, roles };
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = { ROLES, rolesFor, requireRole };
