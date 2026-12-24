'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { parseRpName, UNNAMED_LAST_NAME } = require('./commands');

describe('/rpname: naming a character', () => {
  it('takes one name with any number of words and capitalises the first letter', () => {
    assert.deepEqual(parseRpName("j'zargo"), { name: "J'zargo" });
    assert.deepEqual(parseRpName('Walks In Shadows'), { name: 'Walks In Shadows' });
    assert.deepEqual(parseRpName("Ysolda O'Brien"), { name: "Ysolda O'Brien" });
  });

  it('refuses nothing, digits, symbols and the placeholder name', () => {
    assert.ok(parseRpName('').error);
    assert.ok(parseRpName('Hrolf2 Stone').error);
    assert.ok(parseRpName('<b> Stone').error);
    assert.ok(parseRpName(`Hrolf ${UNNAMED_LAST_NAME.toLowerCase()}`).error);
  });
});
