/**
 * core/ore-veins.js — what a vein in the world gives, read from the plugins
 *
 * Every ore vein, geode, gem and quarry of the game and of the mods is an
 * activator with the script MineOreScript. Its properties say what it gives
 * (Ore, or a list of gems), how much at a time (ResourceCount), how much it
 * holds (ResourceCountTotal) and which tools work on it (mineOreToolsList).
 * A placed vein is linked to a marker: where the miner stands, and whether
 * the rock is a wall, a floor or a table.
 */
'use strict';

const VEIN_SCRIPT = 'mineorescript';

/** Scripts of a VMAD field: [{ name, props }]. Form properties are local form ids. */
function parseScripts(bytes) {
  if (!bytes || !bytes.length) return [];
  const b = Buffer.from(bytes);
  let at = 0;
  const u8 = () => b.readUInt8((at += 1) - 1);
  const u16 = () => b.readUInt16LE((at += 2) - 2);
  const u32 = () => b.readUInt32LE((at += 4) - 4);
  const text = () => { const n = u16(); at += n; return b.toString('latin1', at - n, at); };
  u16();
  const format = u16();
  const object = () => {
    if (format === 2) { at += 4; return u32(); }
    const id = u32();
    at += 4;
    return id;
  };
  const value = (type) => {
    switch (type) {
      case 1: return object();
      case 2: return text();
      case 3: return b.readInt32LE((at += 4) - 4);
      case 4: return b.readFloatLE((at += 4) - 4);
      case 5: return Boolean(u8());
      default:
        if (type >= 11 && type <= 15) return Array.from({ length: u32() }, () => value(type - 10));
        return null;
    }
  };
  const out = [];
  try {
    const scripts = u16();
    for (let i = 0; i < scripts; i++) {
      const script = { name: text(), props: {} };
      u8();
      const props = u16();
      for (let j = 0; j < props; j++) {
        const name = text().toLowerCase();
        const type = u8();
        u8();
        script.props[name] = value(type);
      }
      out.push(script);
    }
  } catch { /* cut short: what was read counts */ }
  return out;
}

/** The vein of a script list, form ids still local to its plugin, or null. */
function veinOf(scripts) {
  const s = scripts.find((x) => x.name.toLowerCase() === VEIN_SCRIPT);
  if (!s) return null;
  const p = s.props;
  return {
    ore: p.ore || 0,
    gems: p.litemgems10 || 0,
    each: Math.max(1, Number(p.resourcecount) || 1),
    total: Math.max(1, Number(p.resourcecounttotal) || 3),
    tools: p.mineoretoolslist || 0
  };
}

/** Editor id of what a vein gives -> its key in core/skills.js ORE_TIERS. */
const ORE_KEYS = [
  [/ebony/i, 'ebony'], [/malachite/i, 'malachite'], [/stalhrim/i, 'stalhrim'], [/quicksilver/i, 'quicksilver'], [/orichalcum/i, 'orichalcum'],
  [/moonstone/i, 'moonstone'], [/silver/i, 'silver'], [/gold/i, 'gold'], [/corundum/i, 'corundum'], [/iron/i, 'iron'], [/copper/i, 'copper'],
  [/oretin/i, 'tin'], [/salt/i, 'salt'], [/clay/i, 'clay'], [/heartstone/i, 'heartstone'], [/stoneblock/i, 'stone'], [/chitin/i, 'chitin'],
  [/diamond/i, 'diamond'], [/^(\w{3})?gem/i, 'gem']
];

function oreKey(editorId) {
  const hit = ORE_KEYS.find(([re]) => re.test(String(editorId || '')));
  return hit ? hit[1] : 'unknown';
}

/** Ebony is out of the game until EBONY_ENABLED=true is set in .env. */
const ebonyEnabled = (env = process.env) => String(env.EBONY_ENABLED || '').trim().toLowerCase() === 'true';

const fieldsOf = (res, type) => ((res && res.record && res.record.fields) || []).filter((f) => f.type === type && f.data).map((f) => Buffer.from(f.data));

function globalId(res, local) {
  if (!local) return 0;
  try { return Number(res.toGlobalRecordId(local)) >>> 0; } catch { return 0; }
}

/**
 * The vein an activator is, with form ids of the running server, or null.
 * @param {number} baseId
 * @param {(id: number) => object} lookup mp.lookupEspmRecordById
 */
function readVein(baseId, lookup) {
  const res = lookup(baseId);
  if (!res || !res.record || res.record.type !== 'ACTI') return null;
  const vein = veinOf(parseScripts(fieldsOf(res, 'VMAD')[0]));
  if (!vein) return null;
  const listId = globalId(res, vein.tools);
  const list = listId ? lookup(listId) : null;
  const oreId = globalId(res, vein.ore);
  const ore = oreId ? lookup(oreId) : null;
  return {
    oreId,
    gemsId: oreId ? 0 : globalId(res, vein.gems),
    key: oreId ? oreKey(ore && ore.record && ore.record.editorId) : 'geode',
    each: vein.each,
    total: vein.total,
    tools: fieldsOf(list, 'LNAM').map((d) => globalId(list, d.readUInt32LE(0))).filter(Boolean)
  };
}

/** Entries of a leveled list: [{ level, id, count }]. */
function readList(listId, lookup) {
  const res = lookup(listId);
  return fieldsOf(res, 'LVLO').filter((d) => d.length >= 10)
    .map((d) => ({ level: d.readUInt16LE(0), id: globalId(res, d.readUInt32LE(4)), count: d.readUInt16LE(8) })).filter((e) => e.id);
}

/** The marker a placed vein is linked to, or 0. */
function readMarker(refId, lookup) {
  const res = lookup(refId);
  for (const d of fieldsOf(res, 'XLKR')) {
    const id = globalId(res, d.readUInt32LE(d.length >= 8 ? 4 : 0));
    if (id) return id;
  }
  return 0;
}

module.exports = { VEIN_SCRIPT, parseScripts, veinOf, oreKey, ebonyEnabled, readVein, readList, readMarker };
