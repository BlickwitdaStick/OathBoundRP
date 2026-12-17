/**
 * core/emotes.js — the emote menu's animations (F4, ui/emote-panel.js)
 *
 * Every event is a Skyrim.esm IDLE animation event. The server plays it on
 * the player (Debug.SendAnimationEvent, like the downed pose), so the player
 * and everyone near see it. ui/emote-panel.js carries the same list; a test keeps
 * the two equal.
 */

'use strict';

const STOP = 'IdleForceDefaultState';

const CATEGORIES = Object.freeze([
  Object.freeze({ name: 'Gestures', emotes: Object.freeze([
    ['Wave', 'IdleWave'],
    ['Salute', 'IdleSalute'],
    ['Applaud', 'IdleApplaud2'],
    ['Cheer', 'IdleApplaud4'],
    ['Slow clap', 'IdleApplaudSarcastic'],
    ['Laugh', 'IdleLaugh'],
    ['Nervous', 'IdleNervous'],
    ['Agitated', 'IdleCiceroAgitated'],
    ['Delighted', 'IdleCiceroHappy'],
    ['Point', 'IdlePointFar_01'],
    ['Point close', 'IdlePointClose'],
    ['Look far', 'IdleLookFar'],
    ['Wipe brow', 'IdleWipeBrow'],
    ['Examine', 'IdleExamine'],
    ['Scratch', 'idleScratch'],
    ['Surrender', 'IdleSurrender']
  ]) }),
  Object.freeze({ name: 'Rest', emotes: Object.freeze([
    ['Sit cross-legged', 'IdleSitCrossLeggedEnter'],
    ['Sit on a ledge', 'IdleSitLedgeEnter'],
    ['Kneel', 'IdleKneelingEnter'],
    ['Lie down', 'IdleLayDownEnter'],
    ['Lean on a table', 'IdleLeanTableEnter'],
    ['Lean on a counter', 'IdleCounterStart'],
    ['Bound, kneeling', 'IdleBoundKneesStart']
  ]) }),
  Object.freeze({ name: 'Prayer', emotes: Object.freeze([
    ['Pray', 'IdlePray'],
    ['Pray, crouched', 'IdlePrayCrouchedEnter'],
    ['Kneel for a blessing', 'IdleBlessingKneelEnter']
  ]) }),
  Object.freeze({ name: 'Activities', emotes: Object.freeze([
    ['Warm hands', 'IdleWarmHandsStanding'],
    ['Warm hands, crouched', 'IdleWarmHandsCrouched'],
    ['Rub arms', 'IdleWarmArms'],
    ['Study', 'IdleStudy'],
    ['Read a book', 'IdleBook_Read'],
    ['Read a note', 'IdleNoteRead'],
    ['Drink', 'IdleDrink'],
    ['Drink, standing', 'idleDrinkingStandingStart'],
    ['Eat, standing', 'idleEatingStandingStart'],
    ['Drink a potion', 'IdleDrinkPotion'],
    ['Search the ground', 'idlePickAtGround'],
    ['Hammer a wall', 'IdleHammerWallEnter']
  ]) }),
  Object.freeze({ name: 'Music and dance', emotes: Object.freeze([
    ['Play the lute', 'IdleLuteStart'],
    ['Play the drum', 'IdleDrumStart'],
    ['Play the flute', 'IdleFluteStart'],
    ['Dance', 'IdleCiceroDance1'],
    ['Dance, wild', 'IdleCiceroDance2'],
    ['Dance, jig', 'IdleCiceroDance3']
  ]) })
]);

const EVENTS = Object.freeze([STOP, ...CATEGORIES.flatMap((c) => c.emotes.map((e) => e[1]))]);

/** One emote per player per this long (a held click cannot spam the sync). */
const MIN_GAP_MS = 400;
const _lastPlay = new Map();

/**
 * ui-event-router handler for 'emote:*'. deps: { play(actorId, event),
 * isDowned(actorId), now() }.
 */
function createUiHandler(deps) {
  return async function handleUiEvent(actorId, event) {
    const type = event && event.type;
    if (type === 'emote:close') return true;
    if (type !== 'emote:play') return false;
    const ev = event.data && event.data.event;
    if (typeof ev !== 'string' || !EVENTS.includes(ev)) return false;
    if (deps.isDowned && deps.isDowned(actorId)) return false;
    const now = deps.now ? deps.now() : Date.now();
    if (now - (_lastPlay.get(actorId) || 0) < MIN_GAP_MS) return false;
    _lastPlay.set(actorId, now);
    deps.play(actorId, ev);
    return true;
  };
}

module.exports = { STOP, CATEGORIES, EVENTS, MIN_GAP_MS, createUiHandler };
