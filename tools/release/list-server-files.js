#!/usr/bin/env node
'use strict';

/**
 * Writes skymp/gamemode/server-files.json, the list the server checks its own
 * files against at every start (core/file-check.js):
 *
 *   node tools/release/list-server-files.js
 *
 * Run it after the last change, before handing files over.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..', '..');
const ROOT = path.join(REPO, 'skymp');
const { LIST, fingerprint } = require(path.join(ROOT, 'gamemode', 'core', 'file-check'));

/** On the server but not in git. */
const EXTRA = ['gamemode/fly-service.js', 'gamemode/stuck-service.js', 'server/scam_native.node'];

const tracked = execFileSync('git', ['ls-files', 'gamemode', 'ui'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
  .filter((f) => /\.(js|json|css|html)$/.test(f))
  .filter((f) => !/\.test\.js$|package(-lock)?\.json$|server-files\.json$|(^|\/)fixtures\/|^gamemode\/(phase0|scripts|types)\//.test(f));

const files = {};
for (const f of [...new Set([...tracked, ...EXTRA])].sort()) {
  const full = path.join(ROOT, f);
  if (fs.existsSync(full)) files[f] = fingerprint(full);
  else console.warn(`not here, left out: ${f}`);
}
const now = new Date();
const made = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
fs.writeFileSync(path.join(ROOT, LIST), `${JSON.stringify({ made, files }, null, 1)}\n`);
console.log(`${Object.keys(files).length} files listed in ${path.join('skymp', LIST)}`);
