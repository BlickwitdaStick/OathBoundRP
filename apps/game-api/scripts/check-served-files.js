#!/usr/bin/env node
/**
 * Lists the client-mods files this server has to serve itself (everything the
 * manifest has that no Nexus archive provides) and are missing here or the
 * wrong size. Run it on the server after uploading a new manifest:
 *
 *   node apps/game-api/scripts/check-served-files.js
 *   node apps/game-api/scripts/check-served-files.js --out missing.txt
 *
 * Exit code 1 when something is missing.
 */

const fs = require('fs');
const path = require('path');

const GAME_API_DIR = path.join(__dirname, '..');
const REPO_DIR = path.join(GAME_API_DIR, '..', '..');

/** @returns {{path:string, size:number, problem:'missing'|'size'}[]} */
function missingServedFiles(manifest, clientModsDir) {
  const fromNexus = new Set();
  for (const source of Object.values(manifest.nexus || {})) {
    for (const p of source.provides || []) fromNexus.add(p.path);
  }
  const out = [];
  for (const file of manifest.files || []) {
    if (fromNexus.has(file.path)) continue;
    let stat = null;
    try { stat = fs.statSync(path.join(clientModsDir, file.path)); } catch { stat = null; }
    if (!stat) out.push({ path: file.path, size: file.size, problem: 'missing' });
    else if (stat.size !== file.size) out.push({ path: file.path, size: file.size, problem: 'size' });
  }
  return out;
}

function main(argv) {
  const manifestPath = process.env.CLIENT_MODS_MANIFEST_PATH || path.join(GAME_API_DIR, 'client-mods-manifest.json');
  const clientModsDir = process.env.CLIENT_MODS_DIR || path.join(REPO_DIR, 'skymp', 'client-mods');
  const outIndex = argv.indexOf('--out');
  const outPath = outIndex >= 0 ? argv[outIndex + 1] : null;

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const missing = missingServedFiles(manifest, clientModsDir);
  if (missing.length === 0) {
    console.log(`[check] every file this server serves is in ${clientModsDir}`);
    return 0;
  }
  const bytes = missing.reduce((s, f) => s + (f.size || 0), 0);
  const lines = missing.map(f => `${f.problem === 'size' ? 'WRONG SIZE' : 'MISSING'}  ${f.path}`);
  console.log(lines.join('\n'));
  console.log(`[check] ${missing.length} file(s), ${(bytes / 1048576).toFixed(1)} MB, missing or wrong under ${clientModsDir}`);
  if (outPath) fs.writeFileSync(outPath, missing.map(f => f.path).join('\n') + '\n');
  return 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { missingServedFiles };
