#!/usr/bin/env node
/**
 * Builds skymp/gamemode/data/spell-tomes.json from every plugin in the load
 * order: each spell tome with its spell, school and minimum skill, the tomes
 * lying in the world, and the containers whose loot can hold one. Also the
 * spells nobody may have (`lost`, shadow magic) and the effects their mod
 * filed under the wrong school (`schools`).
 * Run it again after adding, removing or updating a mod that has tomes.
 *
 * Usage: node tools/magic/build-spell-tomes.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const REPO = path.join(__dirname, '..', '..');
const DATA = path.join(REPO, 'skymp', 'data');
const OUT = path.join(REPO, 'skymp', 'gamemode', 'data', 'spell-tomes.json');

const TYPES = new Set(['BOOK', 'SPEL', 'MGEF', 'LVLI', 'CONT', 'WEAP', 'ENCH']);
const SCHOOLS = { 18: 'alteration', 19: 'conjuration', 20: 'destruction', 21: 'illusion', 22: 'restoration' };
/** Shadow magic does not exist in this world. */
const LOST = /^TVR_Shadow_/;
/** Spells whose mod filed them under Restoration. */
const REFILED = { BSKSpell2RDispel: 'Alteration', BSKSpell3RDispelTarget: 'Alteration', BSKSpell2AFortifySpeedOther: 'Alteration' };
const TEACHES_SPELL = 0x04;
const DELETED = 0x20;
const DISABLED = 0x800;
const COMPRESSED = 0x40000;

const order = JSON.parse(fs.readFileSync(path.join(DATA, 'manifest.json'), 'utf8')).loadOrder;
const records = new Map();
const refs = new Map();

function fieldsOf(data) {
  const out = [];
  let big = null;
  for (let off = 0; off + 6 <= data.length;) {
    const type = data.toString('latin1', off, off + 4);
    const size = big === null ? data.readUInt16LE(off + 4) : big;
    big = type === 'XXXX' ? data.readUInt32LE(off + 6) : null;
    out.push({ type, data: data.subarray(off + 6, off + 6 + size) });
    off += 6 + size;
  }
  return out;
}

const text = (f) => (f ? f.data.toString('latin1').replace(/\0.*/, '') : '');
const get = (rec, type) => rec.fields.find((f) => f.type === type);

function readPlugin(name) {
  const buf = fs.readFileSync(path.join(DATA, name));
  const headerEnd = 24 + buf.readUInt32LE(4);
  const masters = fieldsOf(buf.subarray(24, headerEnd)).filter((f) => f.type === 'MAST')
    .map((f) => order.find((o) => o.toLowerCase() === text(f).toLowerCase()) || text(f));
  const desc = (id) => `${(id & 0xffffff).toString(16)}:${id >>> 24 < masters.length ? masters[id >>> 24] : name}`;
  (function walk(start, end) {
    for (let off = start; off < end;) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') {
        const label = buf.toString('latin1', off + 8, off + 12);
        if (buf.readUInt32LE(off + 12) !== 0 || TYPES.has(label) || label === 'CELL' || label === 'WRLD') walk(off + 24, off + size);
        off += size;
        continue;
      }
      if (TYPES.has(type) || type === 'REFR') {
        const flags = buf.readUInt32LE(off + 8);
        const id = desc(buf.readUInt32LE(off + 12));
        const fields = fieldsOf(flags & COMPRESSED ? zlib.inflateSync(buf.subarray(off + 28, off + 24 + size)) : buf.subarray(off + 24, off + 24 + size));
        if (type === 'REFR') {
          const base = fields.find((f) => f.type === 'NAME');
          refs.set(id, { base: base ? desc(base.data.readUInt32LE(0)) : null, off: Boolean(flags & (DELETED | DISABLED)) });
        } else records.set(id, { type, fields, desc });
      }
      off += 24 + size;
    }
  })(headerEnd, buf.length);
}

for (const name of order) readPlugin(name);

function spellOf(id) {
  const spell = records.get(id);
  const effect = spell && get(spell, 'EFID');
  const magic = effect && records.get(spell.desc(effect.data.readUInt32LE(0)));
  const data = magic && get(magic, 'DATA');
  if (!data || data.data.length < 44) return null;
  return { edid: text(get(spell, 'EDID')), school: SCHOOLS[data.data.readInt32LE(12)] || null, min: data.data.readUInt32LE(40) };
}

const listed = new Set();
for (const rec of records.values()) {
  if (rec.type !== 'LVLI') continue;
  for (const f of rec.fields) if (f.type === 'LVLO' && f.data.length >= 8) listed.add(rec.desc(f.data.readUInt32LE(4)));
}

/** A tome that may be found: Novice, in some loot list, and not a stronger spell its mod left at level 0. */
function canBeFound(id, edid, spell) {
  return listed.has(id) && spell.min === 0 && spell.school !== 'shamanism' && spell.school !== 'lost' && !/SpellTome[2-9]|_[A-Z]0?[2-9]\d_|_[A-Z]100_/.test(edid);
}

const tomes = {};
for (const [id, rec] of records) {
  if (rec.type !== 'BOOK') continue;
  const data = get(rec, 'DATA');
  if (!data || !(data.data[0] & TEACHES_SPELL)) continue;
  const spellId = rec.desc(data.data.readUInt32LE(4));
  const spell = spellOf(spellId) || { edid: '', school: null, min: 0 };
  if (/^TVR_Druid_/.test(spell.edid)) spell.school = 'nature';
  if (/^TVR_Shaman_/.test(spell.edid)) spell.school = 'shamanism';
  if (LOST.test(spell.edid)) spell.school = 'lost';
  if (REFILED[spell.edid]) spell.school = REFILED[spell.edid].toLowerCase();
  tomes[id] = { spell: spellId, school: spell.school, min: spell.min };
  if (spell.school && canBeFound(id, text(get(rec, 'EDID')), spell)) tomes[id].find = true;
}

// Their staves go with them.
const lostItems = new Set();
for (const [id, rec] of records) {
  const ench = rec.type === 'WEAP' && get(rec, 'EITM');
  const enchantment = ench && records.get(rec.desc(ench.data.readUInt32LE(0)));
  if (enchantment && LOST.test(text(get(enchantment, 'EDID')))) lostItems.add(id);
}

const reaches = new Map();
function holdsTome(id) {
  if (tomes[id] || lostItems.has(id)) return true;
  if (reaches.has(id)) return reaches.get(id);
  reaches.set(id, false);
  const rec = records.get(id);
  const hit = Boolean(rec) && rec.fields.some((f) => (f.type === 'CNTO' && holdsTome(rec.desc(f.data.readUInt32LE(0))))
    || (f.type === 'LVLO' && f.data.length >= 8 && holdsTome(rec.desc(f.data.readUInt32LE(4)))));
  reaches.set(id, hit);
  return hit;
}

const containers = [];
const shops = [];
for (const [id, rec] of records) {
  if (rec.type !== 'CONT' || !holdsTome(id)) continue;
  (/merchant|vendor|trader|QA/i.test(text(get(rec, 'EDID'))) ? shops : containers).push(id);
}
const placed = [...refs].filter(([, r]) => !r.off && r.base && tomes[r.base]).map(([id]) => id);

const lost = [];
const schools = {};
for (const [id, rec] of records) {
  if (rec.type !== 'SPEL') continue;
  const edid = text(get(rec, 'EDID'));
  if (LOST.test(edid)) lost.push(id);
  if (REFILED[edid]) for (const f of rec.fields) if (f.type === 'EFID') schools[rec.desc(f.data.readUInt32LE(0))] = REFILED[edid];
}

fs.writeFileSync(OUT, `${JSON.stringify({ generatedBy: 'tools/magic/build-spell-tomes.js', containers, shops, placed, lost, lostItems: [...lostItems], schools, tomes }, null, 0).replace(/("[^"]+":\{"spell")/g, '\n$1')}\n`);
console.log(`${Object.keys(tomes).length} tomes, ${Object.values(tomes).filter((t) => t.find).length} can be found, ${placed.length} lying in the world, ${containers.length} kinds of container (+${shops.length} shop chests) can hold one`);
