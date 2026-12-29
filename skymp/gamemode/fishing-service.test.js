'use strict';
const assert = require('node:assert/strict');
const { describe, it, beforeEach, afterEach } = require('node:test');
const data = require('./core/fishing-data');
const fishing = require('./fishing-service');

const ME = 0xff000001; const YOU = 0xff000002; const SPOT = 0x0600081c;
const MARKER = { id: 0x0614aee5, pos: [100, 0, 0], rot: [0, 0, 90] };
const fish = (over = {}) => ({ id: 1, fish: true, items: [500], list: 0, small: true, once: false, rod: 0, sequence: [1, 2, 0], node: 'SuccessNodeFish', ...over });
const JUNK = { id: 2, fish: false, items: [600], list: 700, small: false, once: false, rod: 0, sequence: [], node: 'SuccessNodeItemJunkSmall01' };
const ORIG = { readWorld: data.readWorld, biomeOf: data.biomeOf, readSpot: data.readSpot, rollItem: data.rollItem };

let now; let timers; let said; let given; let reports; let props; let chars; let worn; let pos; let bite; let roll; let down; let giveOk; let rows;

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
async function run(ms) {
  const end = now + ms;
  for (;;) {
    await flush();
    const t = [...timers.values()].filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!t) break;
    now = Math.max(now, t.at); timers.delete(t.id); t.fn();
  }
  now = end; await flush();
}
const ops = (actor = ME) => (props.get(`${actor}:${fishing.PROPERTY}`) || { items: [] }).items;
const allOps = [];
const last = () => said[said.length - 1];

beforeEach(() => {
  now = 1000; timers = new Map(); said = []; given = []; reports = []; props = new Map(); worn = [0x84f]; roll = 0.5; down = false; giveOk = true; rows = [];
  allOps.length = 0;
  chars = new Map([[ME, { characterId: 7 }], [YOU, { characterId: 8 }]]);
  pos = new Map([[ME, [0, 0, 0]], [YOU, [900, 0, 0]], [SPOT, [0, 50, 0]]]);
  bite = fish();
  data.readWorld = () => {
    const l = [[[bite], [bite]], [[bite], [bite]], [[bite], [bite]]];
    const w = { clear: l, rain: l };
    return { fish: { stream: w, lake: w, arctic: w, cave: w }, junk: [[JUNK], [JUNK], [JUNK]] };
  };
  data.biomeOf = (id) => (id === 0x89f ? 'stream' : null);
  data.readSpot = () => ({ junkList: 0, marker: MARKER });
  data.rollItem = () => 601;
  let id = 0;
  const api = {
    get: (a, p) => {
      if (p === 'locationalData') return pos.has(a) ? { pos: pos.get(a), rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' } : null;
      if (p === 'baseDesc') return a === SPOT ? '89f:ccbgssse001-fish.esm' : '1:Skyrim.esm';
      if (p === 'equipment') return { inv: { entries: worn.map((baseId) => ({ baseId, count: 1, worn: true })) } };
      return null;
    },
    set: (a, p, v) => { props.set(`${a}:${p}`, v); const n = v.items && v.items[v.items.length - 1]; if (n) allOps.push([a, n.op, n.ev || '']); },
    getIdFromDesc: (d) => parseInt(d, 16),
    getDescFromId: (i) => `${i.toString(16)}:Skyrim.esm`,
    lookupEspmRecordById: () => ({})
  };
  fishing._resetForTest();
  fishing.configure({
    mp: () => api,
    db: { query: async () => rows },
    commands: { sendNotification: (a, t) => said.push(t), getActiveCharacterData: (a) => chars.get(a) || null, listActiveActorIds: () => [...chars.keys()] },
    giveItem: async (o) => { if (giveOk) given.push(o); return giveOk; },
    skillLevel: async () => 10, perkBonus: async () => 0, report: (a) => reports.push(a), nameOf: () => 'Salmon',
    isDowned: () => down, isRiding: () => false, isNeverFound: () => false, hour: () => 12, raining: () => false, refreshPrompt: () => {},
    random: () => roll, now: () => now,
    setTimeout: (fn, ms) => { id += 1; timers.set(id, { id, fn, at: now + ms }); return id; }, clearTimeout: (h) => timers.delete(h),
    logger: { log() {}, error: (...a) => { throw new Error(a.join(' ')); } }
  });
});
afterEach(() => Object.assign(data, ORIG));

const use = async (actor = ME) => { const r = fishing.handleActivation(SPOT, actor); await flush(); return r; };
/** Cast at 2.1 s, 3 s, first wait 5 s, then nibbles at 1 and 2 s and the pull 2 s later. */
const toWaiting = async () => { await use(); await run(3000); pos.set(ME, MARKER.pos); };
const toNibble = async () => { await toWaiting(); await run(8200); };
const toHook = async () => { await toWaiting(); await run(11200); };
const E = () => fishing.onReel(ME, { spot: SPOT });

describe('fishing', () => {
  it('leaves everything that is not fishing supplies to the game', () => {
    assert.equal(fishing.handleActivation(0x123, ME), undefined);
  });

  it('needs a fishing rod in hand', async () => {
    worn = [];
    assert.equal(await use(), false);
    assert.equal(last(), fishing.TEXT.rod);
    assert.equal(fishing._turns.size, 0);
  });

  it('a fish pulled in while it is on the hook is given once, with Hunting EXP', async () => {
    await toHook();
    assert.equal(fishing._turns.get(ME).phase, 'hooked');
    E(); E(); E();
    await run(4000);
    assert.equal(given.length, 1);
    assert.equal(given[0].baseId, 500);
    assert.equal(given[0].module, 'fishing');
    assert.deepEqual([reports[0].skill, reports[0].amount], ['hunter', fishing.FISH_EXP[0]]);
    assert.equal(fishing._turns.size, 0);
    assert.deepEqual(allOps.filter((o) => o[0] === ME).map((o) => o[2] || o[1]),
      ['start', 'Cast', 'IdleFull', 'Nibble', 'Nibble', 'BiteFish', 'CatchSuccess', 'show', 'end']);
  });

  it('a pull that is not answered in five seconds is lost, and so is the fish', async () => {
    await toHook();
    const { fish: spot } = fishing._turns.get(ME);
    const before = spot.left;
    await run(9000);
    assert.equal(last(), fishing.TEXT.lost);
    assert.equal(given.length, 0);
    assert.equal(spot.left, before - 1);
  });

  it('reeling in early: nothing on the line, or the fish is scared off', async () => {
    await toWaiting();
    let { fish: spot } = fishing._turns.get(ME);
    const before = spot.left;
    E();
    assert.equal(last(), fishing.TEXT.early);
    assert.equal(spot.left, before);
    await run(1000);
    await toNibble();
    spot = fishing._turns.get(ME).fish;
    E();
    assert.equal(last(), fishing.TEXT.nibble);
    assert.equal(spot.left, before - 1);
    await run(3000);
    assert.equal(given.length, 0);
  });

  it('a rare fish needs its own rod', async () => {
    bite = fish({ rod: 0x84d });
    await toHook(); E(); await run(3000);
    assert.equal(last(), fishing.TEXT.rodTooWeak);
    assert.equal(given.length, 0);
    worn = [0x84d];
    await toHook(); E(); await run(3000);
    assert.equal(given.length, 1);
  });

  it('one player at a spot, and E on anything else does nothing while the line is out', async () => {
    await use();
    pos.set(YOU, [10, 0, 0]);
    await use(YOU);
    assert.equal(last(), fishing.TEXT.taken);
    assert.equal(fishing.handleActivation(0x123, ME), false);
  });

  it('E casts again after a catch, while the player stays at the water', async () => {
    await toHook(); E(); await run(3500);
    assert.equal(fishing.promptFor(ME, 0).keys[0].label, 'Cast again');
    assert.equal(fishing.promptFor(ME, 5), null);
    E(); await flush();
    assert.equal(fishing._turns.size, 1);
    fishing.stop(ME);
    assert.equal(fishing._turns.size, 0);
    E(); await flush();
    assert.equal(fishing._turns.size, 0);
  });

  it('the offer to cast again goes when the player walks off', async () => {
    await toHook(); E(); await run(3500);
    await run(2000);
    assert.equal(fishing.promptFor(ME, 0).keys[0].label, 'Cast again');
    pos.set(ME, [400, 0, 0]);
    await run(600);
    assert.equal(fishing.promptFor(ME, 0), null);
    assert.equal(fishing.takesKey(ME, 'E', 0), false);
  });

  it('walking off, going down or leaving ends it and frees the spot', async () => {
    await toWaiting();
    pos.set(ME, [5000, 0, 0]);
    await run(9000);
    assert.equal(fishing._turns.size, 0);
    pos.set(ME, [0, 0, 0]);
    await toWaiting(); down = true; await run(2500);
    assert.equal(fishing._turns.size, 0);
    assert.equal(ops()[ops().length - 1].held, 1);
    down = false; pos.set(ME, [0, 0, 0]);
    await toWaiting(); chars.delete(ME); fishing.stop(ME);
    pos.set(YOU, [0, 0, 0]); await use(YOU);
    assert.equal(fishing._turns.size, 1);
  });

  it('gives junk of the leveled list when the fish are gone', async () => {
    // The first fish ever always bites; this character has one already.
    rows = [{ base_id: 500 }];
    fishing.fishAt(7, SPOT).left = 0;
    await toWaiting(); await run(10700);
    assert.equal(fishing._turns.get(ME).phase, 'hooked');
    E(); await run(3000);
    assert.equal(given[0].baseId, 601);
    assert.equal(reports[0].amount, fishing.JUNK_EXP);
  });

  it('a failed delivery gives nothing and says so', async () => {
    giveOk = false;
    await toHook(); E(); await run(3000);
    assert.equal(reports.length, 0);
    assert.match(last(), /could not be added/);
    assert.equal(fishing._turns.size, 0);
  });

  it('fish come back at six, and dawn adds some once', () => {
    let hour = 5;
    fishing.configure({ mp: () => null, hour: () => hour, now: () => now, random: () => 0 });
    const f = fishing.fishAt(1, 2);
    assert.equal(f.left, 5);
    f.left = 1; now += 1799000;
    assert.equal(fishing.fishAt(1, 2).left, 1);
    now += 1000; hour = 6;
    assert.equal(fishing.fishAt(1, 2).left, 7);
    assert.equal(fishing.fishAt(1, 2).left, 7);
  });
});

describe('fishing in the client', () => {
  function client() {
    const log = []; const refs = new Map(); let nextId = 0xff000800;
    const make = (name, extra = {}) => {
      nextId += 1; const id = nextId;
      const o = { name, id, getFormID: () => id, is3DLoaded: () => true, setAngle() {}, setAnimationVariableFloat: (v, x) => log.push(`${v}=${x}`), playAnimation: (e) => log.push(e),
        disableNoWait: () => {}, delete: () => { refs.delete(id); log.push(`gone ${name}`); }, blockActivation() {}, setMotionType: () => Promise.resolve(), moveToNode: (m, n) => { log.push(`node ${n}`); return Promise.resolve(); }, enableNoWait: () => log.push(`shown ${name}`), ...extra };
      refs.set(id, o); return o;
    };
    const marker = { getParentCell: () => ({ isAttached: () => true }), placeAtMe: (f) => make(f.name) };
    const player = { isWeaponDrawn: () => true, sheatheWeapon: () => log.push('sheathe'), getPositionX: () => st.at[0], getPositionY: () => st.at[1], getAngleZ: () => st.at[3], 
      setPosition: (...p) => { log.push(`at ${p}`); st.moving = p; }, setAngle: (x, y, z) => { st.at[3] = z; st.moving = null; } };
    const st = { move: true, camera: 9, at: [90, 80, 0, 200], ignored: 0, moving: null };
    // The game moves a player between frames, and forgets it when they are turned in the same one
    const land = () => { if (st.moving && st.ignored > 0) st.ignored -= 1; else if (st.moving) st.at = [...st.moving, st.at[3]]; st.moving = null; };
    const imod = { applyCrossFade() {}, popTo() {}, apply() {}, remove() {} };
    const sp = {
      storage: {}, on: (n, fn) => { st.press = fn; },
      Game: { getFormFromFile: (id) => ({ name: id.toString(16) }), getFormEx: (id) => refs.get(id) || null, getPlayer: () => player, getCameraState: () => st.camera,
        isMovementControlsEnabled: () => st.move, disablePlayerControls: () => { st.move = false; }, enablePlayerControls: () => { st.move = true; },
        forceFirstPerson: () => { st.camera = 0; }, forceThirdPerson: () => { st.camera = 9; }, shakeController() {}, getCurrentCrosshairRef: () => st.cross || null },
      ObjectReference: { from: (x) => (x && x.name === '14aee5' ? marker : x) }, Sound: { from: () => ({ play() {} }) },
      ImageSpaceModifier: { from: () => imod, removeCrossFade() {} }, Ui: { isTextInputEnabled: () => false, isMenuOpen: () => false }
    };
    const ctx = { sp, state: {}, value: undefined, sent: [], sendEvent: (e) => ctx.sent.push(e) };
    const frame = new Function('ctx', fishing.UPDATE_OWNER_SNIPPET);
    new Function('ctx', fishing.SOURCE_SNIPPET)(ctx);
    return { ctx, st, log, refs, frame: () => { land(); frame(ctx); } };
  }
  let real; let clock;
  beforeEach(() => { real = Date.now; clock = 1e6; Date.now = () => clock; });
  afterEach(() => { Date.now = real; });
  const go = (c, ms) => { for (let t = 0; t < ms; t += 20) { clock += 20; c.frame(); } };
  const start = { op: 'start', spot: 5, marker: 0x14aee5, pos: [1, 2, 3], rot: [0, 0, 90], rod: 0xb82 };

  it('seats the player, plays the whole catch, and cleans up', () => {
    const c = client(); const items = []; let n = 0;
    const send = (o) => { items.push({ n: ++n, spot: 5, me: 1, ...o }); c.ctx.value = { items: [...items] }; };
    c.frame();
    send(start); go(c, 2100);
    assert.equal(c.st.move, false); assert.equal(c.st.camera, 0);
    assert.ok(c.log.includes('at 1,2,3') && c.log.includes('sheathe'));
    send({ op: 'anim', ev: 'Cast', pop: 3 }); go(c, 100);
    send({ op: 'tug', ev: 'BiteFish', bite: 3 }); go(c, 200);
    assert.deepEqual(c.log.slice(-4), ['iFishPopulation=3', 'Cast', 'iFishBite=3', 'Nibble']);
    go(c, 300); assert.equal(c.log[c.log.length - 1], 'BiteFish');
    c.st.press({ isDown: true, userEventName: 'Activate' });
    assert.deepEqual(c.ctx.sent, [{ spot: 5 }]);
    send({ op: 'show', item: [0x89b, 'x.esm'], node: 'SuccessNodeFish' }); go(c, 500);
    assert.ok(c.log.includes('node SuccessNodeFish') && c.log.includes('shown 89b'));
    send({ op: 'end', againMs: 15000 }); go(c, 100);
    assert.equal(c.refs.size, 0); assert.equal(c.st.move, true); assert.equal(c.st.camera, 9);
    c.st.cross = {}; c.st.press({ isDown: true, userEventName: 'Activate' }); assert.equal(c.ctx.sent.length, 1);
    c.st.cross = null; c.st.press({ isDown: true, userEventName: 'Activate' }); assert.equal(c.ctx.sent.length, 2);
    clock += 15001; c.st.press({ isDown: true, userEventName: 'Activate' }); assert.equal(c.ctx.sent.length, 2);
  });

  it('is moved again when the game ignored the move onto the mark, and left alone once there', () => {
    const c = client(); c.st.ignored = 1;
    c.ctx.value = { items: [{ n: 1, me: 1, ...start }] }; go(c, 4000);
    assert.deepEqual(c.st.at, [1, 2, 3, 90]);
    assert.equal(c.log.filter((l) => l === 'at 1,2,3').length, 2);
    assert.equal(c.ctx.state.obFish.me.step, 3);
  });

  it('others only see the rod', () => {
    const c = client();
    c.ctx.value = { items: [{ n: 1, ...start }] }; go(c, 2000);
    assert.equal(c.refs.size, 1); assert.equal(c.st.move, true); assert.equal(c.st.camera, 9);
    assert.equal(c.ctx.sp.storage.obFishing, undefined);
  });

  it('never leaves a player held when the server goes quiet, nor frees one held by something else', () => {
    const c = client();
    c.ctx.value = { items: [{ n: 1, me: 1, ...start }] }; go(c, 2000);
    assert.equal(c.st.move, false);
    clock += 41000; c.frame();
    assert.equal(c.st.move, true); assert.equal(c.refs.size, 0);
    const d = client(); d.st.move = false;
    d.ctx.value = { items: [{ n: 1, me: 1, ...start }] }; go(d, 2000);
    d.ctx.value = { items: [{ n: 2, spot: 5, me: 1, op: 'end' }] }; go(d, 100);
    assert.equal(d.st.move, false);
  });

  it('a downed player stays held', () => {
    const c = client();
    c.ctx.value = { items: [{ n: 1, me: 1, ...start }] }; go(c, 2000);
    c.ctx.value = { items: [{ n: 2, spot: 5, me: 1, op: 'end', held: 1 }] }; go(c, 100);
    assert.equal(c.st.move, false);
  });
});
