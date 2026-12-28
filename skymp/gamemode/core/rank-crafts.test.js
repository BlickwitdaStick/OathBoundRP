'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crafts = require('./rank-crafts');

const has = (...pairs) => (orgId) => { const p = pairs.find(([o]) => o === orgId); return p ? { key: p[1] } : null; };

describe('what ranks may make', () => {
  beforeEach(() => crafts.setRows([
    { item_desc: '12eb7:Skyrim.esm', org_id: 'whiterun', rank_key: 'smith' },
    { item_desc: '12eb7:Skyrim.esm', org_id: 'companions', rank_key: 'leader' },
    { item_desc: '800:Skyrim.esm', org_id: 'whiterun', rank_key: 'smith' }
  ]));

  it('a piece set for no rank is open to everyone', () => {
    assert.equal(crafts.canMake('999:Skyrim.esm', has()), true);
  });

  it('a piece set for ranks is made by those ranks only, in any of their places', () => {
    assert.equal(crafts.canMake('12eb7:Skyrim.esm', has()), false);
    assert.equal(crafts.canMake('12eb7:Skyrim.esm', has(['whiterun', 'smith'])), true);
    assert.equal(crafts.canMake('12eb7:Skyrim.esm', has(['companions', 'leader'])), true);
    assert.equal(crafts.canMake('12eb7:Skyrim.esm', has(['whiterun', 'jarl'])), false, 'a higher rank does not make it by itself');
    assert.equal(crafts.canMake('800:Skyrim.esm', has(['companions', 'leader'])), false);
  });

  it('knows what opens up when a rank goes', () => {
    assert.equal(crafts.onlyFor((r) => r.orgId === 'whiterun').length, 1);
    assert.equal(crafts.craftsOf('whiterun', 'smith').length, 2);
  });
});
