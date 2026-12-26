'use strict';

/**
 * core/enchanting-rules.js — what a visit to the enchanting table may change
 *
 * The client says what the player had before and has after the menu; here it is
 * checked against the server's own inventory. An enchantment a player made is
 * kept on the item as text (skymp-src: skymp5-client/src/sync/playerEnchantment.ts):
 *   w;<effect>:<magnitude>:<area>:<duration>:<cost>:<conditions>,<effect>...
 */

/** Skill, perks, gem and potions together stay under this. */
const STRONGEST = 5;
const MAX_ENTRIES = 64;
const MAX_NAME = 64;
/** Charge a soul gives: none, petty, lesser, common, greater, grand. */
const SOUL_CHARGE = Object.freeze([0, 250, 500, 1000, 2000, 3000]);
const TEXT = /^[wa];[0-9a-f]{1,8}(?::\d+(?:\.\d+)?){4}:[01](?:,[0-9a-f]{1,8}(?::\d+(?:\.\d+)?){4}:[01]){0,31}$/;

function parse(text) {
  if (typeof text !== 'string' || text.length > 1500 || !TEXT.test(text)) return null;
  return {
    weapon: text[0] === 'w',
    effects: text.slice(2).split(',').map((part) => {
      const f = part.split(':');
      return { id: parseInt(f[0], 16), magnitude: Number(f[1]), area: Number(f[2]), duration: Number(f[3]), cost: Number(f[4]), conditions: f[5] };
    })
  };
}

const format = (e) => `${e.weapon ? 'w' : 'a'};${e.effects.map((x) => [x.id.toString(16), x.magnitude, x.area, x.duration, x.cost, x.conditions].join(':')).join(',')}`;

/**
 * The enchantment as it may be made from what the character knows: at most two
 * of the known ones on an item, none stronger than anyone can make them.
 * @param {{weapon: boolean, effects: {id: number, magnitude: number, area: number, duration: number}[]}[]} known
 * @returns {string|null}
 */
function allowed(text, known) {
  const made = parse(text);
  if (!made) return null;
  const usable = known.filter((k) => k.weapon === made.weapon && k.effects.some((e) => made.effects.some((x) => x.id === e.id)));
  const covers = (a, b) => made.effects.every((x) => a.effects.some((e) => e.id === x.id) || b.effects.some((e) => e.id === x.id));
  if (!usable.some((a) => usable.some((b) => covers(a, b)))) return null;
  let changed = false;
  for (const x of made.effects) {
    const from = usable.flatMap((k) => k.effects).filter((e) => e.id === x.id);
    for (const [key, times] of [['magnitude', STRONGEST], ['duration', STRONGEST], ['area', 1]]) {
      const most = Math.round(Math.max(...from.map((e) => e[key])) * times * 100) / 100;
      if (x[key] > most) { x[key] = most; changed = true; }
    }
  }
  return changed ? format(made) : text;
}

const health = (e) => Math.round((Number(e.health) || 1) * 10);

function cleanName(name, formName) {
  if (typeof name !== 'string') return null;
  // "Iron Sword (Fine)": the game adds the end itself
  const s = name.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/ \([^()]*\)$/, '').trim().slice(0, MAX_NAME);
  return s && s !== formName ? s : null;
}

const isList = (x) => Array.isArray(x) && x.length <= MAX_ENTRIES
  && x.every((e) => e && Number.isInteger(e.baseId) && e.baseId > 0 && Number.isInteger(e.count) && e.count > 0 && e.count <= 1000);

/**
 * @param {object[]} entries the server's inventory
 * @param {{removed: object[], added: object[]}} report
 * @param {{
 *   item: (baseId: number) => ({type: string, enchantment: number, soul: number, name: string}|null),
 *   enchantment: (id: number) => ({base: number, weapon: boolean, effects: object[]}|null),
 *   known: Set<number>
 * }} world  ids are of base enchantments
 * @returns {{ok: true, entries: object[], learned: number[], made: object[]} | {ok: false, why: string}}
 */
function settle(entries, report, world) {
  const no = (why) => ({ ok: false, why });
  if (!report || !isList(report.removed) || !isList(report.added)) return no('bad report');
  const inv = entries.map((e) => ({ ...e }));

  const take = (match) => {
    const found = inv.filter((e) => e.count > 0 && !e.worn && !e.wornLeft && match(e))
      .sort((a, b) => (b.condition ?? 1000) - (a.condition ?? 1000))[0];
    if (!found) return null;
    found.count--;
    return { ...found, count: 1 };
  };

  const plain = [];
  const gems = [];
  const learned = [];
  for (const r of report.removed) {
    const it = world.item(r.baseId);
    if (!it) return no('unknown item');
    for (let i = 0; i < r.count; i++) {
      if (it.type === 'SLGM') {
        const gem = take((e) => e.baseId === r.baseId && (e.soul || 0) === (r.soul || 0));
        const soul = gem ? gem.soul || it.soul : 0;
        if (!soul) return no('no filled soul gem');
        gems.push({ gem, soul });
        continue;
      }
      if ((it.type !== 'WEAP' && it.type !== 'ARMO') || r.enchantment) return no('this item is not used at the table');
      const taken = take((e) => e.baseId === r.baseId && health(e) === health(r) && !e.enchantment && (e.enchantmentId || 0) === (r.enchantmentId || 0));
      if (!taken) return no('the item is not in the inventory');
      const id = taken.enchantmentId || it.enchantment;
      if (!id) { plain.push(taken); continue; }
      const ench = world.enchantment(id);
      if (!ench) return no('unknown enchantment');
      learned.push(ench.base);
    }
  }

  const known = [...new Set([...world.known, ...learned])].map((id) => world.enchantment(id)).filter(Boolean);
  const made = [];
  let used = 0;
  for (const a of report.added) {
    const it = world.item(a.baseId);
    if (!it) return no('unknown item');
    for (let i = 0; i < a.count; i++) {
      if (it.type === 'SLGM' && !a.soul && !it.soul) {
        // A star that is empty now
        const at = gems.findIndex((g) => g.gem && g.gem.baseId === a.baseId);
        if (at < 0) return no('a soul gem from nowhere');
        const { soul, ...empty } = gems[at].gem;
        gems[at].gem = null;
        inv.push(empty);
        continue;
      }
      const at = plain.findIndex((p) => p.baseId === a.baseId && health(p) === health(a));
      if (at < 0) return no('an item from nowhere');
      const text = allowed(a.enchantment, known);
      if (!text || (text[0] === 'w') !== (it.type === 'WEAP')) return no('not an enchantment this character knows');
      if (++used > gems.length) return no('no soul gem was used');
      const [item] = plain.splice(at, 1);
      const most = Math.max(...gems.map((g) => SOUL_CHARGE[g.soul] || 0));
      const result = { ...item, enchantment: text, maxCharge: Math.min(Math.max(Number(a.maxCharge) || 0, 0), most) };
      delete result.enchantmentId;
      const name = cleanName(a.name, it.name);
      if (name) result.name = name;
      inv.push(result);
      made.push(result);
    }
  }
  if (plain.length) return no('an item is missing');
  return { ok: true, entries: inv.filter((e) => e.count > 0), learned: [...new Set(learned)].filter((id) => !world.known.has(id)), made };
}

module.exports = { STRONGEST, SOUL_CHARGE, parse, allowed, cleanName, settle };
