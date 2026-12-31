#!/usr/bin/env node
/**
 * Writes Oathbound_Holdstone.esp: one activator per holdstone listed in
 * skymp/gamemode/data/holdstones.json ("Whiterun Holdstone", "High Hrothgar
 * Holdstone"...), plus one per type for organizations made in the F8 panel:
 * Hold/Thanedom (800), Faction (8E0) and Clan (8E1). Each type has its model.
 * ESL-flagged (no full plugin slot used); the patched server reads light
 * plugins (patches/skymp/light-plugins.patch).
 *
 * The activators have no Papyrus script on purpose: the server sees every
 * activation through mp.onActivate, and holdstone-service.js knows which
 * organization a stone belongs to from its activator (base record), so a
 * stone placed in the Creation Kit needs nothing in game.
 *
 * Also holds the parcel key pool (KEYM 900-FFF, one per lock) and a hidden
 * non-playable seal (ARMO 8F0) kept in parcel containers so they never reloot.
 *
 * Usage: node build-plugin.js <out.esp>
 */
'use strict';

const fs = require('fs');
const path = require('path');

const STONES_FILE = path.join(__dirname, '..', '..', 'skymp', 'gamemode', 'data', 'holdstones.json');
const STONES = JSON.parse(fs.readFileSync(STONES_FILE, 'utf8'));
const PLUGIN = STONES.plugin;
/** Own records start at 0x800 (required for light plugins); index 01 = after the one master. */
const HOLDSTONE_FORM_ID = 0x01000800;
const EDITOR_ID = 'OBHoldstone';
const LAST_STONE = 0x8df;
const SEAL_FORM_ID = 0x010008f0;
const KEY_FIRST = 0x900;
const KEY_LAST = 0xfff;
const KEY_COUNT = KEY_LAST - KEY_FIRST + 1;
const KEY_MODEL = 'Clutter\\Key01.nif';

/** Model and bounds in game units per type of stone. */
const TYPES = {
  hold: { model: 'oathbound\\holdstone.nif', bounds: [-76, -76, -14, 76, 76, 204] },
  faction: { model: 'oathbound\\factionstone.nif', bounds: [-74, -36, -14, 74, 36, 152] },
  clan: { model: 'oathbound\\clanstone.nif', bounds: [-46, -40, -12, 46, 40, 88] }
};
/** The stones of organizations made in the F8 panel (GENERIC_STONES in holdstone-service.js). */
const GENERIC = [
  { formId: HOLDSTONE_FORM_ID, editorId: EDITOR_ID, name: 'Hold/Thanedom Runestone', type: 'hold' },
  { formId: 0x010008e0, editorId: 'OBFactionstone', name: 'Faction Runestone', type: 'faction' },
  { formId: 0x010008e1, editorId: 'OBClanstone', name: 'Clan Runestone', type: 'clan' }
];
const typeOf = (kind) => (kind === 'clan' ? 'clan' : kind === 'faction' || kind === 'council' ? 'faction' : 'hold');

/** Every activator: the generic ones, then one per stone (formId from holdstones.json). */
function activators() {
  const list = [...GENERIC];
  const seen = new Set([0x800]);
  for (const stone of STONES.stones) {
    const local = parseInt(stone.formId, 16);
    if (!(local > 0x800 && local <= LAST_STONE) || seen.has(local)) {
      throw new Error(`holdstones.json: ${stone.id} has a bad or repeated formId ${stone.formId}`);
    }
    seen.add(local);
    list.push({ formId: 0x01000000 | local, editorId: stone.editorId, name: `${stone.name} Runestone`, type: typeOf(stone.kind) });
  }
  return list.sort((a, b) => a.formId - b.formId);
}

const FLAG_MASTER_LIGHT = 0x200;
const FORM_VERSION = 44;

function zstring(s) {
  return Buffer.concat([Buffer.from(s, 'latin1'), Buffer.from([0])]);
}

function field(type, data) {
  const head = Buffer.alloc(6);
  head.write(type, 0, 'latin1');
  head.writeUInt16LE(data.length, 4);
  return Buffer.concat([head, data]);
}

function record(type, flags, formId, fields) {
  const data = Buffer.concat(fields);
  const head = Buffer.alloc(24);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  head.writeUInt32LE(flags, 8);
  head.writeUInt32LE(formId, 12);
  head.writeUInt16LE(FORM_VERSION, 20);
  return Buffer.concat([head, data]);
}

function group(label, records) {
  const data = Buffer.concat(records);
  const head = Buffer.alloc(24);
  head.write('GRUP', 0, 'latin1');
  head.writeUInt32LE(24 + data.length, 4);
  head.write(label, 8, 'latin1');
  head.writeUInt32LE(0, 12); // top-level group
  return Buffer.concat([head, data]);
}

function u32(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function keyRecords() {
  const obnd = Buffer.from('0000f4fffeff00000c000200', 'hex');
  const data = Buffer.alloc(8);
  const out = [];
  for (let i = 0; i < KEY_COUNT; i++) {
    out.push(record('KEYM', 0, 0x01000000 | (KEY_FIRST + i), [
      field('EDID', zstring(`OBParcelKey${String(i).padStart(4, '0')}`)),
      field('OBND', obnd),
      field('FULL', zstring('Key')),
      field('MODL', zstring(KEY_MODEL)),
      field('YNAM', u32(0x0003ed75)),
      field('ZNAM', u32(0x0003ed78)),
      field('KSIZ', u32(1)),
      field('KWDA', u32(0x000914ef)),
      field('DATA', data)
    ]));
  }
  return out;
}

function sealRecord() {
  const bod2 = Buffer.alloc(8);
  bod2.writeUInt32LE(2, 4);
  const data = Buffer.alloc(8);
  return record('ARMO', 0x4, SEAL_FORM_ID, [
    field('EDID', zstring('OBParcelSeal')),
    field('OBND', Buffer.alloc(12)),
    field('FULL', zstring('Parcel Seal')),
    field('BOD2', bod2),
    field('RNAM', u32(0x00000019)),
    field('DATA', data),
    field('DNAM', u32(0))
  ]);
}

function build() {
  const hedr = Buffer.alloc(12);
  hedr.writeFloatLE(1.71, 0);
  const all = activators();
  hedr.writeUInt32LE(all.length + 1 + KEY_COUNT, 4);
  hedr.writeUInt32LE(KEY_LAST + 1, 8);
  const tes4 = record('TES4', FLAG_MASTER_LIGHT, 0, [
    field('HEDR', hedr),
    field('CNAM', zstring('OATHBOUND')),
    field('SNAM', zstring('Holdstone activators for the OATHBOUND holdstone system, one per stone.')),
    field('MAST', zstring('Skyrim.esm')),
    field('DATA', Buffer.alloc(8))
  ]);

  const obnd = (type) => {
    const b = Buffer.alloc(12);
    TYPES[type].bounds.forEach((v, i) => b.writeInt16LE(v, i * 2));
    return b;
  };
  const records = all.map((a) => record('ACTI', 0, a.formId, [
    field('EDID', zstring(a.editorId)),
    field('OBND', obnd(a.type)),
    field('FULL', zstring(a.name)),
    field('MODL', zstring(TYPES[a.type].model)),
    field('RNAM', zstring('Open'))
  ]));

  return Buffer.concat([tes4, group('ACTI', records), group('ARMO', [sealRecord()]), group('KEYM', keyRecords())]);
}

module.exports = { build, activators, PLUGIN, HOLDSTONE_FORM_ID, EDITOR_ID, TYPES, SEAL_FORM_ID, KEY_FIRST, KEY_COUNT };

if (require.main === module) {
  const out = process.argv[2] || path.join(__dirname, 'dist', PLUGIN);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, build());
  console.log(`wrote ${out}`);
}
