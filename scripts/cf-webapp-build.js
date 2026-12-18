#!/usr/bin/env node
/**
 * Safe build entry for Cloudflare Workers Builds.
 * If the dashboard Build command is still `npm run build`, route through
 * package.json → this script when WORKERS_CI=1 so electron-builder never runs.
 */
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const validate = path.join(__dirname, 'validate-webapp.js');

if (process.env.WORKERS_CI === '1') {
  const result = spawnSync(process.execPath, [validate], {
    cwd: root,
    stdio: 'inherit',
  });
  process.exit(result.status == null ? 1 : result.status);
}

const result = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['electron-builder'],
  { cwd: root, stdio: 'inherit', shell: true }
);
process.exit(result.status == null ? 1 : result.status);
