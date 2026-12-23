'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { compareSemver } = require('../server/src/config/app-version');
const { apiUrl } = require('../config/opencluely-api-url.json');
const { version } = require('../package.json');

const target = {
  projectId: '5c80268c-4966-4d90-aa56-cfa12888bae8',
  environmentId: '83ec2390-3118-480b-887a-04afc0e7b1d9',
  serviceId: '512aebe5-2cc8-4762-8dfe-35998a57a2d6',
};
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

async function json(url, options) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'error', ...options });
  if (!response.ok) throw Error('HTTP ' + response.status + ' from ' + new URL(url).host);
  return response.json();
}

async function latest(tag) {
  assert.match(version, stable);
  assert.equal(tag, 'v' + version, 'Tag must match package.json');
  const release = await json('https://api.github.com/repos/siddhantraj756-ui/interview-helper/releases/latest');
  assert.equal(release.tag_name, tag, 'Expected the latest public release');
  assert.ok(!release.draft && !release.prerelease && release.published_at);
  const fingerprint = createHash('sha256').update(JSON.stringify([
    release.id, release.assets.map(a => [a.id, a.name, a.state, a.size, a.digest]).sort(),
  ])).digest('hex');
  return { assets: release.assets, fingerprint };
}

async function railway(token, query, variables) {
  const result = await json('https://backboard.railway.com/graphql/v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Project-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  // Never print the GraphQL response. It can contain unrelated secrets.
  if (result.errors?.length || !result.data) throw Error('Railway API rejected the request');
  return result.data;
}

async function policy(current) {
  const status = await json(apiUrl + '/v1/app/version?current=' + current);
  assert.ok(status.ok && status.currentVersion === current);
  assert.match(status.minimumVersion, stable);
  return status;
}

async function promote(env, wait = sleep) {
  const { RAILWAY_TOKEN: token, GITHUB_REF_NAME: tag, VERIFIED_RELEASE } = env;
  assert.ok(token, 'Missing RAILWAY_TOKEN in railway-hard-update');
  const health = await json(apiUrl + '/health');
  assert.ok(health.ok && !health.degraded, 'Production API is unhealthy');
  const current = await policy(version);
  const data = await railway(token, 'query($projectId:String!, $environmentId:String!, $serviceId:String!) {' +
    ' variables(projectId:$projectId, environmentId:$environmentId, serviceId:$serviceId) }', target);
  const previous = data.variables.MIN_CLIENT_VERSION || '0.0.0';
  assert.match(previous, stable);
  assert.ok(compareSemver(version, previous) >= 0, 'Refusing to lower the Railway minimum');
  assert.equal((await latest(tag)).fingerprint, VERIFIED_RELEASE, 'Release changed after verification');
  if (previous !== version) {
    assert.equal(current.minimumVersion, previous, 'Railway and live minimum disagree');
    console.log('Raising MIN_CLIENT_VERSION from %s to %s', previous, version);
    const result = await railway(token, 'mutation($input:VariableUpsertInput!) { variableUpsert(input:$input) }',
      { input: { ...target, name: 'MIN_CLIENT_VERSION', value: version, skipDeploys: false } });
    assert.equal(result.variableUpsert, true, 'Railway did not confirm the change');
  }

  for (let attempt = 0; attempt < 48; attempt++) {
    try {
      const supported = await policy(version);
      const older = await policy(previous === version ? '0.0.0' : previous);
      if (supported.minimumVersion === version && supported.updateRequired === 'none' &&
          older.minimumVersion === version && older.updateRequired === 'hard') {
        console.log('Confirmed live mandatory update to ' + version);
        return;
      }
    } catch {
      // The API can briefly go offline while Railway deploys.
    }
    await wait(10000);
  }
  throw Error('Change may already be applied. Inspect Railway deployment and live minimum before retrying.');
}

module.exports = { latest, promote };
if (require.main === module) promote(process.env).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
