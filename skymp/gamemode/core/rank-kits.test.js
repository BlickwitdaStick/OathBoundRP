'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const rankKits = require('./rank-kits');

const LADDER = [
  { key: 'citizen', position: 20 },
  { key: 'recruit', position: 30 },
  { key: 'guard', position: 40 },
  { key: 'quartermaster', position: 45 },
  { key: 'captain', position: 55 },
  { key: 'jarl', position: 100 }
];
const at = (key) => LADDER.find((r) => r.key === key);

describe('rank kits', () => {
  beforeEach(() => {
    rankKits.setData({
      stones: {
        whiterun: {
          signature: { from: 'guard', perks: ['BlockRunner'] },
          ranks: {
            citizen: { track: null, perks: [], kits: { clothes: ['5384:Cloaks.esp'] } },
            recruit: { track: 'military', perks: ['ShieldWall00'], kits: { light: ['a:Skyrim.esm'], heavy: ['b:Skyrim.esm'] } },
            guard: { track: 'military', perks: ['ShieldWall20'], kits: { light: ['c:Skyrim.esm'], heavy: ['d:Skyrim.esm'] } },
            quartermaster: { track: 'civil', perks: ['Haggling00'], kits: { light: ['e:Skyrim.esm'] } },
            captain: { track: 'military', perks: ['ShieldWall60'], kits: { heavy: ['f:Skyrim.esm'] } }
          }
        }
      },
      uniforms: { 'c:Skyrim.esm': [['whiterun', 'guard']], '0005384:CLOAKS.ESP': [['whiterun', 'citizen']] }
    });
  });

  it('offers the styles a rank has, in order', () => {
    assert.deepEqual(rankKits.stylesOf('whiterun', 'recruit'), ['light', 'heavy']);
    assert.deepEqual(rankKits.stylesOf('whiterun', 'captain'), ['heavy']);
    assert.deepEqual(rankKits.stylesOf('whiterun', 'jarl'), []);
    assert.deepEqual(rankKits.stylesOf('nowhere', 'guard'), []);
  });

  it('a captain gets the military perks below them, not the civil ones, and the signature', () => {
    const perks = rankKits.perksFor([{ org: { id: 'whiterun' }, rank: at('captain') }], () => LADDER);
    assert.deepEqual(perks.sort(), ['BlockRunner', 'ShieldWall00', 'ShieldWall20', 'ShieldWall60']);
  });

  it('a recruit is below the signature rank', () => {
    assert.deepEqual(rankKits.perksFor([{ org: { id: 'whiterun' }, rank: at('recruit') }], () => LADDER), ['ShieldWall00']);
  });

  it('a quartermaster keeps their own perks and the signature, not the military track', () => {
    const perks = rankKits.perksFor([{ org: { id: 'whiterun' }, rank: at('quartermaster') }], () => LADDER);
    assert.deepEqual(perks.sort(), ['BlockRunner', 'Haggling00']);
  });

  it('uniforms: the rank or higher may wear them; desc case and padding do not matter', () => {
    const findRank = (o, k) => (o === 'whiterun' ? at(k) || null : null);
    const as = (key) => () => (key ? at(key) : null);
    assert.equal(rankKits.canWear('c:Skyrim.esm', as('guard'), findRank).ok, true);
    assert.equal(rankKits.canWear('c:Skyrim.esm', as('captain'), findRank).ok, true);
    assert.deepEqual(rankKits.canWear('c:Skyrim.esm', as('recruit'), findRank), { ok: false, orgIds: ['whiterun'] });
    assert.equal(rankKits.canWear('5384:cloaks.esp', as(null), findRank).ok, false);
    assert.equal(rankKits.canWear('zz:Skyrim.esm', as(null), findRank).ok, true, 'not a uniform');
    assert.equal(rankKits.canWear('c:Skyrim.esm', as(null), () => null).ok, true, 'a rank the organization dropped frees the piece');
  });

  it("issued kit items skip the tier only at the kit's rank or above", () => {
    const findRank = (o, k) => (o === 'whiterun' ? at(k) || null : null);
    assert.equal(rankKits.issuedTo('f:Skyrim.esm', () => at('guard'), findRank), false);
    assert.equal(rankKits.issuedTo('f:Skyrim.esm', () => at('captain'), findRank), true);
    assert.equal(rankKits.issuedTo('b:Skyrim.esm', () => at('captain'), findRank), true, "a recruit's kit worn by a captain");
  });

  it('the shipped data file loads and every kit item is a formId:Plugin desc', () => {
    const n = rankKits.load();
    assert.ok(n > 20, `${n} organizations`);
    const data = JSON.parse(fs.readFileSync(rankKits.DATA_FILE, 'utf8'));
    for (const [orgId, stone] of Object.entries(data.stones)) {
      for (const [key, rank] of Object.entries(stone.ranks)) {
        for (const list of Object.values(rank.kits)) {
          for (const d of list) assert.ok(rankKits.normalizeDesc(d), `${orgId}.${key}: ${d}`);
        }
      }
    }
    assert.ok(rankKits.stylesOf('morthal', 'guard').includes('heavy'));
    assert.ok(rankKits.stylesOf('morthal', 'guard').includes('light'));
    assert.ok(rankKits.allPerkEditorIds().includes('ShieldWall00'));
  });
});
