#!/usr/bin/env node
/**
 * Contact sheet of vanilla armor parts (see kb_catalog.py).
 *   node catalog.js <out_prefix> <cols> <list.json>
 * list.json: { "<label>": "<mesh path under meshes\\>", ... }
 * Meshes are extracted to <out_prefix>-meshes; the legend is written to <out_prefix>.json.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { extract } = require('./extract');

const BLENDER = process.env.BLENDER || 'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe';

function run(outPrefix, cols, list) {
  const dir = `${outPrefix}-meshes`;
  const args = [];
  for (const [label, rel] of Object.entries(list)) {
    const [file] = extract(dir, [`meshes\\${rel}`]);
    args.push(`${label}=${file}`);
  }
  const out = execFileSync(BLENDER, ['-b', '--factory-startup', '-P', path.join(__dirname, 'kb_catalog.py'), '--', outPrefix, String(cols), ...args],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const line = out.split('\n').find((l) => l.startsWith('LEGEND'));
  if (!line) throw new Error(out.slice(-3000));
  const legend = JSON.parse(line.slice(6));
  fs.writeFileSync(`${outPrefix}.json`, JSON.stringify(legend, null, 1));
  return legend;
}

module.exports = { run };

if (require.main === module) {
  const [outPrefix, cols, listFile] = process.argv.slice(2);
  const legend = run(outPrefix, Number(cols), JSON.parse(fs.readFileSync(listFile, 'utf8')));
  for (const [k, v] of Object.entries(legend)) console.log(`${k}: ${v.join('; ')}`);
}
