/**
 * ARMO/ARMA records for the hold guard sets (sets.json), written into
 * Oathbound_Armor.esp by tools/crafting/build-armor-recipes.js.
 * Each piece clones a vanilla Skyrim.esm ARMO and its first ARMA: Skyrim.esm
 * is master 0 there too, so the clone's own form references stay valid.
 */
'use strict';

const path = require('path');
const { readPlugin } = require('../crafting/esp-read');
const { GAME_DATA } = require('./assets');

const SETS = require('./sets.json').sets;

function vanillaRecords() {
  const recs = new Map();
  readPlugin(path.join(GAME_DATA, 'Skyrim.esm'), 'Skyrim.esm', new Set(['ARMO', 'ARMA']), (r) => {
    recs.set(`${r.type}|${(r.formId & 0xffffff).toString(16)}`, r);
  });
  return recs;
}

/**
 * @param h {{ selfId, field, record, zstring, u32 }} plugin writer helpers
 * @returns {{ armo: Buffer[], arma: Buffer[], gear: Object, locals: number[] }}
 */
function build(h) {
  const vanilla = vanillaRecords();
  const armo = []; const arma = []; const gear = {}; const locals = [];
  for (const set of SETS) {
    for (const p of set.pieces) {
      const a = vanilla.get(`ARMO|${p.template}`);
      if (!a) throw new Error(`hold arms: no Skyrim.esm ARMO ${p.template}`);
      const addonField = a.fields.find((f) => f.type === 'MODL');
      const aa = vanilla.get(`ARMA|${(addonField.data.readUInt32LE(0) & 0xffffff).toString(16)}`);
      const armoLocal = parseInt(p.armo, 16); const armaLocal = parseInt(p.arma, 16);
      locals.push(armoLocal, armaLocal);

      const af = [];
      for (const f of aa.fields) {
        if (f.type === 'EDID') { af.push(h.field('EDID', h.zstring(`${p.edid}AA`))); continue; }
        if (f.type === 'MOD2' && p.male) { af.push(h.field('MOD2', h.zstring(p.male))); continue; }
        if ((f.type === 'MO2T' || f.type === 'MO2S') && p.male) continue; // vanilla texture swaps / hashes
        if (f.type === 'MOD3' && p.female) { af.push(h.field('MOD3', h.zstring(p.female))); continue; }
        if ((f.type === 'MO3T' || f.type === 'MO3S') && p.female) continue;
        af.push(h.field(f.type, f.data));
      }
      arma.push(h.record('ARMA', aa.flags, h.selfId(armaLocal), af));

      const of = [];
      for (const f of a.fields) {
        if (f.type === 'EDID') { of.push(h.field('EDID', h.zstring(p.edid))); continue; }
        if (f.type === 'FULL') { of.push(h.field('FULL', h.zstring(p.name))); continue; }
        if (f.type === 'DESC') continue; // localized string id in Skyrim.esm
        if (f.type === 'MODL') { if (f === addonField) of.push(h.field('MODL', h.u32(h.selfId(armaLocal)))); continue; }
        of.push(h.field(f.type, f.data));
      }
      armo.push(h.record('ARMO', a.flags, h.selfId(armoLocal), of));

      const bod2 = a.fields.find((f) => f.type === 'BOD2');
      const type = bod2 ? bod2.data.readUInt32LE(4) : 0;
      gear[p.armo] = { armorType: type, tier: set.tier, edid: p.edid };
    }
  }
  return { armo, arma, gear, locals };
}

module.exports = { build, SETS };
