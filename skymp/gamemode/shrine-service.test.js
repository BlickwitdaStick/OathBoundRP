'use strict';

const test = require('node:test');
const assert = require('node:assert');
const records = require('./core/shrine-records');
const service = require('./shrine-service');

function field(type, data) {
  const h = Buffer.alloc(6);
  h.write(type, 0, 'latin1');
  h.writeUInt16LE(data.length, 4);
  return Buffer.concat([h, data]);
}
function wstr(s) { const b = Buffer.alloc(2); b.writeUInt16LE(s.length, 0); return Buffer.concat([b, Buffer.from(s, 'latin1')]); }
function objProp(name, formId) {
  const o = Buffer.alloc(8);
  o.writeUInt32LE(formId, 4);
  return Buffer.concat([wstr(name), Buffer.from([1, 1]), o]);
}
function vmad(script, props) {
  const head = Buffer.alloc(6);
  head.writeInt16LE(5, 0); head.writeInt16LE(2, 2); head.writeUInt16LE(1, 4);
  const count = Buffer.alloc(2); count.writeUInt16LE(props.length, 0);
  return Buffer.concat([head, wstr(script), Buffer.from([0]), count, ...props]);
}
function record(type, formId, body, flags = 0) {
  const h = Buffer.alloc(24);
  h.write(type, 0, 'latin1'); h.writeUInt32LE(body.length, 4); h.writeUInt32LE(flags, 8); h.writeUInt32LE(formId, 12);
  return Buffer.concat([h, body]);
}
function group(label, inner) {
  const h = Buffer.alloc(24);
  h.write('GRUP', 0, 'latin1'); h.writeUInt32LE(24 + inner.length, 4); h.write(label, 8, 'latin1');
  return Buffer.concat([h, inner]);
}
function plugin(masters, groups) {
  const mast = masters.map((m) => Buffer.concat([field('MAST', Buffer.from(`${m}\0`, 'latin1')), field('DATA', Buffer.alloc(8))]));
  return Buffer.concat([record('TES4', 0, Buffer.concat(mast)), ...groups]);
}

const shrineBody = (spell, msg) => Buffer.concat([
  field('EDID', Buffer.from('TempleShrine\0', 'latin1')),
  field('VMAD', vmad('TempleBlessingScript', [objProp('TempleBlessing', spell), objProp('BlessingMessage', msg), objProp('PlayerRef', 0x14)]))
]);

test('shrine activators are found with their blessing, and a later override wins', () => {
  const loadIndex = new Map([['skyrim.esm', 0], ['pilgrim.esp', 1]]);
  const base = plugin([], [group('ACTI', Buffer.concat([
    record('ACTI', 0x100780, shrineBody(0xfb99a, 0x10a28e)),
    record('ACTI', 0x000123, field('EDID', Buffer.from('Lever\0', 'latin1')))
  ]))]);
  const out = records.shrinesInBuffer(base, 'Skyrim.esm', loadIndex);
  assert.deepStrictEqual(out.get(0x100780), { script: 'TempleBlessingScript', plugin: 'Skyrim.esm', spell: 0xfb99a, message: 0x10a28e });
  assert.strictEqual(out.has(0x123), false);

  const patch = plugin(['Skyrim.esm'], [group('ACTI', record('ACTI', 0x00100780, shrineBody(0x01000800, 0x01000801)))]);
  records.shrinesInBuffer(patch, 'Pilgrim.esp', loadIndex, out);
  assert.strictEqual(out.get(0x100780).spell, 0x01000800);
  assert.strictEqual(out.get(0x100780).plugin, 'Pilgrim.esp');
});

test('desc of a global id matches the server baseDesc, light plugins included', () => {
  const files = [{ name: 'Skyrim.esm', light: false }, { name: 'Tiny.esl', light: true }, { name: 'Pilgrim.esp', light: false }];
  assert.strictEqual(records.descOf(0x100780, files), '100780:Skyrim.esm');
  assert.strictEqual(records.descOf(0x01000800, files), '800:Pilgrim.esp');
  assert.strictEqual(records.descOf(0xfe000801, files), '801:Tiny.esl');
});

test('praying at a shrine blocks the server script and sends the blessing to the player', async () => {
  service._resetForTest();
  const sets = [];
  let subscribed = null;
  const fakeMp = {
    makeProperty() {},
    get: (id, prop) => (prop === 'baseDesc' && id === 0x5000 ? '0x00100780:Skyrim.esm' : '0:Skyrim.esm'),
    set: (id, prop, v) => sets.push({ id, prop, v })
  };
  const timers = [];
  let now = 1000;
  await service.initialize({
    mp: () => fakeMp,
    commands: { getActiveCharacterData: (id) => (id === 0x14ff ? { id: 7 } : null) },
    activation: { subscribe: (n, fn) => { subscribed = fn; }, unsubscribe() {} },
    findShrines: async () => new Map([['100780:skyrim.esm', { spell: 0xfb99a, message: 0x10a28e }]]),
    logger: { log() {}, error() {} },
    now: () => now,
    setTimeout: (fn) => timers.push(fn)
  });
  assert.strictEqual(subscribed(0x6000, 0x14ff), undefined, 'not a shrine');
  assert.strictEqual(subscribed(0x5000, 0x2222), undefined, 'not a player');
  assert.strictEqual(subscribed(0x5000, 0x14ff), false);
  assert.strictEqual(sets.length, 1);
  assert.deepStrictEqual(sets[0], { id: 0x14ff, prop: 'shrineBlessing', v: { seq: 1, at: 1000, spell: 0xfb99a, message: 0x10a28e } });
  assert.strictEqual(subscribed(0x5000, 0x14ff), false, 'double press still blocked');
  assert.strictEqual(sets.length, 1, 'but no second blessing');
  timers.forEach((fn) => fn());
  assert.deepStrictEqual(sets[1], { id: 0x14ff, prop: 'shrineBlessing', v: null });
  now += 5000;
  subscribed(0x5000, 0x14ff);
  assert.strictEqual(sets[2].v.seq, 2);
  service._resetForTest();
});

test('the blessing checks itself in game: applied, else cast, each step in the console', async () => {
  const run = async (activeAfter) => {
    const log = [];
    let applied = 0; let cast = 0;
    const effect = {};
    const spell = { getNumEffects: () => 1, getNthEffectMagicEffect: () => effect, getName: () => 'Blessing of Arkay', cast: async () => { cast++; } };
    const player = {
      doCombatSpellApply: () => { applied++; },
      hasMagicEffect: () => (activeAfter === 'apply' && applied > 0) || (activeAfter === 'cast' && cast > 0)
    };
    const sp = {
      Game: { getPlayer: () => player, getFormEx: (id) => ({ id }) },
      Spell: { from: (f) => (f.id === 0xfb994 ? spell : null) },
      Message: { from: () => null },
      Debug: { notification: () => {} },
      Utility: { wait: async () => {} },
      printConsole: (m) => log.push(m)
    };
    new Function('ctx', require('./shrine-service').UPDATE_OWNER_SNIPPET)({ value: { seq: 1, at: Date.now(), spell: 0xfb994 }, state: {}, sp });
    await new Promise((r) => setTimeout(r, 10));
    return { log, applied, cast };
  };
  const ok = await run('apply');
  assert.equal(ok.cast, 0);
  assert.match(ok.log.join('\n'), /Blessing of Arkay\): active/);
  const viaCast = await run('cast');
  assert.equal(viaCast.cast, 1);
  assert.match(viaCast.log.join('\n'), /active after cast/);
  const never = await run('never');
  assert.match(never.log.join('\n'), /STILL NOT ACTIVE/);
});
