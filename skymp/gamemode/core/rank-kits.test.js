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

describe('rank perks', () => {
  beforeEach(() => {
    rankKits.setData({
      stones: {
        whiterun: {
          signature: { from: 'guard', perks: ['BlockRunner'] },
          ranks: {
            citizen: { track: null, perks: [] },
            recruit: { track: 'military', perks: ['ShieldWall00'] },
            guard: { track: 'military', perks: ['ShieldWall20'] },
            quartermaster: { track: 'civil', perks: ['Haggling00'] },
            captain: { track: 'military', perks: ['ShieldWall60'] }
          }
        }
      }
    });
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

  it('the shipped data file loads and holds perks only', () => {
    const n = rankKits.load();
    assert.ok(n > 20, `${n} organizations`);
    const data = JSON.parse(fs.readFileSync(rankKits.DATA_FILE, 'utf8'));
    assert.equal(data.uniforms, undefined);
    for (const stone of Object.values(data.stones)) {
      for (const rank of Object.values(stone.ranks)) assert.deepEqual(Object.keys(rank).sort(), ['perks', 'track']);
    }
    assert.ok(rankKits.allPerkEditorIds().includes('ShieldWall00'));
  });
});
