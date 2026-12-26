/**
 * core/recipe-index.js — what makes each item, read from the loaded plugins
 *
 * For every item a workbench recipe makes: the recipe, its bench, the tier it
 * asks for (the OB_<skill>_<tier> perk) and its copy without that perk from
 * Oathbound_Misc.esp (tools/crafting/build-free-recipes.js). Recipes that
 * improve an item are listed apart, with their materials, and so are the blank
 * recipes item-recipes-service.js fills in.
 */

'use strict';

const fs = require('fs');
const zlib = require('zlib');
const records = require('./plugin-record-index');
const gearTiers = require('./gear-tiers');
const craftSkills = require('./craft-skills');

const HIDDEN_KEYWORD = 'OB_HiddenRecipe';
const COPY_RE = /^OBFree_([0-9a-f]{8})$/i;
const BLANK_RE = /^OBBlank_(\d+)_\d+$/;
const TEMPER_RE = /^(CraftingSmithingSharpeningWheel|CraftingSmithingArmorTable)$/i;
const TIER_PERK_RE = /^OB_[A-Za-z]+_(Novice|Apprentice|Adept|Expert|Master)$/;
const GROUPS = new Set(['COBJ', 'KYWD', 'PERK']);
/** GetStage, GetStageDone, GetInFaction, GetFactionRank */
const QUEST_CHECKS = new Set([58, 59, 71, 73]);
const ARCANE_BLACKSMITH = 0x5218e;
const FLAG_COMPRESSED = 0x40000;
const FLAG_DELETED = 0x20;

const zstring = (b) => b.toString('latin1').replace(/\0[\s\S]*$/, '');

/** Reads the wanted top-level groups of one plugin into `out`, by global id (a later plugin replaces an earlier one). */
async function readPlugin(file, loadIndex, out) {
  const fh = await fs.promises.open(file.path, 'r');
  try {
    const { size } = await fh.stat();
    const read = async (at, len) => { const b = Buffer.alloc(len); await fh.read(b, 0, len, at); return b; };
    const headLen = 24 + (await read(0, 24)).readUInt32LE(4);
    const { masters } = records.parseHeader(await read(0, headLen));
    const toGlobal = (id) => records.toGlobalId(id >>> 0, masters, file.name, loadIndex);
    let off = headLen;
    while (off + 24 <= size) {
      const gh = await read(off, 24);
      const len = gh.readUInt32LE(4);
      if (gh.toString('latin1', 0, 4) !== 'GRUP' || len < 24) break;
      if (GROUPS.has(gh.toString('latin1', 8, 12))) {
        const g = await read(off, len);
        for (let p = 24; p + 24 <= g.length;) {
          const dataLen = g.readUInt32LE(p + 4);
          readRecord(g, p, dataLen, toGlobal, out);
          p += 24 + dataLen;
        }
      }
      off += len;
    }
  } finally {
    await fh.close();
  }
}

function readRecord(g, p, dataLen, toGlobal, out) {
  const type = g.toString('latin1', p, p + 4);
  if (!GROUPS.has(type)) return;
  const flags = g.readUInt32LE(p + 8);
  const id = toGlobal(g.readUInt32LE(p + 12));
  if (id === null) return;
  if (flags & FLAG_DELETED) { out.delete(id); return; }
  let data = g.subarray(p + 24, p + 24 + dataLen);
  if (flags & FLAG_COMPRESSED) {
    try { data = zlib.inflateSync(data.subarray(4)); } catch { return; }
  }
  const rec = { type, id, editorId: null };
  if (type === 'COBJ') Object.assign(rec, { bench: null, makes: null, count: 1, perks: [], inputs: [], quest: false });
  for (const f of records.readFields(data)) {
    if (f.type === 'EDID') rec.editorId = zstring(f.data);
    else if (type !== 'COBJ') continue;
    else if (f.type === 'BNAM' && f.data.length >= 4) rec.bench = toGlobal(f.data.readUInt32LE(0));
    else if (f.type === 'CNTO' && f.data.length >= 8) rec.inputs.push({ baseId: toGlobal(f.data.readUInt32LE(0)), count: f.data.readUInt32LE(4) });
    else if (f.type === 'CNAM' && f.data.length >= 4) rec.makes = toGlobal(f.data.readUInt32LE(0));
    else if (f.type === 'NAM1' && f.data.length >= 2) rec.count = f.data.readUInt16LE(0) || 1;
    else if (f.type === 'CTDA' && f.data.length >= 16 && QUEST_CHECKS.has(f.data.readUInt16LE(8))) rec.quest = true;
    else if (f.type === 'CTDA' && f.data.length >= 16 && f.data.readUInt16LE(8) === craftSkills.HAS_PERK) rec.perks.push(toGlobal(f.data.readUInt32LE(12)));
  }
  const copy = type === 'COBJ' && COPY_RE.exec(rec.editorId || '');
  if (copy) rec.copyOf = toGlobal(parseInt(copy[1], 16));
  out.set(id, rec);
}

/**
 * @param {Map<number, object>} recs from readPlugin
 * @returns {{blanks: Map<number, number[]>, benches: Map<number, string>, temper: Map<number, {id, inputs: {baseId, count}[]}>, hiddenKeyword: number|null, byItem: Map<number, {id, bench, skill, tier: number|null, copy: number|null, count: number, inputs: {baseId, count}[], limited: boolean}[]>}}
 *   limited: the plugin also asks for a perk of a rank, or for a quest or faction
 */
function link(recs) {
  const editorId = (id) => { const r = recs.get(id); return (r && r.editorId) || null; };
  const copies = new Map();
  let hiddenKeyword = null;
  for (const r of recs.values()) {
    if (r.copyOf) copies.set(r.copyOf, r.id);
    else if (r.type === 'KYWD' && r.editorId === HIDDEN_KEYWORD) hiddenKeyword = r.id;
  }
  const byItem = new Map();
  const benches = new Map();
  const blanks = new Map();
  const temper = new Map();
  for (const r of recs.values()) {
    const blank = r.type === 'COBJ' && BLANK_RE.exec(r.editorId || '');
    if (blank) {
      const size = Number(blank[1]);
      if (!blanks.has(size)) blanks.set(size, []);
      blanks.get(size).push(r.id);
      continue;
    }
    if (r.type !== 'COBJ' || r.copyOf || !r.makes || !r.bench) continue;
    const bench = editorId(r.bench);
    if (bench === HIDDEN_KEYWORD) continue; // off every bench
    if (bench && TEMPER_RE.test(bench)) {
      const inputs = (r.inputs || []).filter((i) => i.baseId && i.count > 0);
      if (inputs.length) temper.set(r.makes, { id: r.id, inputs });
    }
    if (!bench || TEMPER_RE.test(bench)) continue;
    const perk = r.perks.map(editorId).find((e) => TIER_PERK_RE.test(e || '')) || null;
    benches.set(r.bench, bench);
    const list = byItem.get(r.makes) || [];
    list.push({
      id: r.id,
      bench: r.bench,
      skill: (perk && craftSkills.skillFromPerks([perk])) || craftSkills.skillFromBench(bench),
      tier: perk ? gearTiers.TIER_NAMES.indexOf(TIER_PERK_RE.exec(perk)[1]) : null,
      copy: copies.get(r.id) || null,
      count: r.count || 1,
      inputs: r.inputs || [],
      limited: Boolean(r.quest) || r.perks.some((p) => p !== ARCANE_BLACKSMITH && !TIER_PERK_RE.test(editorId(p) || ''))
    });
    byItem.set(r.makes, list);
  }
  for (const list of blanks.values()) list.sort((a, b) => a - b);
  return { hiddenKeyword, byItem, temper, benches, blanks };
}

/** @param {{name: string, path: string}[]} files in load order */
async function build(files, log = () => {}) {
  const flagged = [];
  for (const f of files) {
    let light = false;
    try { light = await records.readIsLight(f.path, f.name); } catch { light = /\.esl$/i.test(f.name); }
    flagged.push({ name: f.name, light });
  }
  const loadIndex = records.buildLoadIndex(flagged);
  const recs = new Map();
  for (const f of files) {
    try { await readPlugin(f, loadIndex, recs); } catch (err) { log(`[item-rules] Could not read ${f.name}: ${err.message}`); }
  }
  return link(recs);
}

module.exports = { build, link, HIDDEN_KEYWORD };
