#!/usr/bin/env node
/**
 * Adds a holdstone to skymp/gamemode/data/holdstones.json, rebuilds
 * Oathbound_Holdstone.esp and copies it into client-mods and the game Data folder.
 *
 *   node tools/holdstone/add-stone.js "Morvunskar" --kind thanedom --hold windhelm
 *   node tools/holdstone/add-stone.js "Thieves Guild" --kind faction --hold riften --ranks "Footpad,Prowler,Bandit,*Guild Master"
 *   node tools/holdstone/add-stone.js "Raven Rock" --kind hold --rename "jarl=Councilor,steward=Castellan"
 *
 * --kind     hold | town | faction | thanedom | council (default thanedom)
 * --hold     the hold it sits in (whiterun, solitude, riften, windhelm, markarth,
 *            falkreath, morthal, dawnstar, winterhold) or nothing
 * --parent   the organization it answers to; a thanedom defaults to its hold
 * --ranks    its own ladder, lowest first, * marks a leader rank
 * --rename   renames ranks of the kind's ladder: key=Name,key=Name
 * --id       organization id (default: the name in snake_case)
 * --dry      print the entry, change nothing
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const STONES_FILE = path.join(REPO, 'skymp', 'gamemode', 'data', 'holdstones.json');
const CLIENT_MODS = path.join(REPO, 'skymp', 'client-mods');
const GAME_DATA = process.env.SKYRIM_DATA || 'E:/SkyrimRP/Skyrim Special Edition/Data';
const KINDS = ['hold', 'town', 'faction', 'thanedom', 'council'];

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry') out.dry = true;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

const snake = (s) => s.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const pascal = (s) => s.replace(/'/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

function main() {
  const a = args(process.argv.slice(2));
  const name = a._.join(' ').trim();
  if (!name) throw new Error('usage: add-stone.js "Name" [--kind thanedom] [--hold whiterun] [--parent id] [--ranks "A,B,*C"] [--rename "key=Name"]');
  const kind = a.kind || 'thanedom';
  if (!KINDS.includes(kind)) throw new Error(`--kind must be one of ${KINDS.join(', ')}`);

  const text = fs.readFileSync(STONES_FILE, 'utf8');
  const data = JSON.parse(text);
  const id = a.id || snake(name);
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(id)) throw new Error(`bad id "${id}"; pass --id`);
  if (data.stones.some((s) => s.id === id)) throw new Error(`a stone with id "${id}" already exists`);
  const ids = new Set(data.stones.map((s) => s.id));
  const hold = a.hold || null;
  const parent = a.parent || (kind === 'thanedom' ? hold : null);
  if (parent && !ids.has(parent)) throw new Error(`parent "${parent}" is not a stone id`);

  const used = data.stones.map((s) => parseInt(s.formId, 16));
  const next = Math.max(0x800, ...used) + 1;
  if (next > 0xfff) throw new Error('Oathbound_Holdstone.esp is full (light plugin, 0x800-0xFFF)');

  const entry = { id, name, kind, hold, formId: next.toString(16), editorId: `OBHoldstone${pascal(name)}` };
  if (parent) entry.parent = parent;
  if (a.ranks) entry.ranks = a.ranks.split(',').map((r) => r.trim()).filter(Boolean);
  if (a.rename) {
    entry.rankNames = {};
    for (const pair of a.rename.split(',')) {
      const [k, ...v] = pair.split('=');
      if (!k || !v.length) throw new Error(`bad --rename "${pair}"`);
      entry.rankNames[k.trim()] = v.join('=').trim();
    }
  }
  if (data.stones.some((s) => s.editorId === entry.editorId)) throw new Error(`editor id ${entry.editorId} is taken; pass --id and a different name`);

  const line = `    ${JSON.stringify(entry).replace(/,"/g, ', "').replace(/":/g, '": ').replace(/^\{/, '{ ').replace(/\}$/, ' }')}`;
  console.log(line.trim());
  if (a.dry) return;

  const closing = text.lastIndexOf('\n  ]');
  if (closing < 0) throw new Error('could not find the end of the stones list');
  const updated = `${text.slice(0, closing).replace(/\s*$/, '')},\n${line}${text.slice(closing)}`;
  JSON.parse(updated);
  fs.writeFileSync(STONES_FILE, updated);

  delete require.cache[require.resolve('./build-plugin')];
  const plugin = require('./build-plugin');
  const out = path.join(__dirname, 'dist', plugin.PLUGIN);
  fs.writeFileSync(out, plugin.build());
  for (const dir of [CLIENT_MODS, GAME_DATA]) {
    if (fs.existsSync(dir)) fs.copyFileSync(out, path.join(dir, plugin.PLUGIN));
  }
  console.log(`added ${entry.editorId} (${entry.formId}); ${plugin.PLUGIN} rebuilt and copied to client-mods and the game Data folder`);
}

try {
  main();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
