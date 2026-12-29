'use strict';

/**
 * core/blank-potions.js — the blank potions of Oathbound_Misc.esp
 *
 * Made by tools/crafting/build-blank-potions.js, filled by mixing-service.js.
 * Players own them: never move a range, only make it longer.
 */

module.exports = Object.freeze({
  PLUGIN: 'Oathbound_Misc.esp',
  PREFIX: 'OBMixed_',
  POTIONS: Object.freeze({ first: 0x20000, count: 3000 }),
  POISONS: Object.freeze({ first: 0x30000, count: 1500 })
});
