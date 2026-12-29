'use strict';

/**
 * core/mixing-rules.js — what a visit to the alchemy lab may change
 *
 * A potion mixed at the lab is a form of that one running game. The client says
 * what the mix does and which ingredients went; here it is checked against the
 * server's inventory and the ingredients' own effects. The potion the player
 * keeps is one of the blank ones in Oathbound_Misc.esp (mixing-service.js).
 */

/** Skill, perks and gear together stay under this times the ingredient's own effect. */
const STRONGEST = 40;
const MAX_ENTRIES = 64;
const MAX_EFFECTS = 8;

const count = (x) => Number.isInteger(x) && x > 0 && x <= 1000;
const amount = (x) => Number.isFinite(x) && x >= 0 && x <= 1e6;
const round = (x) => (x >= 1 ? Math.round(x) : Math.round(x * 100) / 100);

/**
 * The potion the player gets, or null when these ingredients cannot make it.
 * @param {{poison: boolean, gold: number, effects: number[][]}} mix  [effect, magnitude, area, duration, cost]
 * @param {{baseId: number, effects: {id: number, magnitude: number, area: number, duration: number}[]}[]} used
 */
function potionOf(mix, used) {
  if (!mix || !Array.isArray(mix.effects) || !mix.effects.length || mix.effects.length > MAX_EFFECTS) return null;
  const effects = [];
  for (const e of mix.effects) {
    if (!Array.isArray(e) || e.length !== 5 || !e.every(amount)) return null;
    const [id, magnitude, area, duration, cost] = e;
    // An effect works when two different ingredients share it.
    const from = used.map((u) => u.effects.find((x) => x.id === id)).filter(Boolean);
    if (from.length < 2 || effects.some((x) => x[0] === id)) return null;
    const most = (key) => Math.max(...from.map((x) => x[key]));
    effects.push([
      id,
      round(Math.min(magnitude, most('magnitude') * STRONGEST)),
      Math.min(Math.round(area), most('area')),
      Math.round(Math.min(duration, most('duration') * STRONGEST)),
      Math.round(cost)
    ]);
  }
  // The strongest first: it gives the potion its name.
  effects.sort((a, b) => b[4] - a[4] || a[0] - b[0]);
  return { poison: Boolean(mix.poison), gold: Math.min(Math.round(Number(mix.gold) || 0), 5000), effects };
}

/** The same for two potions that do the same, whatever they are worth. */
const keyOf = (p) => `${p.poison ? 'd' : 'p'};${p.effects.map((e) => e.slice(0, 4)).sort((a, b) => a[0] - b[0]).map((e) => e.join(':')).join(',')}`;

/**
 * @param {object[]} entries the server's inventory
 * @param {{removed: {baseId: number, count: number}[], made: {count: number}[]}} report
 * @param {(baseId: number) => {id: number, magnitude: number, area: number, duration: number}[]|null} effectsOf  null: not an ingredient
 * @returns {{ok: true, entries: object[], made: {count: number, potion: object}[]} | {ok: false, why: string}}
 */
function settle(entries, report, effectsOf) {
  const no = (why) => ({ ok: false, why });
  const isList = (x) => Array.isArray(x) && x.length <= MAX_ENTRIES && x.every((e) => e && count(e.count));
  if (!report || !isList(report.removed) || !isList(report.made)) return no('bad report');

  const inv = entries.map((e) => ({ ...e }));
  const used = [];
  let spent = 0;
  for (const r of report.removed) {
    const effects = effectsOf(r.baseId);
    if (!effects) return no('not an ingredient');
    let left = r.count;
    for (const e of inv) {
      if (e.baseId !== r.baseId || !left) continue;
      const n = Math.min(left, e.count);
      e.count -= n;
      left -= n;
    }
    if (left) return no('an ingredient is not in the inventory');
    used.push({ baseId: r.baseId, effects });
    spent += r.count;
  }

  // The game's list lets one ingredient be picked twice, which would give all it can do.
  if (report.made.length && new Set(used.map((u) => u.baseId)).size < 2) return { ok: false, why: 'one ingredient only', say: 'You need two different ingredients. You keep what you put in.' };

  const made = [];
  let potions = 0;
  for (const m of report.made) {
    const potion = potionOf(m, used);
    if (!potion) return no('these ingredients do not make that');
    potions += m.count;
    made.push({ count: m.count, potion });
  }
  if (potions * 2 > spent) return no('too few ingredients');
  return { ok: true, entries: inv.filter((e) => e.count > 0), made };
}

/** With no blank potion left: the closest one made before with the same effects, or null. */
function closest(potion, all) {
  const ids = (p) => p.effects.map((e) => e[0]).sort((a, b) => a - b).join();
  const want = new Map(potion.effects.map((e) => [e[0], e]));
  const far = (a, b) => Math.abs(Math.log((a + 1) / (b + 1)));
  let best = null;
  for (const [id, p] of all) {
    if (p.poison !== potion.poison || ids(p) !== ids(potion)) continue;
    const d = p.effects.reduce((n, e) => n + far(e[1], want.get(e[0])[1]) + far(e[3], want.get(e[0])[3]), 0);
    if (!best || d < best.d) best = { id, d };
  }
  return best && best.id;
}

module.exports = { STRONGEST, potionOf, keyOf, settle, closest };
