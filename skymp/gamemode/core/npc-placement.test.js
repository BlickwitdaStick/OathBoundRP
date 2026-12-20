/**
 * core/npc-placement.test.js
 *
 * Reference ids, flags and XESP links below are the real ones from the
 * server's load order (Skyrim.esm and JKs Skyrim.esp), read 2026-12-19:
 *   0x3530d   lvlDragon ACHR, parent 0x5eacd flagged initially disabled (0xc00)
 *   0xe26da   CWFortSoldierSons ACHR, parent 0xe26d5 initially disabled
 *   0x10f8e6  LvlSkeletonMeleeMixed ACHR, OPPOSITE of parent 0x10f8e0 (enabled, 0x400)
 *   0x94c8c   TG08BFalmerScene ACHR, parent 0x94c8d enabled (0x400): stays
 *   0x10012012 JK's Skyrim chicken inside Whiterun
 *
 * Run with: node --test core/npc-placement.test.js
 */

const assert = require('assert');
const { describe, it } = require('node:test');
const lib = require('./npc-placement');

const le32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const ref = (id, flags, xesp) => ({
  id, flags,
  fields: xesp ? [{ type: 'XESP', data: Uint8Array.from([...le32(xesp.parent), xesp.opposite ? 1 : 0, 0, 0, 0]) }] : []
});

const RECORDS = new Map([
  ref(0x3530d, 0x0, { parent: 0x5eacd }),
  ref(0x5eacd, 0xc00),
  ref(0xe26da, 0x400, { parent: 0xe26d5 }),
  ref(0xe26d5, 0xc00),
  ref(0x10f8e6, 0x0, { parent: 0x10f8e0, opposite: true }),
  ref(0x10f8e0, 0x400, { parent: 0x10f8db }),
  ref(0x10f8db, 0x0),
  ref(0x94c8c, 0x0, { parent: 0x94c8d }),
  ref(0x94c8d, 0x400),
  ref(0x10012012, 0x0),
  ref(0x000a0001, 0x0),
  // a parent chain that loops: never guess
  ref(0x000b0001, 0x0, { parent: 0x000b0002 }),
  ref(0x000b0002, 0x0, { parent: 0x000b0001 })
].map(r => [r.id, r]));

function lookup(id) {
  const r = RECORDS.get(id >>> 0);
  if (!r) return {};
  return { record: { id: r.id, editorId: '', type: 'ACHR', flags: r.flags, fields: r.fields }, toGlobalRecordId: (l) => l >>> 0 };
}

const PLUGIN_BY_TOP_BYTE = { 0x00: 'Skyrim.esm', 0x10: 'JKs Skyrim.esp', 0x2a: 'Oathbound_Whiterun.esp', 0x05: 'ccbgssse001-fish.esm' };
const pluginOf = (id) => PLUGIN_BY_TOP_BYTE[id >>> 24] || null;

const rules = () => lib.createPlacementRules({ lookup, pluginOf });

describe('npc-placement — enable parents (vanilla start state)', () => {
  it('a dragon and a Civil War garrison soldier behind a disabled parent are gated', () => {
    const r = rules();
    assert.deepStrictEqual(r.check(0x3530d).gated, { parent: 0x5eacd, opposite: false });
    assert.deepStrictEqual(r.check(0xe26da).gated, { parent: 0xe26d5, opposite: false });
  });

  it('opposite-of-parent: hidden while its parent starts enabled', () => {
    assert.deepStrictEqual(rules().check(0x10f8e6).gated, { parent: 0x10f8e0, opposite: true });
  });

  it('an enabled parent leaves the actor in the world', () => {
    assert.strictEqual(rules().check(0x94c8c).gated, null);
  });

  it('no XESP, unreadable parent or a looping chain is never gated', () => {
    const r = rules();
    assert.strictEqual(r.check(0x000a0001).gated, null);
    assert.strictEqual(r.check(0x00c0ffee).gated, null);
    assert.strictEqual(r.check(0x000b0001).gated, null);
    const throwing = lib.createPlacementRules({ lookup: () => { throw new Error('boom'); }, pluginOf });
    assert.strictEqual(throwing.check(0x3530d).gated, null);
  });

  it('XESP data survives a JSON round-trip', () => {
    const json = JSON.parse(JSON.stringify(lookup(0x3530d)));
    json.toGlobalRecordId = (l) => l;
    assert.deepStrictEqual(lib.readEnableParent(json), { parent: 0x5eacd, opposite: false });
  });
});

describe('npc-placement — placing plugin', () => {
  it("JK's Skyrim's Whiterun chickens are mod-placed; vanilla, CC and the server's own plugins are not", () => {
    const r = rules();
    assert.strictEqual(r.check(0x10012012).modPlugin, 'JKs Skyrim.esp');
    assert.strictEqual(r.check(0x000a0001).modPlugin, null);
    assert.strictEqual(r.placedByOtherPlugin(0x2a000801), null);
    assert.strictEqual(r.placedByOtherPlugin(0x05000801), null);
  });

  it('every default keep pattern is a valid regex and matches what it names', () => {
    const keep = lib.DEFAULT_KEEP_PLUGINS.map(s => new RegExp(s, 'i'));
    for (const name of ['Skyrim.esm', 'Dawnguard.esm', 'ccbgssse025-advdsgs.esm', 'BSHeartland.esm',
      'unofficial skyrim special edition patch.esp', 'Oathbound_Core.esp', 'Labyrinthian - City of Bromjunaar.esp',
      'Skyrim Immersive Creatures Special Edition.esp']) {
      assert.ok(keep.some(rx => rx.test(name)), name);
    }
    for (const name of ['JKs Skyrim.esp', 'mihailseagiants.esp',
      'RynsWhiterunCityLimits.esp']) {
      assert.ok(!keep.some(rx => rx.test(name)), name);
    }
  });

  it('a plugin can be kept by config', () => {
    const r = lib.createPlacementRules({ lookup, pluginOf, keepPlugins: [...lib.DEFAULT_KEEP_PLUGINS, '^JKs Skyrim\\.esp$'] });
    assert.strictEqual(r.check(0x10012012).modPlugin, null);
  });

  it('pluginFromDesc reads the file name from a desc', () => {
    assert.strictEqual(lib.pluginFromDesc('12012:JKs Skyrim.esp'), 'JKs Skyrim.esp');
    assert.strictEqual(lib.pluginFromDesc(null), null);
    assert.strictEqual(lib.pluginFromDesc('nocolon'), null);
  });
});

describe('Immersive Creatures: Dramans and mecha dragons', () => {
  const classifier = require('./npc-classifier');
  it('are taken out by race or editor id, other creatures stay', () => {
    const races = ['_00DramanRace', '_00DramanBruteRace', '_00DramanHunterRace', '_00DramanBeastRace', '_00MechaDragonRace0', '_00MechaDragonRace3'];
    for (const r of races) assert.ok(classifier.WORLD_BOSS_RACE_EDITOR_IDS.some(p => p.test(r)), r);
    for (const n of ['_00csDramanBrute', '_00csDramanskeleton', 'aronsdwarvenmechadragon']) {
      assert.ok(classifier.WORLD_BOSS_NPC_EDITOR_IDS.some(p => p.test(n)), n);
    }
    assert.ok(!classifier.WORLD_BOSS_RACE_EDITOR_IDS.some(p => p.test('TrollRace')));
    assert.ok(!classifier.WORLD_BOSS_NPC_EDITOR_IDS.some(p => p.test('EncTroll')));
  });
});
