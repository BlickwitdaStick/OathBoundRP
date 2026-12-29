'use strict';

/**
 * Reads spells, their effects (scripts and settings included) and what an NPC
 * is (level, race keywords) from the plugins the server has loaded.
 */

const MGEF = Object.freeze({ ASSOC: 8, HIT_SHADER: 32, ARCHETYPE: 64, AV: 68 });
const MGEF_FLAG_HOSTILE = 0x1;
const MGEF_FLAG_DETRIMENTAL = 0x4;
const KEYWORDS = Object.freeze({
  UNDEAD: 0x13796, DAEDRA: 0x13797, DWARVEN: 0x1397a, DRAGON: 0x35d59, GHOST: 0xd205e, PERSON: 0x13794, CREATURE: 0x13795, ANIMAL: 0x13798, NO_REANIMATE: 0x6f6fb
});
const TEMPLATE_TRAITS = 0x01;
const TEMPLATE_STATS = 0x02;
const TEMPLATE_FACTIONS = 0x04;
const NPC_FLAG_LEVEL_FROM_PLAYER = 0x80;

function bytesOf(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Uint8Array.from(data);
  return null;
}
function view(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
function u16(b, o) { return b && b.length >= o + 2 ? view(b).getUint16(o, true) : 0; }
function u32(b, o) { return b && b.length >= o + 4 ? view(b).getUint32(o, true) : 0; }
function f32(b, o) { return b && b.length >= o + 4 ? view(b).getFloat32(o, true) : 0; }
function field(record, type) {
  const f = (record.fields || []).find((x) => x && x.type === type);
  return f ? bytesOf(f.data) : null;
}

/** The scripts of a record: { script name in lower case: { property: value } }. Object values are global ids. */
function parseScripts(vmad, toGlobal = (id) => id) {
  const out = {};
  if (!vmad || vmad.length < 6) return out;
  const v = view(vmad);
  let p = 0;
  const short = () => { p += 2; return v.getUint16(p - 2, true); };
  const text = () => { const n = short(); p += n; return Buffer.from(vmad.subarray(p - n, p)).toString('latin1'); };
  try {
    const version = short();
    const format = short();
    const count = short();
    const one = (type) => {
      switch (type) {
        case 1: { const id = v.getUint32(format === 1 ? p : p + 4, true); p += 8; return id ? toGlobal(id) : 0; }
        case 2: return text();
        case 3: p += 4; return v.getInt32(p - 4, true);
        case 4: p += 4; return v.getFloat32(p - 4, true);
        case 5: p += 1; return vmad[p - 1] !== 0;
        default: throw new Error(`property type ${type}`);
      }
    };
    for (let s = 0; s < count; s++) {
      const name = text().toLowerCase();
      if (version >= 4) p += 1;
      const props = {};
      const n = short();
      for (let i = 0; i < n; i++) {
        const prop = text();
        const type = vmad[p];
        p += version >= 4 ? 2 : 1;
        if (type > 10) {
          const len = v.getUint32(p, true);
          p += 4;
          props[prop] = [];
          for (let k = 0; k < len; k++) props[prop].push(one(type - 10));
        } else if (type) props[prop] = one(type);
      }
      out[name] = props;
    }
  } catch { /* what was read so far */ }
  return out;
}

/** One condition (CTDA): { fn, op, value | global, param, onCaster, or }. */
function condition(bytes, toGlobal) {
  if (!bytes || bytes.length < 24) return null;
  const isGlobal = (bytes[0] & 0x04) !== 0;
  return {
    or: (bytes[0] & 0x01) !== 0, op: bytes[0] >> 5, fn: u16(bytes, 8),
    value: isGlobal ? 0 : f32(bytes, 4), global: isGlobal ? toGlobal(u32(bytes, 4)) : 0,
    param: u32(bytes, 12), form: toGlobal(u32(bytes, 12)),
    // The effect's subject is whoever it lands on, its target the caster.
    run: u32(bytes, 20)
  };
}

const COMPARE = [(a, b) => a === b, (a, b) => a !== b, (a, b) => a > b, (a, b) => a >= b, (a, b) => a < b, (a, b) => a <= b];

/**
 * Whether conditions hold. `ask(condition)` gives the value the game would
 * compare, or undefined for what the server cannot know: that one is let pass.
 */
function conditionsMet(conditions, ask, globalValue = () => undefined) {
  let group = false;
  for (let i = 0; i < conditions.length; i++) {
    const c = conditions[i];
    if (!group) {
      const have = ask(c);
      const want = c.global ? globalValue(c.global) : c.value;
      const compare = COMPARE[c.op];
      group = have === undefined || want === undefined || !compare || compare(Number(have), want);
    }
    if (!c.or || i === conditions.length - 1) {
      if (!group) return false;
      group = false;
    }
  }
  return true;
}

/** @param {() => object} getMp the server api */
function createReader(getMp) {
  const spells = new Map();
  const races = new Map();
  // Reading a race takes 8 ms: every hit of a spell asks for these.
  const npcs = new Map();
  const globals = new Map();

  function lookup(id) {
    const m = getMp();
    if (!m || typeof m.lookupEspmRecordById !== 'function' || !id) return null;
    try {
      const r = m.lookupEspmRecordById(id >>> 0);
      return r && r.record ? r : null;
    } catch { return null; }
  }
  function globalizer(res) {
    return (local) => {
      if (res && typeof res.toGlobalRecordId === 'function') {
        try { const g = res.toGlobalRecordId(local); if (Number.isFinite(g)) return g >>> 0; } catch { /* below */ }
      }
      return local >>> 0;
    };
  }

  function add(out, mgefId, mag, area, dur, conditions = []) {
    const mgef = lookup(mgefId);
    if (!mgef || mgef.record.type !== 'MGEF') return;
    const data = field(mgef.record, 'DATA');
    const own = globalizer(mgef);
    const flags = u32(data, 0);
    const shader = u32(data, MGEF.HIT_SHADER);
    const scripts = parseScripts(field(mgef.record, 'VMAD'), own);
    out.effects.push({
      mgef: mgefId, type: u32(data, MGEF.ARCHETYPE), av: u32(data, MGEF.AV) | 0,
      mag, area, dur,
      hostile: (flags & (MGEF_FLAG_HOSTILE | MGEF_FLAG_DETRIMENTAL)) !== 0,
      shader: shader ? own(shader) : 0, scripts,
      conditions, own: (mgef.record.fields || []).filter((x) => x && x.type === 'CTDA').map((x) => condition(bytesOf(x.data), own)).filter(Boolean)
    });
    for (const [name, props] of Object.entries(scripts)) if (!out.scripts[name]) out.scripts[name] = props;
  }

  /** The same for an enchantment a player made: "w;<effect>:<magnitude>:<area>:<duration>:<cost>:<conditions>,...". */
  function effectsOfText(text) {
    const out = { delivery: -1, cap: 0, effects: [], scripts: {} };
    for (const part of String(text).split(';')[1]?.split(',') || []) {
      const [id, mag, area, dur] = part.split(':');
      add(out, parseInt(id, 16) >>> 0, Number(mag) || 0, Number(area) || 0, Number(dur) || 0);
    }
    return out;
  }

  /** The enchantment in an item's own record, or 0. */
  function enchantmentOf(itemId) {
    const res = lookup(itemId);
    const id = res ? u32(field(res.record, 'EITM'), 0) : 0;
    return id ? globalizer(res)(id) : 0;
  }

  /** { delivery, cap, scripts, effects: [{ mgef, type, av, mag, area, dur, hostile, shader, scripts }] } or null. */
  function spell(spellId) {
    if (spells.has(spellId)) return spells.get(spellId);
    let out = null;
    const res = lookup(spellId);
    if (res && ['SPEL', 'SCRL', 'ENCH'].includes(res.record.type)) {
      const toGlobal = globalizer(res);
      const spit = res.record.type === 'ENCH' ? null : field(res.record, 'SPIT');
      out = { delivery: spit && spit.length >= 24 ? u32(spit, 20) : -1, cap: 0, effects: [], scripts: {} };
      const fields = res.record.fields || [];
      let place = -1;
      for (let i = 0; i < fields.length; i++) {
        if (fields[i].type !== 'EFID') continue;
        place++;
        const mgefId = toGlobal(u32(bytesOf(fields[i].data), 0));
        const efit = fields[i + 1] && fields[i + 1].type === 'EFIT' ? bytesOf(fields[i + 1].data) : null;
        const conditions = [];
        for (let k = i + 2; k < fields.length && fields[k].type !== 'EFID'; k++) {
          const c = fields[k].type === 'CTDA' ? condition(bytesOf(fields[k].data), toGlobal) : null;
          if (c) conditions.push(c);
        }
        const before = out.effects.length;
        add(out, mgefId, f32(efit, 0), u32(efit, 4), u32(efit, 8), conditions);
        // Its place in the record, as the server counts it.
        if (out.effects.length > before) out.effects[before].place = place;
      }
    }
    spells.set(spellId, out);
    return out;
  }

  /** The NPC records an actor is made of, the actor's own base first. */
  function chainOf(actorId) {
    const m = getMp();
    let ids = [];
    try { ids = m.get(actorId, 'templateChain') || []; } catch { ids = []; }
    if (!ids.length) {
      try { ids = [m.getIdFromDesc(m.get(actorId, 'baseDesc'))]; } catch { ids = []; }
    }
    return ids;
  }
  function recordsOf(ids) {
    return ids.map((id) => lookup(id >>> 0)).filter((r) => r && r.record.type === 'NPC_');
  }
  /** The first record of the chain that does not take this part from its template. */
  function pick(chain, flag) {
    return chain.find((r) => !field(r.record, 'TPLT') || !(u16(field(r.record, 'ACBS'), 18) & flag)) || chain[chain.length - 1];
  }

  /** { level (0 = unknown), scaled (follows the player's), keywords: Set, raceId, factions: [id] } of an NPC, or null for something that is not one. */
  function npc(actorId) {
    const ids = chainOf(actorId);
    const key = ids.join();
    if (npcs.has(key)) return npcs.get(key);
    const chain = recordsOf(ids);
    if (!chain.length) return null;
    const stats = field(pick(chain, TEMPLATE_STATS).record, 'ACBS');
    // A level that follows the player's: only its lowest is known.
    const scaled = (u32(stats, 0) & NPC_FLAG_LEVEL_FROM_PLAYER) !== 0;
    const level = scaled ? u16(stats, 10) : u16(stats, 8);
    const keywords = new Set();
    const add = (res) => {
      const kwda = res && field(res.record, 'KWDA');
      const toGlobal = globalizer(res);
      for (let o = 0; kwda && o + 4 <= kwda.length; o += 4) keywords.add(toGlobal(u32(kwda, o)));
    };
    const traits = pick(chain, TEMPLATE_TRAITS);
    add(traits);
    const race = field(traits.record, 'RNAM');
    const raceId = race ? globalizer(traits)(u32(race, 0)) : 0;
    if (race) for (const k of raceKeywords(raceId)) keywords.add(k);
    const side = pick(chain, TEMPLATE_FACTIONS);
    const factions = (side.record.fields || []).filter((f) => f && f.type === 'SNAM').map((f) => globalizer(side)(u32(bytesOf(f.data), 0)));
    const out = { level, scaled, keywords, raceId, factions };
    npcs.set(key, out);
    return out;
  }

  /** The keywords of a race record. */
  function raceKeywords(raceId) {
    if (races.has(raceId)) return races.get(raceId);
    const res = lookup(raceId);
    const kwda = res && field(res.record, 'KWDA');
    const toGlobal = globalizer(res);
    const out = new Set();
    for (let o = 0; kwda && o + 4 <= kwda.length; o += 4) out.add(toGlobal(u32(kwda, o)));
    if (res) races.set(raceId, out);
    return out;
  }

  /** The value a global starts the game with. */
  function globalValue(id) {
    if (globals.has(id)) return globals.get(id);
    const res = lookup(id);
    const v = res && res.record.type === 'GLOB' ? field(res.record, 'FLTV') : null;
    const value = v ? f32(v, 0) : undefined;
    if (res) globals.set(id, value);
    return value;
  }

  return { spell, effectsOfText, enchantmentOf, npc, raceKeywords, globalValue, lookup, clear: () => { for (const kept of [spells, races, npcs, globals]) kept.clear(); } };
}

module.exports = { KEYWORDS, parseScripts, conditionsMet, createReader };
