require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { query, close } = require('../src/db');

async function main() {
  const users = await query(
    `SELECT u.id, u.email, u.status, u.login_subject, u.created_at,
            s.plan_code, s.status AS subscription_status
     FROM users u
     LEFT JOIN LATERAL (
       SELECT plan_code, status
       FROM subscriptions
       WHERE user_id = u.id
       ORDER BY updated_at DESC
       LIMIT 1
     ) s ON TRUE
     ORDER BY u.created_at DESC
     LIMIT 20`
  );

  console.log(`[users] count=${users.rowCount}`);
  for (const row of users.rows) {
    console.log(
      `- ${row.email || '(no email)'} | ${row.status} | sub=${row.subscription_status || 'none'} | ${row.id}`
    );
  }
}

main()
  .catch((err) => {
    console.error('[users] failed', err.message);
    process.exitCode = 1;
  })
  .finally(() => close());
