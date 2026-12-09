require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { ping, close } = require('../src/db');

ping()
  .then((row) => {
    console.log('[db:ping] ok');
    console.log(`  database: ${row.database}`);
    console.log(`  time:     ${row.now.toISOString?.() || row.now}`);
  })
  .catch((err) => {
    console.error('[db:ping] failed', err.message);
    process.exitCode = 1;
  })
  .finally(() => close());
