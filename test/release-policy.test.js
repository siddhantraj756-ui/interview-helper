'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const yaml = require('js-yaml');
const fs = require('node:fs');
const { hardUpdate } = require('../scripts/release-policy');
const { latest, promote } = require('../scripts/require-update');
const { verify } = require('../scripts/verify-hard-release');
const { version } = require('../package.json');
const tag = 'v' + version;

test('only an explicit marker in the tagged commit subject selects hard update', () => {
  for (const message of ['Release', '[soft-update] Release', 'Release\n\n[hard-update]', 'Revert "[hard-update] release"']) {
    assert.equal(hardUpdate(message), false);
  }
  assert.equal(hardUpdate('[hard-update] Release'), true);
  assert.equal(hardUpdate('Release [hard-update]'), true);
  assert.throws(() => hardUpdate('[hard-update] [soft-update]'), /Conflicting/);
});

test('only successful hard verification can reach the protected Railway job', () => {
  const workflow = fs.readFileSync(__dirname + '/../.github/workflows/release.yml', 'utf8');
  const { jobs } = yaml.load(workflow);
  const check = jobs['verify-hard-update'];
  assert.match(check.if, /github.event_name == 'push'/);
  assert.deepEqual(check.needs, ['build', 'build-macos', 'release', 'release-macos']);
  const job = jobs['require-update'];
  assert.equal(job.needs, 'verify-hard-update');
  assert.equal(job.if, "needs.verify-hard-update.outputs.hard == 'true'");
  assert.equal(job.environment, 'railway-hard-update');
  const gate = job.steps.find(step => step.id === 'railway');
  assert.match(gate.run, /GITHUB_STEP_SUMMARY/);
  assert.match(gate.run, /MIN_CLIENT_VERSION=/);
  assert.equal(job.steps.find(step => step.run === 'node scripts/require-update.js').if,
    "steps.railway.outputs.configured == 'true'");
  assert.deepEqual(job.steps.filter(step => step.env?.RAILWAY_TOKEN).map(step => step.name),
    ['Check Railway configuration', 'Update Railway and verify production']);
});

function mockDeployment(t, minimum = '1.0.30') {
  const state = { minimum, tag, writes: [] };
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/releases/latest')) return Response.json({
      tag_name: state.tag, published_at: 'today', assets: state.assets || [],
    });
    if (url.endsWith('/health')) return Response.json({ ok: true });
    if (url.includes('/v1/app/version')) {
      const currentVersion = new URL(url).searchParams.get('current');
      return Response.json({ ok: true, currentVersion, minimumVersion: state.minimum,
        updateRequired: state.minimum === version && currentVersion !== version ? 'hard' : 'none' });
    }
    assert.equal(url, 'https://backboard.railway.com/graphql/v2');
    assert.equal(options.headers['Project-Access-Token'], 'test');
    const { variables } = JSON.parse(options.body);
    if (!variables.input) return Response.json({ data: { variables: { MIN_CLIENT_VERSION: state.minimum } } });
    state.writes.push(variables.input);
    if (state.reject) return Response.json({ errors: [{ message: 'sensitive' }] });
    if (!state.stuck) state.minimum = variables.input.value;
    return Response.json({ data: { variableUpsert: true } });
  });
  return state;
}

async function settings() {
  return { RAILWAY_TOKEN: 'test', GITHUB_REF_NAME: tag, VERIFIED_RELEASE: (await latest(tag)).fingerprint };
}

test('raises only the minimum, requests redeploy, and safely retries', async t => {
  const state = mockDeployment(t);
  const env = await settings();
  await promote(env);
  await promote(env);
  assert.equal(state.writes.length, 1);
  const [input] = state.writes;
  assert.equal(input.name, 'MIN_CLIENT_VERSION');
  assert.equal(input.value, version);
  assert.equal(input.skipDeploys, false);
});

test('blocks missing files, stale releases, changed assets, missing token and downgrades', async t => {
  const state = mockDeployment(t);
  const env = await settings();
  await assert.rejects(verify(tag), /Missing SHA256SUMS/);
  await assert.rejects(promote({}), /Missing RAILWAY_TOKEN/);
  state.tag = 'v99.0.0';
  await assert.rejects(promote(env), /latest public release/);
  state.tag = tag;
  state.assets = [{ id: 99 }];
  await assert.rejects(promote(env), /changed after verification/);
  state.minimum = '99.0.0';
  await assert.rejects(promote(env), /lower/);
  assert.deepEqual(state.writes, []);
});

test('reports Railway rejection or unconfirmed rollout', async t => {
  const state = mockDeployment(t);
  const env = await settings();
  state.reject = true;
  await assert.rejects(promote(env), /Railway API rejected/);
  state.reject = false;
  state.stuck = true;
  await assert.rejects(promote(env, async () => {}), /may already be applied/);
});

test('desktop release jobs scan every expected architecture before uploading', () => {
  for (const file of ['release.yml', 'macos-release.yml']) {
    const { jobs } = yaml.load(fs.readFileSync(__dirname + '/../.github/workflows/' + file, 'utf8'));
    const builds = file === 'release.yml' ? ['build','build-macos'] : ['build-and-attach'];
    for (const job of builds) {
      const steps = jobs[job].steps;
      const scan = steps.findIndex(step => step.run?.includes('node scripts/check-public-artifacts.js'));
      const publish = steps.findIndex(step => step.uses?.includes('upload-artifact') ||
        step.uses?.includes('action-gh-release'));
      assert.ok(scan > 0 && publish > scan, job);
      const command = steps[scan].run;
      const targets = job === 'build' ? ['win-unpacked','win-ia32-unpacked','linux-unpacked'] : ['mac','mac-arm64'];
      for (const target of targets) assert.ok(command.includes('dist/' + target + '/'), target);
      assert.equal(steps[scan]['continue-on-error'], undefined);
    }
  }
});
