'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const tutorial = require('./tutorial-service');
const HALL = require('./data/tutorial-hall.json');

const PLAYER = 0xff000010;
const OTHER = 0xff000011;
const id = (desc) => parseInt(desc.split(':')[0], 16) + 0x05000000;

function setup({ closed = ['markarth', 'riften', 'morthal', 'dawnstar', 'winterhold'], cellType = 'CELL' } = {}) {
  const t = { queries: [], notes: [], choices: [], sets: [], subscribed: null, locs: new Map(), closed: new Set(closed), logs: [] };
  const fakeMp = {
    getIdFromDesc: (desc) => id(desc),
    lookupEspmRecordById: (formId) => (formId === id(HALL.cell) ? { record: { type: cellType, editorId: 'OBTutorialHall' } } : null),
    get: (actorId, key) => (key === 'locationalData' ? t.locs.get(actorId) || null : null),
    set: (actorId, key, value) => {
      t.sets.push([actorId, key, value]);
      if (key === 'locationalData') t.locs.set(actorId, value);
    }
  };
  tutorial._setDeps({
    db: { query: async (sql, params) => { t.queries.push([sql, params]); return { affectedRows: 1 }; } },
    mp: () => fakeMp,
    isClosed: (hold) => t.closed.has(hold),
    holdNames: () => ({ whiterun: 'Whiterun', solitude: 'Solitude', windhelm: 'Windhelm', falkreath: 'Falkreath' }),
    activeActors: () => [...t.locs.keys()],
    activeCharacter: (actorId) => ({ [PLAYER]: { characterId: 7 }, [OTHER]: { characterId: 8 } }[actorId] || null),
    notify: (actorId, text) => t.notes.push([actorId, text]),
    sendChoice: (actorId, payload) => t.choices.push([actorId, payload]),
    subscribe: (name, fn) => { t.subscribed = fn; },
    unsubscribe: () => { t.subscribed = null; },
    onCharacterRemoved: () => {},
    setInterval: () => null,
    clearInterval: () => {},
    logger: { log: (...a) => t.logs.push(a.join(' ')), error: (...a) => t.logs.push(a.join(' ')) }
  });
  return t;
}

const inHall = (x, y, z = 10) => ({ cellOrWorldDesc: HALL.cell, pos: [x, y, z], rot: [0, 0, 0] });
const atPortal = () => inHall(HALL.portal.center[0], HALL.portal.center[1], HALL.portal.center[2] + 10);
const newCharacter = (extra = {}) => ({ id: 7, cell_id: '3c:Skyrim.esm', pos_x: 18313, pos_y: -10665, pos_z: -4570, angle_z: 11, tutorial_done: 0, tutorial_started_at: null, ...extra });

describe('Hall of Order data', () => {
  it('has a station for every topic but the altar, and an arrival for every hold', () => {
    const keys = tutorial.TOPICS.map((t) => t.key);
    assert.deepStrictEqual(HALL.stations.map((s) => s.key), keys.filter((k) => k !== 'altar'));
    for (const s of HALL.stations) assert.match(s.ref, /^[0-9a-f]+:Oathbound_Core\.esp$/);
    assert.match(HALL.cell, /^[0-9a-f]+:Oathbound_Core\.esp$/);
    setup();
    for (const hold of tutorial.HOLD_ORDER) assert.ok(tutorial.arrivalOf(hold), hold);
  });

  it('keeps every topic short', () => {
    for (const t of tutorial.TOPICS) assert.ok(t.text.length <= 320, `${t.key}: ${t.text.length}`);
  });
});

describe('tutorial-service', () => {
  let t;
  beforeEach(() => { t = setup(); assert.ok(tutorial.initialize()); });
  afterEach(() => tutorial._resetForTest());

  describe('first login', () => {
    it('sends a new character to the hall once', async () => {
      const c = await tutorial.prepareLogin(newCharacter());
      assert.strictEqual(c.cell_id, HALL.cell);
      assert.deepStrictEqual([c.pos_x, c.pos_y, c.pos_z], HALL.spawn.pos);
      assert.ok(c.tutorial_started_at);
      assert.strictEqual(t.queries.length, 1);
      assert.match(t.queries[0][0], /tutorial_started_at = NOW\(\).*WHERE id = \? AND tutorial_started_at IS NULL/s);
      // The same character again (enterWorld after the select screen): no second move.
      const again = await tutorial.prepareLogin(c);
      assert.strictEqual(again, c);
      assert.strictEqual(t.queries.length, 1);
    });

    it('leaves old characters and a database without v69 alone', async () => {
      const done = newCharacter({ tutorial_done: 1 });
      assert.strictEqual(await tutorial.prepareLogin(done), done);
      const old = newCharacter();
      delete old.tutorial_done;
      assert.strictEqual(await tutorial.prepareLogin(old), old);
      assert.strictEqual(t.queries.length, 0);
    });

    it('marks done a character that left the hall another way', async () => {
      const moved = newCharacter({ tutorial_started_at: new Date(), cell_id: '3c:Skyrim.esm' });
      assert.strictEqual(await tutorial.prepareLogin(moved), moved);
      assert.match(t.queries[0][0], /tutorial_done = 1/);
      const stayed = newCharacter({ tutorial_started_at: new Date(), cell_id: HALL.cell.toUpperCase() });
      await tutorial.prepareLogin(stayed);
      assert.strictEqual(t.queries.length, 1);
    });

    it('does nothing when the server does not have the hall', async () => {
      tutorial._resetForTest();
      t = setup({ cellType: 'REFR' });
      assert.strictEqual(tutorial.initialize(), false);
      const c = newCharacter();
      assert.strictEqual(await tutorial.prepareLogin(c), c);
      assert.strictEqual(t.queries.length, 0);
    });
  });

  describe('portal', () => {
    it('lists only open holds, in order, one at a time', () => {
      assert.deepStrictEqual(tutorial.openHolds().map((h) => h.id), ['whiterun', 'solitude', 'windhelm', 'falkreath']);
      t.locs.set(PLAYER, atPortal());
      tutorial.showPortal(PLAYER, 0);
      const [, first] = t.choices.at(-1);
      assert.match(first.message, /Travel to Whiterun\?/);
      assert.strictEqual(first.denyLabel, 'Next: Solitude');
      assert.strictEqual(first.denyEvent, 'tutorial:portal');
      tutorial.showPortal(PLAYER, 3);
      assert.strictEqual(t.choices.at(-1)[1].denyLabel, 'Next: Whiterun');
    });

    it('offers Stay when one hold is open', () => {
      t.closed = new Set(tutorial.HOLD_ORDER.filter((h) => h !== 'whiterun'));
      tutorial.showPortal(PLAYER, 0);
      const [, p] = t.choices.at(-1);
      assert.strictEqual(p.denyLabel, 'Stay');
      assert.strictEqual(p.denyEvent, 'tutorial:close');
    });

    it('is closed when every hold is closed', () => {
      t.closed = new Set(tutorial.HOLD_ORDER);
      assert.strictEqual(tutorial.showPortal(PLAYER, 0), false);
      assert.strictEqual(t.choices.length, 0);
      assert.match(t.notes.at(-1)[1], /portal is closed/);
    });

    it('opens when a player walks in, once until they step away', () => {
      t.locs.set(PLAYER, atPortal());
      tutorial.tick();
      tutorial.tick();
      assert.strictEqual(t.choices.length, 1);
      t.locs.set(PLAYER, inHall(0, 0));
      tutorial.tick();
      t.locs.set(PLAYER, atPortal());
      tutorial.tick();
      assert.strictEqual(t.choices.length, 2);
    });

    it('travels to an open hold and marks the character done', async () => {
      t.locs.set(PLAYER, atPortal());
      assert.strictEqual(await tutorial.handleUiEvent(PLAYER, { type: 'tutorial:travel', data: { hold: 'solitude' } }), true);
      const loc = t.locs.get(PLAYER);
      const solitude = tutorial.arrivalOf('solitude');
      assert.strictEqual(loc.cellOrWorldDesc, solitude.world);
      assert.strictEqual(loc.pos[0], solitude.pos[0]);
      assert.ok(t.queries.some(([sql, p]) => /tutorial_done = 1/.test(sql) && p[0] === 7));
      assert.match(t.notes.at(-1)[1], /Welcome to Solitude/);
    });

    it('refuses a hold that closed meanwhile, and travel from afar', async () => {
      t.locs.set(PLAYER, atPortal());
      t.closed.add('solitude');
      assert.strictEqual(await tutorial.handleUiEvent(PLAYER, { type: 'tutorial:travel', data: { hold: 'solitude' } }), true);
      assert.strictEqual(t.locs.get(PLAYER).cellOrWorldDesc, HALL.cell);
      assert.match(t.notes.at(-1)[1], /Solitude is closed now/);
      t.locs.set(PLAYER, inHall(0, -1700));
      assert.strictEqual(await tutorial.travel(PLAYER, 'whiterun'), false);
      assert.strictEqual(t.locs.get(PLAYER).cellOrWorldDesc, HALL.cell);
      assert.strictEqual(t.queries.length, 0);
    });

    it('refuses travel from outside the hall', async () => {
      t.locs.set(PLAYER, { cellOrWorldDesc: '3c:Skyrim.esm', pos: [0, 0, 0] });
      assert.strictEqual(await tutorial.travel(PLAYER, 'whiterun'), false);
    });
  });

  describe('stations and the hall', () => {
    it('shows a station\'s text on E and goes on with Next', async () => {
      const station = HALL.stations.find((s) => s.key === 'voice');
      t.locs.set(PLAYER, inHall(0, 0));
      assert.strictEqual(t.subscribed(id(station.ref), PLAYER), false);
      const [, shown] = t.choices.at(-1);
      assert.strictEqual(shown.title, 'Voice and Keys');
      assert.strictEqual(shown.denyLabel, 'Next: Altar of Jyggalag');
      await tutorial.handleUiEvent(PLAYER, { type: 'tutorial:topic', data: shown.eventData });
      assert.strictEqual(t.choices.at(-1)[1].title, 'Altar of Jyggalag');
      await tutorial.handleUiEvent(PLAYER, { type: 'tutorial:close', data: {} });
      assert.deepStrictEqual(t.sets.at(-1), [PLAYER, 'browserFocused', false]);
      assert.strictEqual(t.subscribed(0x12345, PLAYER), undefined);
    });

    it('puts a falling player back at the start', () => {
      t.locs.set(PLAYER, inHall(300, 200, HALL.fallBelow - 50));
      tutorial.tick();
      assert.deepStrictEqual(t.locs.get(PLAYER).pos, HALL.spawn.pos);
    });

    it('marks done a character seen leaving the hall without the portal', () => {
      t.locs.set(OTHER, inHall(0, 0));
      tutorial.tick();
      t.locs.set(OTHER, { cellOrWorldDesc: '3c:Skyrim.esm', pos: [0, 0, 0] });
      tutorial.tick();
      assert.ok(t.queries.some(([sql, p]) => /tutorial_done = 1/.test(sql) && p[0] === 8));
    });
  });
});
