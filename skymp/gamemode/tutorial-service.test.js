'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const tutorial = require('./tutorial-service');
const HALL = require('./data/tutorial-hall.json');

const PLAYER = 0xff000010;
const OTHER = 0xff000011;
const id = (desc) => parseInt(desc.split(':')[0], 16) + 0x05000000;

function setup({ closed = ['markarth', 'riften', 'morthal', 'dawnstar', 'winterhold', 'bruma', 'raven_rock'], cellType = 'CELL' } = {}) {
  const t = { queries: [], notes: [], choices: [], sets: [], subscribed: null, locs: new Map(), closed: new Set(closed), logs: [], props: [] };
  const fakeMp = {
    getIdFromDesc: (desc) => id(desc),
    lookupEspmRecordById: (formId) => (formId === id(HALL.cell) ? { record: { type: cellType, editorId: 'OBTutorialHall' } } : null),
    makeProperty: (name, opts) => t.props.push([name, opts]),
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
const portal = (hold) => HALL.portals.find((p) => p.hold === hold);
const atPortal = (hold = 'whiterun') => inHall(portal(hold).center[0], portal(hold).center[1], portal(hold).center[2] + 10);
const newCharacter = (extra = {}) => ({ id: 7, cell_id: '3c:Skyrim.esm', pos_x: 18313, pos_y: -10665, pos_z: -4570, angle_z: 11, tutorial_done: 0, tutorial_started_at: null, ...extra });

describe('Hall of Order data', () => {
  it('has a station for every topic but the altar, and eleven portals that each have an arrival', () => {
    const keys = tutorial.TOPICS.map((t) => t.key);
    assert.deepStrictEqual(HALL.stations.map((s) => s.key), keys.filter((k) => k !== 'altar'));
    for (const s of HALL.stations) assert.match(s.ref, /^[0-9a-f]+:Oathbound_Core\.esp$/);
    assert.match(HALL.cell, /^[0-9a-f]+:Oathbound_Core\.esp$/);
    setup();
    assert.strictEqual(HALL.portals.length, 11);
    assert.strictEqual(new Set(HALL.portals.map((p) => p.hold)).size, 11);
    for (const p of HALL.portals) assert.ok(tutorial.arrivalOf(p.hold), p.hold);
    assert.strictEqual(tutorial.arrivalOf('bruma').world, 'a764b:BSHeartland.esm');
    assert.strictEqual(tutorial.arrivalOf('raven_rock').world, '800:Dragonborn.esm');
    // Portals stand far enough apart that walking into one never reaches the next.
    for (const a of HALL.portals) for (const b of HALL.portals) {
      if (a !== b) assert.ok(Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) > a.radius + b.radius, `${a.hold}/${b.hold}`);
    }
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

  describe('portals', () => {
    it('knows which places are open', () => {
      assert.deepStrictEqual(tutorial.openHolds().map((h) => h.id), ['solitude', 'falkreath', 'whiterun', 'windhelm']);
    });

    it('asks to travel when a player walks into an open portal, once until they step away', () => {
      t.locs.set(PLAYER, atPortal('whiterun'));
      tutorial.tick();
      tutorial.tick();
      assert.strictEqual(t.choices.length, 1);
      const [, p] = t.choices[0];
      assert.strictEqual(p.title, 'Portal to Whiterun');
      assert.deepStrictEqual([p.acceptEvent, p.denyEvent, p.eventData.hold], ['tutorial:travel', 'tutorial:close', 'whiterun']);
      t.locs.set(PLAYER, inHall(0, 0));
      tutorial.tick();
      t.locs.set(PLAYER, atPortal('whiterun'));
      tutorial.tick();
      assert.strictEqual(t.choices.length, 2);
    });

    it('a closed place\'s portal is closed', () => {
      t.locs.set(PLAYER, atPortal('markarth'));
      tutorial.tick();
      assert.strictEqual(t.choices.length, 0);
      assert.match(t.notes.at(-1)[1], /portal to Markarth is closed/);
      assert.strictEqual(tutorial.showPortal(PLAYER, 'raven_rock'), false);
    });

    it('hides closed portals in the game of players in the hall, and follows staff opening one', () => {
      assert.strictEqual(t.props[0][0], tutorial.PROPERTY);
      t.locs.set(PLAYER, inHall(0, 0));
      tutorial.tick();
      const first = t.sets.filter(([, k]) => k === tutorial.PROPERTY);
      assert.strictEqual(first.length, 1);
      assert.strictEqual(first[0][2].off.length, 7);
      assert.ok(first[0][2].off.includes(id(portal('bruma').ref)));
      assert.ok(first[0][2].on.includes(id(portal('whiterun').ref)));
      tutorial.tick();
      assert.strictEqual(t.sets.filter(([, k]) => k === tutorial.PROPERTY).length, 1, 'nothing changed: nothing sent');
      t.closed.delete('bruma');
      tutorial.tick();
      const last = t.sets.filter(([, k]) => k === tutorial.PROPERTY).at(-1)[2];
      assert.strictEqual(last.off.length, 6);
      assert.ok(last.on.includes(id(portal('bruma').ref)));
      assert.ok(last.seq > first[0][2].seq);
    });

    it('travels to the portal\'s place and marks the character done', async () => {
      t.locs.set(PLAYER, atPortal('solitude'));
      assert.strictEqual(await tutorial.handleUiEvent(PLAYER, { type: 'tutorial:travel', data: { hold: 'solitude' } }), true);
      const loc = t.locs.get(PLAYER);
      const solitude = tutorial.arrivalOf('solitude');
      assert.strictEqual(loc.cellOrWorldDesc, solitude.world);
      assert.strictEqual(loc.pos[0], solitude.pos[0]);
      assert.ok(t.queries.some(([sql, p]) => /tutorial_done = 1/.test(sql) && p[0] === 7));
      assert.match(t.notes.at(-1)[1], /Welcome to Solitude/);
    });

    it('refuses a place that closed meanwhile, and travel from another portal', async () => {
      t.locs.set(PLAYER, atPortal('solitude'));
      t.closed.add('solitude');
      assert.strictEqual(await tutorial.travel(PLAYER, 'solitude'), false);
      assert.match(t.notes.at(-1)[1], /portal to Solitude closed/);
      t.locs.set(PLAYER, atPortal('whiterun'));
      assert.strictEqual(await tutorial.travel(PLAYER, 'windhelm'), false);
      assert.strictEqual(t.locs.get(PLAYER).cellOrWorldDesc, HALL.cell);
      assert.strictEqual(t.queries.length, 0);
    });

    it('refuses travel from outside the hall', async () => {
      t.locs.set(PLAYER, { cellOrWorldDesc: '3c:Skyrim.esm', pos: [0, 0, 0] });
      assert.strictEqual(await tutorial.travel(PLAYER, 'whiterun'), false);
    });

    it('E on a portal asks the same', () => {
      t.locs.set(PLAYER, atPortal('windhelm'));
      assert.strictEqual(t.subscribed(id(portal('windhelm').ref), PLAYER), false);
      assert.strictEqual(t.choices.at(-1)[1].eventData.hold, 'windhelm');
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
