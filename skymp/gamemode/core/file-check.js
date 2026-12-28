'use strict';

/**
 * core/file-check.js — is every server file the current one?
 *
 * server-files.json lists the server's files with a fingerprint of each. It is
 * written by `node tools/release/list-server-files.js` whenever files are
 * handed over, and uploaded with them. At every start the server compares and
 * names what is different or missing: a file edited on an old copy, or one
 * left out of an upload, silently undoes fixes made since. Nothing is changed
 * or stopped, it only tells.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LIST = path.join('gamemode', 'server-files.json');

/** Line endings don't count: some upload programs change them. */
function fingerprint(file) {
  const raw = fs.readFileSync(file);
  const data = /\.node$/i.test(file) ? raw : raw.toString('latin1').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(data, 'latin1').digest('hex').slice(0, 16);
}

/** @returns {{made:string, total:number, problems:{file:string, problem:'missing'|'different', date?:string}[]}} */
function check(root) {
  const list = JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8'));
  const problems = [];
  for (const [file, want] of Object.entries(list.files)) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) problems.push({ file, problem: 'missing' });
    else if (fingerprint(full) !== want) problems.push({ file, problem: 'different', date: fs.statSync(full).mtime.toISOString().slice(0, 10) });
  }
  return { made: list.made, total: Object.keys(list.files).length, problems };
}

function report(root, logger = console) {
  if (!fs.existsSync(path.join(root, LIST))) {
    logger.error('[file-check] gamemode/server-files.json is missing, so old files cannot be spotted.');
    return null;
  }
  const r = check(root);
  if (!r.problems.length) {
    logger.log(`[file-check] OK: all ${r.total} server files are the current ones (list of ${r.made}).`);
    return r;
  }
  logger.error(`[file-check] WARNING: ${r.problems.length} of ${r.total} server files are not the current ones (list of ${r.made}):`);
  for (const p of r.problems) {
    logger.error(`[file-check]   ${p.file} ${p.problem === 'missing' ? 'is MISSING' : `is DIFFERENT (this copy is from ${p.date})`}`);
  }
  return r;
}

module.exports = { LIST, fingerprint, check, report };
