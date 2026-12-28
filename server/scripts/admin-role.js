'use strict';

// Usage: node scripts/admin-role.js grant|revoke|list <email> [role] "<reason>"
if (require.main === module && process.env.NODE_ENV !== 'test') {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
}
const os = require('node:os');
const { getPool, close } = require('../src/db');
const { ROLES } = require('../src/admin/roles');
const { reasonOf, record } = require('../src/admin/audit');

async function changeRole(action, email, role, reason, operator = 'cli:' + os.userInfo().username) {
  if (!['grant', 'revoke'].includes(action) || !ROLES.includes(role)) {
    throw Error('Use grant or revoke with one of: ' + ROLES.join(', '));
  }
  const why = reasonOf(reason);
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const { rows: [user] } = await db.query(`SELECT id,status FROM users
      WHERE lower(email)=lower($1) AND deleted_at IS NULL`, [email]);
    if (!user) throw Error('No account with that email. The person must sign in once first.');
    if (action === 'grant' && user.status !== 'active') throw Error('Only active accounts can hold admin roles.');
    const changed = action === 'grant'
      ? await db.query('INSERT INTO admin_roles(user_id,role) VALUES ($1,$2) ON CONFLICT DO NOTHING', [user.id, role])
      : await db.query('DELETE FROM admin_roles WHERE user_id=$1 AND role=$2', [user.id, role]);
    await record(db, { label: operator }, { action: 'role.' + action, reason: why, target: user.id,
      reference: role, outcome: changed.rowCount ? 'changed' : 'unchanged' });
    await db.query('COMMIT');
    return changed.rowCount ? 'changed' : 'unchanged';
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

async function listRoles(email) {
  const { rows } = await getPool().query(`SELECT u.email,r.role,r.granted_at FROM admin_roles r
    JOIN users u ON u.id=r.user_id WHERE $1::text IS NULL OR lower(u.email)=lower($1)
    ORDER BY u.email,r.role`, [email || null]);
  return rows;
}

module.exports = { changeRole, listRoles };

if (require.main === module) {
  const [action, email, role, reason] = process.argv.slice(2);
  (action === 'list' ? listRoles(email).then(rows => console.table(rows))
    : changeRole(action, email, role, reason).then(result => console.log('[admin-role]', action, role, result)))
    .catch(err => { console.error('[admin-role] failed:', err.message); process.exitCode = 1; })
    .finally(close);
}
