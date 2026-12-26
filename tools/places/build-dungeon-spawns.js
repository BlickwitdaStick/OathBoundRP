'use strict';
/**
 * Writes skymp/gamemode/data/dungeon-spawns.json: the hostile creatures a
 * dungeon needs that the server does not show by itself.
 *
 *   node tools/places/build-dungeon-spawns.js [--load-order <file.json>] [--print] [--jobs 6]
 *
 *   keep   actors the server loads but whose enable parent starts disabled.
 *          The spawn filter takes those out; the ones listed stay.
 *   cells  every creature the server shows in a dungeon room, so the filter can
 *          enable one it had taken out under older rules.
 *   place  actors the server never loads: vampires, named bosses, and ones
 *          placed "initially disabled". dungeon-spawns-service.js puts a copy
 *          at their spot.
 *
 * Hidden actors (disabled, or with a disabled parent) are listed when something
 * placed in the same dungeon wakes them (a trigger, a coffin, a lever), or when
 * the dungeon would otherwise have less than half of its enemies. Nothing a
 * later plugin disabled or deleted by hand is brought back.
 *
 * Run it again when a plugin that places creatures changes.
 */

const fs = require('fs');
const path = require('path');
const G = path.resolve(__dirname, '../../skymp/gamemode');
const check = require(path.join(G, 'scripts/check-spawns'));
const { createSpawnFilter, loadConfig } = require(path.join(G, 'npc-spawn-filter'));
const classifierLib = require(path.join(G, 'core/npc-classifier'));

const OUT = path.join(G, 'data/dungeon-spawns.json');
const { DISABLED, DELETED, DEAD } = { DISABLED: 0x800, DELETED: 0x20, DEAD: 0x200 };
const DUNGEON = /LocTypeDungeon|LocTypeDraugrCrypt|LocTypeVampireLair|LocTypeBanditCamp|LocTypeFalmerHive|LocTypeDwarvenAutomatons|LocTypeWarlockLair|LocTypeForswornCamp|LocTypeAnimalDen|LocTypeSprigganGrove|LocTypeHagravenNest|LocTypeMilitaryFort|LocTypeDragonPriestLair|LocTypeClearable/;
const NOT_DUNGEON = /LocTypeTown|LocTypeCity|LocTypeSettlement|LocTypeHouse|LocTypePlayerHouse|LocTypeInn|LocTypeTemple|LocTypeCastle|LocTypeGuild|LocTypeHabitation|LocTypeDwelling/;
/** Actors of quest scenes, tests and jokes that are no part of the place. */
const NEVER_NPC = /^(MQ|CW|DB\d|TG|MG0|DA\d+(?!EncAfflicted)|WE|BYOH|CR\d|C0\d|DLC1VQ|DLC1RV|e3Demo|PlayerWerewolf)|Test|Prisoner|Friend|Ally\b|HagravenCompanion|Pet|Dead|SuperMortal|SoulCairnReaper|CarryFirewood|Wyndelius|^(Breya|Drennen|WatchesTheRoots|FromDeepestFathomsVision)$|YsgramorsTomb/i;
const NEVER_PLACE = /^(Helgen|E3Demo|DLC1HunterHQ|DLC1VampireCastle|DarkBrotherhood|WinterholdCollege|CWGuard)/i;

/** Not hidden in the game: the server alone leaves these out. */
const ALWAYS = new Set(['vampire', 'boss', 'faction']);

function argOf(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; }

async function main() {
  const file = argOf('--load-order') || path.join(check.DATA, 'manifest.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const loadOrder = Array.isArray(raw) ? raw : raw.loadOrder;
  if (loadOrder.length < 20) throw new Error(`${file} lists only ${loadOrder.length} plugins`);

  const refs = [];
  const world = check.readPlugins(loadOrder, {
    onReference: (r) => {
      const f = r.fields().filter((x) => x[0] === 'VMAD' || x[0] === 'XLKR');
      if (f.length) refs.push({ id: r.id, cell: r.cell, g: r.g, data: f });
    }
  });
  const onServer = new Set((await check.measureAll(world, Number(argOf('--jobs')) || 6)).filter((r) => r.state !== 'absent').map((r) => r.actor.id));
  const { server } = await check.bootServer(loadOrder);
  const filter = createSpawnFilter(loadConfig({}));
  const classifier = classifierLib.createClassifier({
    lookup: (id) => server.lookupEspmRecordById(id),
    hostileFactionIds: filter.config.hostileFactionDescs.map((d) => { try { return server.getIdFromDesc(d); } catch { return 0; } }).filter(Boolean),
    hostileFactionEditorIdPatterns: filter.config.hostileFactionEditorIdPatterns.map((w) => new RegExp(w, 'i')),
    hostileFactionEditorIdExclusions: filter.config.hostileFactionEditorIdExclusions.map((w) => new RegExp(w, 'i'))
  });
  const placement = require(path.join(G, 'core/npc-placement')).createPlacementRules({
    lookup: (id) => server.lookupEspmRecordById(id),
    pluginOf: (id) => { try { return server.getDescFromId(id).split(':').slice(1).join(':'); } catch { return null; } },
    keepPlugins: filter.config.keepPlacedActorPlugins
  });

  const dungeons = new Map();
  for (const a of world.actors.values()) {
    const cell = world.cells.get(a.cell);
    if (!cell || !cell.interior || a.flags & (DELETED | DEAD) || !world.flat.has(a.base)) continue;
    const words = check.keywordsOf(world, cell).join(' ');
    if (!DUNGEON.test(words) || NOT_DUNGEON.test(words)) continue;
    const key = check.dungeonKey(world, cell);
    if (NEVER_PLACE.test(key)) continue;
    if (placement.placedByOtherPlugin(a.id)) continue;
    const v = classifier.classifyBase(a.base).verdict;
    if (v !== 'hostile' && v !== 'creature') continue;
    const npc = check.nameOf(world, a.base);
    const loaded = onServer.has(a.id);
    const why = loaded ? '' : check.whyNotLoaded(world, a);
    const gate = placement.hiddenByEnableParent(a.id);
    const kind = gate ? 'gated' : why === 'starts disabled' ? 'disabled' : why === 'vampire race' ? 'vampire' : why === 'unique' ? 'boss' : why === 'peaceful person' ? 'faction' : 'loaded';
    // Hidden or not, an actor the server skips needs a copy.
    const skipped = !loaded;
    if (why === 'essential' || why === 'protected' || why === 'town faction' || why === 'child' || why === 'base missing') continue;
    if (a.flags & DISABLED && !(a.firstFlags & DISABLED)) continue;
    if (!dungeons.has(key)) dungeons.set(key, []);
    dungeons.get(key).push({ a, cell, npc, kind, gate, skipped, never: NEVER_NPC.test(npc) });
  }

  // What wakes a hidden actor from inside its own dungeon.
  const targets = new Map();
  for (const [key, list] of dungeons) {
    for (const e of list) {
      if (e.kind !== 'gated' && e.kind !== 'disabled') continue;
      for (const id of [e.a.id, e.gate && e.gate.parent].filter(Boolean)) {
        if (!targets.has(id)) targets.set(id, { key, by: 0 });
      }
    }
  }
  for (const r of refs) {
    const cell = world.cells.get(r.cell);
    if (!cell || !cell.interior) continue;
    const key = check.dungeonKey(world, cell);
    for (const [type, d] of r.data) {
      for (let o = 0; o + 4 <= d.length; o += type === 'XLKR' ? 4 : 1) {
        const local = d.readUInt32LE(o);
        if (!local) continue;
        const t = targets.get(r.g(local));
        if (t && t.key === key) t.by++;
      }
    }
  }

  const keep = [];
  const cells = {};
  const place = [];
  const report = [];
  const levelOk = (id) => canResolve(world, id, 20);
  for (const [key, list] of [...dungeons].sort((x, y) => x[0].localeCompare(y[0]))) {
    const base = list.filter((e) => e.kind === 'loaded' || (ALWAYS.has(e.kind) && !e.never));
    const hidden = list.filter((e) => (e.kind === 'gated' || e.kind === 'disabled') && !e.never && !(e.gate && e.gate.opposite));
    const woken = (e) => [e.a.id, e.gate && e.gate.parent].some((id) => id && targets.get(id) && targets.get(id).by > 0);
    const chosen = hidden.filter(woken);
    const thin = (base.length + chosen.length) * 2 < base.length + hidden.length;
    if (thin) chosen.push(...hidden.filter((e) => !woken(e)));
    const add = [...list.filter((e) => ALWAYS.has(e.kind) && !e.never), ...chosen];
    let n = 0;
    const shown = list.filter((e) => e.kind === 'loaded');
    for (const e of add) {
      if (!levelOk(e.a.base)) { report.push(`  ! ${key} ${e.npc}: its list has nothing at this level`); continue; }
      const ref = server.getDescFromId(e.a.id);
      if (!e.skipped) { keep.push(ref); shown.push(e); n++; continue; }
      place.push({ ref, npc: e.npc, base: server.getDescFromId(e.a.base), cell: server.getDescFromId(e.cell.id), pos: e.a.pos.map((x) => Math.round(x)), angle: Math.round(((e.a.angle % 360) + 360) % 360), ...(e.a.flags & DISABLED ? { off: true } : {}) });
      n++;
    }
    for (const e of shown) {
      const cell = server.getDescFromId(e.cell.id);
      (cells[cell] = cells[cell] || []).push(server.getDescFromId(e.a.id));
    }
    if (hidden.length || add.length) {
      report.push(`${key.replace(/Location$/, '')}: ${list.filter((e) => e.kind === 'loaded').length} shown, +${n} (${['vampire', 'boss', 'faction', 'gated', 'disabled'].map((k) => `${k} ${add.filter((e) => e.kind === k).length}/${list.filter((e) => e.kind === k).length}`).join(', ')})${thin ? ' thin' : ''} ${[...new Set(add.filter((e) => e.kind === 'boss' || e.kind === 'disabled').map((e) => e.npc))].join(' ')}`);
    }
  }
  if (process.argv.includes('--print')) console.log(report.join('\n'));
  fs.writeFileSync(OUT, `{\n "keep": ${JSON.stringify(keep.sort())},\n "cells": {\n${Object.entries(cells).map(([c, r]) => `  ${JSON.stringify(c)}: ${JSON.stringify(r)}`).join(',\n')}\n },\n "place": [\n${place.map((p) => `  ${JSON.stringify(p)}`).join(',\n')}\n ]\n}\n`);
  if (process.argv.includes('--print')) console.log(report.join('\n'));
  console.log(`${keep.length} hidden creatures kept, ${place.length} to place, in ${new Set(place.map((p) => p.cell)).size} cells.`);
  process.exit(0);
}

/** Every leveled list on the way must have an entry at this level, or the server never finishes picking. */
function canResolve(world, id, level, seen = new Set()) {
  const r = world.flat.get(id);
  if (!r || seen.has(id)) return false;
  const next = new Set(seen).add(id);
  if (r.type === 'NPC_') {
    const t = check.field(r.raw, 'TPLT');
    const template = t ? t.readUInt32LE(0) : 0;
    return template ? canResolve(world, r.g(template), level, next) : true;
  }
  if (r.type !== 'LVLN') return false;
  const entries = r.raw.filter((f) => f[0] === 'LVLO').filter((f) => f[1].readUInt16LE(0) <= level);
  return entries.length > 0 && entries.every((f) => canResolve(world, r.g(f[1].readUInt32LE(4)), level, next));
}

main().catch((err) => { console.error(err); process.exit(1); });
