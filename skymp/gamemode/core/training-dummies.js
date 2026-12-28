'use strict';

/**
 * Training dummies are objects without a name, so the game knows them by
 * their record. DUMMY_CHECK is client code: isDummy(ref).
 */

const SKYRIM = Object.freeze([
  0xaaa35, 0xaaa36, 0xaaa37, // PracticeDummy01-03
  0xdb894, 0x72e9f, 0xdb895  // CombatDummy01-03
]);
const OTHERS = Object.freeze([[0x5d0f6, 'WindhelmSSE.esp']]); // PracticeDummy02WHSnow

const DUMMY_CHECK = `
  var obDummies = null;
  var isDummy = function (ref) {
    try {
      if (!obDummies) {
        obDummies = ${JSON.stringify(SKYRIM)};
        ${JSON.stringify(OTHERS)}.forEach(function (o) {
          var f = ctx.sp.Game.getFormFromFile(o[0], o[1]);
          if (f) obDummies.push(f.getFormID());
        });
      }
      var base = ref.getBaseObject();
      return !!base && obDummies.indexOf(base.getFormID()) !== -1;
    } catch (err) { return false; }
  };
`;

module.exports = { SKYRIM, OTHERS, DUMMY_CHECK };
