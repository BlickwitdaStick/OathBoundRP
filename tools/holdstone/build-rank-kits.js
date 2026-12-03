#!/usr/bin/env node
/**
 * Resolves tools/holdstone/rank-kits.src.js into skymp/gamemode/data/rank-kits.json:
 * editor ids → "formId:Plugin" for every kit item, checked against the server
 * load order (playable, not a template), and perk editor ids checked against
 * Skyrim.esm. Thanedoms get their parent hold's kits.
 *
 *   node tools/holdstone/build-rank-kits.js          # write the data file
 *   node tools/holdstone/build-rank-kits.js --check  # only report problems
 *
 * Re-run after changing rank-kits.src.js or the hosted armor mods.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { scan, GAME_DATA } = require('../crafting/scan');
const { readPlugin, zstring } = require('../crafting/esp-read');
const src = require('./rank-kits.src');

const REPO = path.resolve(__dirname, '..', '..');
const OUT = path.join(REPO, 'skymp', 'gamemode', 'data', 'rank-kits.json');
const STONES = path.join(REPO, 'skymp', 'gamemode', 'data', 'holdstones.json');

/**
 * No dragons on the server yet: nothing dragon-made or dragon-named goes in a
 * kit (name, editor id or material keyword; the unarmed-perk keyword
 * PerkFistsDragonplate only sets fist damage and does not count).
 */
const DRAGON = /dragon|drgn|alduin|dovah/i;
function isDragon(a) {
  return DRAGON.test(a.edid || '') || DRAGON.test(a.name || '') || (a.kwEdids || []).some((k) => DRAGON.test(k) && !/^PerkFists/i.test(k));
}

function perkIds() {
  const out = new Set();
  readPlugin(path.join(GAME_DATA, 'Skyrim.esm'), 'Skyrim.esm', new Set(['PERK']), (rec) => {
    const e = rec.fields.find((f) => f.type === 'EDID');
    if (e) out.add(zstring(e.data));
  });
  return out;
}

function main() {
  const check = process.argv.includes('--check');
  const { order, armors } = scan();
  const caseOf = new Map(order.map((n) => [n.toLowerCase(), n]));
  const byEdid = new Map();
  for (const a of armors.values()) {
    if (!a.edid) continue;
    byEdid.set(`${a.origin}|${a.edid.toLowerCase()}`, a);
  }
  const perks = perkIds();
  const problems = [];

  const resolve = (item, where) => {
    const uniform = item.startsWith('!');
    const ref = uniform ? item.slice(1) : item;
    const i = ref.indexOf(':');
    const plugin = src.PLUGINS[ref.slice(0, i)];
    const edid = ref.slice(i + 1);
    if (!plugin) { problems.push(`${where}: unknown plugin in ${item}`); return null; }
    const a = byEdid.get(`${plugin.toLowerCase()}|${edid.toLowerCase()}`);
    if (!a) { problems.push(`${where}: ${edid} not found in ${plugin}`); return null; }
    if (a.recFlags & 0x4) problems.push(`${where}: ${edid} is not playable`);
    if (isDragon(a)) problems.push(`${where}: ${edid} (${a.name}) is dragon gear`);
    const [origin, id] = a.key.split('|');
    return { desc: `${id}:${caseOf.get(origin) || plugin}`, uniform, name: a.name };
  };
  const checkPerks = (list, where) => {
    for (const p of list || []) if (!perks.has(p)) problems.push(`${where}: no perk ${p} in Skyrim.esm`);
    return [...(list || [])];
  };

  const stones = {};
  const uniforms = {};
  const addStone = (orgId, def) => {
    const out = { ranks: {} };
    if (def.signature) out.signature = { from: def.signature.from, perks: checkPerks(def.signature.perks, `${orgId} signature`) };
    for (const [rankKey, r] of Object.entries(def.ranks)) {
      const kits = {};
      for (const [style, list] of [['light', r.L], ['heavy', r.H], ['clothes', r.clothes]]) {
        if (!list) continue;
        kits[style] = [];
        for (const item of list) {
          const res = resolve(item, `${orgId}.${rankKey}.${style}`);
          if (!res) continue;
          if (!kits[style].includes(res.desc)) kits[style].push(res.desc);
          if (res.uniform) {
            const pairs = (uniforms[res.desc] = uniforms[res.desc] || []);
            if (!pairs.some(([o, k]) => o === orgId && k === rankKey)) pairs.push([orgId, rankKey]);
          }
        }
      }
      out.ranks[rankKey] = { track: r.track || null, perks: checkPerks(r.perks, `${orgId}.${rankKey}`), kits };
    }
    stones[orgId] = out;
  };

  for (const [orgId, def] of Object.entries(src.stones)) addStone(orgId, def);

  const holdstones = JSON.parse(fs.readFileSync(STONES, 'utf8')).stones;
  for (const s of holdstones) {
    if (s.kind !== 'thanedom' || !s.parent || !src.stones[s.parent]) continue;
    const parent = src.stones[s.parent];
    const ranks = {};
    for (const [key, from] of Object.entries(src.THANEDOM_FROM)) if (parent.ranks[from]) ranks[key] = parent.ranks[from];
    addStone(s.id, { ranks, signature: parent.signature });
  }

  const known = new Set(holdstones.map((s) => s.id));
  for (const id of Object.keys(stones)) if (!known.has(id)) problems.push(`${id}: no stone with this id in holdstones.json`);

  // Holds look apart: a rank's body piece is its own in every hold, and no two
  // ranks of one hold share one. The body is the first item of a kit.
  const holds = holdstones.filter((s) => s.kind === 'hold' && stones[s.id]).map((s) => s.id);
  const bodyOf = (kit) => (kit && kit.length ? kit[0] : null);
  const byRank = new Map();
  for (const id of holds) {
    const seen = new Map();
    for (const [rankKey, r] of Object.entries(stones[id].ranks)) {
      for (const [style, kit] of Object.entries(r.kits)) {
        const body = bodyOf(kit);
        if (!body) continue;
        const other = seen.get(body);
        if (other && other !== rankKey) problems.push(`${id}: ${rankKey} and ${other} share ${body}`);
        seen.set(body, rankKey);
        const key = `${rankKey}.${style}`;
        const owners = byRank.get(key) || new Map();
        if (owners.has(body)) problems.push(`${key}: ${id} and ${owners.get(body)} share ${body}`);
        else owners.set(body, id);
        byRank.set(key, owners);
      }
    }
  }

  for (const p of problems) console.warn(`[rank-kits] ${p}`);
  const itemCount = new Set(Object.values(stones).flatMap((s) => Object.values(s.ranks).flatMap((r) => Object.values(r.kits).flat()))).size;
  console.log(`[rank-kits] ${Object.keys(stones).length} organizations, ${itemCount} distinct items, ${Object.keys(uniforms).length} uniform pieces, ${problems.length} problems`);
  if (check) { process.exitCode = problems.length ? 1 : 0; return; }
  if (problems.length) { console.error('[rank-kits] not written: fix the problems above'); process.exitCode = 1; return; }
  const data = { generatedBy: 'tools/holdstone/build-rank-kits.js', stones, uniforms };
  fs.writeFileSync(OUT, `${JSON.stringify(data, null, 1)}\n`);
  console.log(`[rank-kits] wrote ${path.relative(REPO, OUT)}`);
}

main();
