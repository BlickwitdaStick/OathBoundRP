/**
 * Reads vanilla meshes and textures: loose files in the game Data folder
 * first, then the Skyrim - Meshes / Textures BSAs.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { readBsa } = require('../holdstone/bsa');

const GAME_DATA = process.env.SKYRIM_DATA || 'E:/SkyrimRP/Skyrim Special Edition/Data';
let index = null;

function archives() {
  if (index) return index;
  index = new Map();
  // Later archives win, as in the game: base game, then Update and the DLCs.
  const order = (n) => (/^Skyrim - /i.test(n) ? 0 : /^Update/i.test(n) ? 1 : 2);
  const names = fs.readdirSync(GAME_DATA)
    .filter((n) => /^(Skyrim - (Meshes|Textures)\d*|Update|Dawnguard|HearthFires|Dragonborn)\.bsa$/i.test(n))
    .sort((a, b) => order(a) - order(b));
  for (const n of names) {
    const bsa = readBsa(path.join(GAME_DATA, n));
    for (const f of bsa.files) index.set(f.name.toLowerCase(), { bsa, f });
  }
  return index;
}

/** File under Data (e.g. "meshes\\armor\\steel\\cuirass_1.nif"), or null. */
function readAsset(rel) {
  const key = rel.replace(/\//g, '\\').toLowerCase();
  const loose = path.join(GAME_DATA, key.replace(/\\/g, '/'));
  if (fs.existsSync(loose)) return fs.readFileSync(loose);
  const hit = archives().get(key);
  return hit ? hit.bsa.read(hit.f) : null;
}

const mesh = (rel) => readAsset(rel.toLowerCase().startsWith('meshes') ? rel : `meshes\\${rel}`);
const texture = (rel) => readAsset(rel.toLowerCase().startsWith('textures') ? rel : `textures\\${rel}`);

module.exports = { readAsset, mesh, texture, GAME_DATA };
