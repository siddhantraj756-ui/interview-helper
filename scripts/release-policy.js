'use strict';

const { execFileSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');

function hardUpdate(message) {
  const subject = message.split(/\r?\n/, 1)[0];
  if (!/(?:^|\s)\[hard-update\](?:\s|$)/.test(subject)) return false;
  if (subject.includes('[soft-update]')) throw Error('Conflicting update markers');
  return true;
}

if (require.main === module) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  if (hardUpdate(git('log', '-1', '--format=%B'))) {
    git('merge-base', '--is-ancestor', 'HEAD', 'origin/main');
    if (process.env.MAC_UPLOAD !== 'success' || process.env.MAC_RELEASE !== 'success') {
      throw Error('Hard updates require a successful macOS build and attachment.');
    }
    appendFileSync(process.env.GITHUB_OUTPUT, 'hard=true\n');
  } else {
    console.log('Soft release. Leaving Railway unchanged.');
  }
}

module.exports = { hardUpdate };
