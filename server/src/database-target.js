// Routing identifiers are not credentials. Review new IDs after recreating a branch.
const { execFileSync } = require('node:child_process');

function verifyTarget(branch, connectionString, env = process.env,
  gitBranch = () => execFileSync('git', ['branch', '--show-current'],
    { cwd: __dirname, encoding: 'utf8' }).trim()) {
  if (env.NODE_ENV === 'production' || env.RAILWAY_GIT_BRANCH || env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_NAME) {
    if (env.RAILWAY_ENVIRONMENT_ID === '83ec2390-3118-480b-887a-04afc0e7b1d9' &&
        env.RAILWAY_ENVIRONMENT_NAME === 'production' &&
        env.RAILWAY_GIT_BRANCH === 'main' && branch === 'br-flat-morning-aw2u69z8') return 'production';
    throw Error('Database connection refused. Railway environment, Git branch and Neon branch must match.');
  }
  if (!branch && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(connectionString).hostname)) {
    return 'local PostgreSQL';
  }
  if (branch === 'br-rapid-band-awy6rxkp' && gitBranch() === 'dev') return 'Neon Dev';
  throw Error('Database connection refused. Local Neon development requires Git dev and the Neon Dev branch.');
}

// Validate the database's own identity before the pool lends a new connection.
async function verifyConnection(client, connectionString, env, gitBranch) {
  const { rows: [target] } = await client.query("SELECT current_setting('neon.branch_id', true) AS branch");
  return verifyTarget(target.branch, connectionString, env, gitBranch);
}

module.exports = { verifyTarget, verifyConnection };
