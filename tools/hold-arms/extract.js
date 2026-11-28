#!/usr/bin/env node
/**
 * Copies vanilla meshes or textures out of the game (loose files or BSAs)
 * into a folder, keeping their Data-relative paths.
 *   node extract.js <outdir> <path> [<path>...]   e.g. "meshes\armor\steel\cuirass_1.nif"
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { readAsset } = require('./assets');

function extract(outdir, rels) {
  const done = [];
  for (const rel of rels) {
    const buf = readAsset(rel);
    if (!buf) throw new Error(`not found in the game: ${rel}`);
    const out = path.join(outdir, rel.replace(/\\/g, '/').toLowerCase());
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
    done.push(out);
  }
  return done;
}

module.exports = { extract };

if (require.main === module) {
  const [outdir, ...rels] = process.argv.slice(2);
  for (const f of extract(outdir, rels)) console.log(f);
}
