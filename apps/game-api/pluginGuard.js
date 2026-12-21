'use strict';

/**
 * Checks (and where it can, repairs) OATHBOUND's own plugins after a
 * Creation Kit save, before sync-client-mods ships them to the server and
 * players.
 *
 * The CK mishandles plugins that have ESL-flagged .esp masters. Two things it
 * has done to Oathbound_Core.esp:
 *
 *  1. Master drift. It numbered every record against one master list and
 *     wrote a different list into the header (it dropped a master that was
 *     still in use). Every record from that slot on then named the wrong
 *     master, and records landed under light plugins, which the server
 *     refuses. Repair: rebuild the header list the records were numbered
 *     against. Found by matching records (type + local id) with the last good
 *     copy of the plugin and trying the dropped masters back in each slot.
 *     No record or reference changes.
 *
 *  2. Own records filed under a light master. A light plugin's forms only
 *     have 12-bit ids, so the server refuses records above 0xFFF under it.
 *     When such a master defines none of those ids and nothing in the plugin
 *     points at its real forms, the slot is renamed to a full plugin that
 *     already loads earlier and defines none of them either. The records keep
 *     their ids and links.
 *
 * Anything else that leaves records under a light plugin is reported with
 * the records' editor ids, and the sync stops before shipping the plugin.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const LIGHT_FLAG = 0x200;
const COMPRESSED_FLAG = 0x40000;
const PLACED = new Set(['REFR', 'ACHR', 'PGRE', 'PHZD', 'PMIS', 'PARW', 'PBAR', 'PBEA', 'PCON', 'PFLA']);

// ─── Reading ─────────────────────────────────────────────────────────────────

function parseHeader(buf) {
  if (buf.length < 24 || buf.toString('latin1', 0, 4) !== 'TES4') throw new Error('not a plugin (no TES4 header)');
  const size = buf.readUInt32LE(4);
  const subs = [];
  const masters = [];
  for (let o = 24; o < 24 + size;) {
    const type = buf.toString('latin1', o, o + 4);
    const len = buf.readUInt16LE(o + 4);
    subs.push({ type, raw: buf.subarray(o, o + 6 + len) });
    if (type === 'MAST') masters.push(buf.toString('latin1', o + 6, o + 6 + len - 1));
    o += 6 + len;
  }
  return { flags: buf.readUInt32LE(8), size, subs, masters };
}

/** Every record (not GRUP) in the plugin: {type, id, flags, offset, size}. */
function listRecords(buf) {
  const out = [];
  const walk = (o, end) => {
    while (o < end) {
      const type = buf.toString('latin1', o, o + 4);
      const size = buf.readUInt32LE(o + 4);
      if (type === 'GRUP') { walk(o + 24, o + size); o += size; continue; }
      out.push({ type, id: buf.readUInt32LE(o + 12) >>> 0, flags: buf.readUInt32LE(o + 8), offset: o, size });
      o += 24 + size;
    }
  };
  walk(24 + buf.readUInt32LE(4), buf.length);
  return out;
}

function recordData(buf, r) {
  const raw = buf.subarray(r.offset + 24, r.offset + 24 + r.size);
  if (!(r.flags & COMPRESSED_FLAG)) return raw;
  try { return zlib.inflateSync(raw.subarray(4)); } catch { return Buffer.alloc(0); }
}

function subrecords(data) {
  const out = [];
  for (let p = 0; p + 6 <= data.length;) {
    const type = data.toString('latin1', p, p + 4);
    const len = data.readUInt16LE(p + 4);
    out.push({ type, data: data.subarray(p + 6, p + 6 + len) });
    p += 6 + len;
  }
  return out;
}

function editorId(buf, r) {
  const eid = subrecords(recordData(buf, r)).find((s) => s.type === 'EDID');
  return eid ? eid.data.toString('latin1').replace(/\0.*$/, '') : '';
}

const key = (r) => `${r.type}:${r.id & 0xffffff}`;

/** Facts about master plugins, read once per sync. */
function createMasterInfo(dirs) {
  const cache = new Map();
  return (name) => {
    const lower = name.toLowerCase();
    if (cache.has(lower)) return cache.get(lower);
    let info = { found: false, light: /\.esl$/i.test(name), ownIds: new Set(), masters: [] };
    for (const dir of dirs.filter(Boolean)) {
      const p = path.join(dir, name);
      if (!fs.existsSync(p)) continue;
      const buf = fs.readFileSync(p);
      const h = parseHeader(buf);
      const own = new Set();
      for (const r of listRecords(buf)) if ((r.id >>> 24) === h.masters.length) own.add(r.id & 0xffffff);
      info = { found: true, light: info.light || !!(h.flags & LIGHT_FLAG), ownIds: own, masters: h.masters };
      break;
    }
    cache.set(lower, info);
    return info;
  };
}

// ─── Checks ──────────────────────────────────────────────────────────────────

/** Name a record's form id points at under a master list: a master, or '(own)'. */
function ownerUnder(masters, id) {
  const top = id >>> 24;
  if (top < masters.length) return masters[top];
  return top === masters.length ? '(own)' : null; // past own: numbered against a longer list
}

/** type+local id → master name in the last good copy (null when ambiguous). */
function ownersByKey(buf) {
  const h = parseHeader(buf);
  const map = new Map();
  for (const r of listRecords(buf)) {
    const k = key(r);
    const n = ownerUnder(h.masters, r.id);
    map.set(k, map.has(k) && map.get(k) !== n ? null : n);
  }
  return map;
}

function lightProblems(buf, masters, records, masterInfo) {
  return records.filter((r) => {
    const top = r.id >>> 24;
    return top < masters.length && masterInfo(masters[top]).light && (r.id & 0xffffff) > 0xfff;
  });
}

/**
 * +1 per record whose master matches the last good copy, -1 per one that does
 * not. Records the good copy cannot place (the same local id under two
 * masters) count +1 when the master at their slot really defines them.
 */
function scoreList(masters, records, goodOwners, masterInfo = null) {
  let score = 0;
  for (const r of records) {
    const n = ownerUnder(masters, r.id);
    if (n === null) { score -= 5; continue; }
    const g = goodOwners.get(key(r));
    if (g === undefined || g === null) {
      if (masterInfo && n !== '(own)' && masterInfo(n).ownIds.has(r.id & 0xffffff)) score += 1;
      continue;
    }
    score += g === n ? 1 : -1;
  }
  return score;
}

/** How far a list strays from the good copy's master order (lower is closer). */
function orderDistance(list, goodMasters) {
  const pos = new Map(goodMasters.map((m, i) => [m.toLowerCase(), i]));
  const seq = list.map((m) => pos.get(m.toLowerCase())).filter((p) => p !== undefined);
  let out = 0;
  for (let i = 0; i < seq.length; i++) for (let j = i + 1; j < seq.length; j++) if (seq[i] > seq[j]) out++;
  return out;
}

/**
 * Slots whose records clearly belonged to another master in the last good
 * copy. Records the slot's master really defines are never counted.
 */
function driftedSlots(masters, records, goodOwners, masterInfo) {
  const votes = new Map();
  for (const r of records) {
    const g = goodOwners.get(key(r));
    if (g === undefined || g === null) continue;
    const top = r.id >>> 24;
    if (top < masters.length && masterInfo(masters[top]).ownIds.has(r.id & 0xffffff)) continue;
    if (!votes.has(top)) votes.set(top, new Map());
    const v = votes.get(top);
    v.set(g, (v.get(g) || 0) + 1);
  }
  const out = [];
  for (const [top, v] of votes) {
    const total = [...v.values()].reduce((a, b) => a + b, 0);
    const [winner, count] = [...v.entries()].sort((a, b) => b[1] - a[1])[0];
    const current = ownerUnder(masters, top << 24);
    if (winner !== current && count >= 3 && count / total >= 0.8) out.push({ slot: top, current, expected: winner, records: count });
  }
  return out.sort((a, b) => a.slot - b.slot);
}

/** Base objects of placed references that do not exist where their form id says. */
function brokenBaseRefs(buf, masters, records, masterInfo) {
  const inFile = new Set(records.map((r) => r.id));
  let bad = 0;
  for (const r of records) {
    if (!PLACED.has(r.type)) continue;
    const name = subrecords(recordData(buf, r)).find((s) => s.type === 'NAME' && s.data.length === 4);
    if (!name) continue;
    const f = name.data.readUInt32LE(0) >>> 0;
    if (inFile.has(f)) continue;
    const top = f >>> 24;
    if (top < masters.length && masterInfo(masters[top]).ownIds.has(f & 0xffffff)) continue;
    bad++;
  }
  return bad;
}

// ─── Repairs ─────────────────────────────────────────────────────────────────

function withMasters(buf, masters) {
  const h = parseHeader(buf);
  const firstMast = h.subs.findIndex((s) => s.type === 'MAST');
  let lastMast = -1;
  h.subs.forEach((s, i) => { if (s.type === 'MAST' || s.type === 'DATA') lastMast = i; });
  const before = firstMast === -1 ? h.subs : h.subs.slice(0, firstMast);
  const after = firstMast === -1 ? [] : h.subs.slice(lastMast + 1);
  const mast = masters.map((m) => {
    const name = Buffer.from(`${m}\0`, 'latin1');
    const head = Buffer.alloc(6); head.write('MAST', 0, 'latin1'); head.writeUInt16LE(name.length, 4);
    const data = Buffer.alloc(14); data.write('DATA', 0, 'latin1'); data.writeUInt16LE(8, 4);
    return Buffer.concat([head, name, data]);
  });
  const body = Buffer.concat([...before.map((s) => s.raw), ...mast, ...after.map((s) => s.raw)]);
  const top = Buffer.from(buf.subarray(0, 24));
  top.writeUInt32LE(body.length, 4);
  return Buffer.concat([top, body, buf.subarray(24 + h.size)]);
}

/**
 * The master list the records were numbered against: the header list with
 * masters the CK dropped put back where the records say they belong.
 */
function realignMasters(masters, records, good, goodOwners, masterInfo = null) {
  let best = { list: masters, score: scoreList(masters, records, goodOwners, masterInfo) };
  const lower = (l) => new Set(l.map((m) => m.toLowerCase()));
  for (let round = 0; round < 4; round++) {
    const have = lower(best.list);
    const dropped = good.masters.filter((m) => !have.has(m.toLowerCase()));
    let next = null;
    for (const d of dropped) {
      for (let at = 0; at <= best.list.length; at++) {
        const list = [...best.list.slice(0, at), d, ...best.list.slice(at)];
        const score = scoreList(list, records, goodOwners, masterInfo);
        const dist = orderDistance(list, good.masters);
        const bar = next || best;
        // Equal scores: keep the good copy's order rather than the first free slot.
        if (score > bar.score || (next && score === next.score && dist < next.dist)) next = { list, score, dist };
      }
    }
    if (!next) break;
    best = next;
  }
  return best.list;
}

/** Form ids (4-byte aligned values in record data) that point into `slot`. */
function referencesInto(buf, records, slot) {
  const out = new Set();
  for (const r of records) {
    for (const s of subrecords(recordData(buf, r))) {
      for (let p = 0; p + 4 <= s.data.length; p += 4) {
        const v = s.data.readUInt32LE(p) >>> 0;
        if ((v >>> 24) === slot && v !== 0) out.add(v & 0xffffff);
      }
    }
  }
  return out;
}

/**
 * Slots of light masters that hold only the plugin's own records: renamed to
 * an unused full plugin that loads earlier and defines none of those ids.
 */
function moveOffLightSlots(buf, masters, records, masterInfo, loadOrder, self) {
  const list = [...masters];
  const renamed = [];
  const selfAt = loadOrder.findIndex((p) => p.toLowerCase() === self.toLowerCase());
  for (let slot = 0; slot < list.length; slot++) {
    const info = masterInfo(list[slot]);
    if (!info.light) continue;
    const under = records.filter((r) => (r.id >>> 24) === slot);
    if (!under.some((r) => (r.id & 0xffffff) > 0xfff)) continue;
    const lows = new Set(under.map((r) => r.id & 0xffffff));
    const refs = referencesInto(buf, records, slot);
    const real = [...lows, ...refs].filter((l) => info.ownIds.has(l));
    if (real.length > 0) continue; // the slot is really used: cannot be moved safely
    const used = new Set(list.map((m) => m.toLowerCase()));
    const candidates = loadOrder
      .filter((p, i) => (selfAt === -1 || i < selfAt) && !used.has(p.toLowerCase()) && /\.es[mp]$/i.test(p))
      .map((p) => ({ p, info: masterInfo(p) }))
      // Never another OATHBOUND plugin or anything that needs this plugin: that would loop.
      .filter(({ p }) => !/^oathbound/i.test(p))
      .filter(({ info: c }) => c.found && !c.light && !c.masters.some((m) => m.toLowerCase() === self.toLowerCase()))
      .filter(({ info: c }) => ![...lows, ...refs].some((l) => c.ownIds.has(l)))
      .sort((a, b) => a.info.ownIds.size - b.info.ownIds.size);
    if (candidates.length === 0) continue;
    renamed.push({ slot, from: list[slot], to: candidates[0].p, records: under.length });
    list[slot] = candidates[0].p;
  }
  return { list, renamed };
}

// ─── Entry point ─────────────────────────────────────────────────────────────

/**
 * @param {{buf:Buffer, name:string, good?:Buffer|null, dirs:string[], loadOrder?:string[]}} input
 * @returns {{ok:boolean, buf:Buffer, changed:boolean, notes:string[], problems:string[]}}
 */
function checkPlugin({ buf, name, good = null, dirs, loadOrder = [], masterInfo: shared = null }) {
  const masterInfo = shared || createMasterInfo(dirs);
  const notes = [];
  const records = listRecords(buf);
  let masters = parseHeader(buf).masters;
  const goodOwners = good ? ownersByKey(good) : null;

  if (good) {
    const goodHeader = parseHeader(good);
    const pastOwn = records.some((r) => (r.id >>> 24) > masters.length);
    const drift = driftedSlots(masters, records, goodOwners, masterInfo);
    if (pastOwn || drift.length > 0) {
      const fixed = realignMasters(masters, records, goodHeader, goodOwners, masterInfo);
      if (fixed !== masters) {
        const added = fixed.filter((m) => !masters.includes(m));
        notes.push(`master list realigned: ${added.map((m) => `${m} back at slot 0x${fixed.indexOf(m).toString(16)}`).join(', ')}`);
        masters = fixed;
      }
    }
  }

  const moved = moveOffLightSlots(buf, masters, records, masterInfo, loadOrder, name);
  for (const m of moved.renamed) {
    notes.push(`${m.records} own record(s) under light plugin ${m.from} (slot 0x${m.slot.toString(16)}) moved to ${m.to}`);
  }
  masters = moved.list;

  const problems = [];
  if (records.some((r) => (r.id >>> 24) > masters.length)) {
    problems.push('records are numbered against a longer master list than the header has, and it could not be rebuilt');
  }
  if (goodOwners) {
    for (const d of driftedSlots(masters, records, goodOwners, masterInfo)) {
      problems.push(`slot 0x${d.slot.toString(16)} says ${d.current} but its ${d.records} record(s) belonged to ${d.expected}`);
    }
  }
  const light = lightProblems(buf, masters, records, masterInfo);
  if (light.length > 0) {
    const byMaster = new Map();
    for (const r of light) {
      const m = masters[r.id >>> 24];
      if (!byMaster.has(m)) byMaster.set(m, []);
      byMaster.get(m).push(r);
    }
    for (const [m, rs] of byMaster) {
      const sample = rs.slice(0, 8).map((r) => `${r.type} ${(r.id >>> 0).toString(16).padStart(8, '0')}${editorId(buf, r) ? ` ${editorId(buf, r)}` : ''}`);
      problems.push(`${rs.length} record(s) under light plugin ${m}: ${sample.join(', ')}${rs.length > 8 ? ', ...' : ''}`);
    }
  }

  const original = parseHeader(buf).masters;
  const changed = masters.length !== original.length || masters.some((m, i) => m !== original[i]);
  const out = changed ? withMasters(buf, masters) : buf;
  if (problems.length === 0 && changed) {
    const before = good ? brokenBaseRefs(good, parseHeader(good).masters, listRecords(good), masterInfo) : 0;
    const after = brokenBaseRefs(out, masters, records, masterInfo);
    if (after > before) problems.push(`after the repair ${after} placed reference(s) point at missing base objects (the last good copy had ${before})`);
    else notes.push(`all placed references resolve (${after} unresolved, last good copy ${before})`);
  }
  return { ok: problems.length === 0, buf: out, changed, notes, problems };
}

// ─── Sync step ───────────────────────────────────────────────────────────────

const crypto = require('crypto');
/**
 * Links a Creation Kit save has dropped before. The carpentry bench finds its
 * recipes by this keyword; without it the bench opens empty.
 */
const REQUIRED_KEYWORDS = [
  { plugin: 'Oathbound_Core.esp', type: 'FURN', edid: 'OB_CarpentryBench', master: 'Oathbound_Armor.esp', local: 0x80f }
];

/** Puts back the keywords in REQUIRED_KEYWORDS that a record of this plugin lost. */
function restoreKeywords(buf, name) {
  const notes = [];
  const problems = [];
  for (const want of REQUIRED_KEYWORDS) {
    if (want.plugin.toLowerCase() !== name.toLowerCase()) continue;
    const { masters } = parseHeader(buf);
    const r = listRecords(buf).find((x) => x.type === want.type && editorId(buf, x) === want.edid);
    if (!r) continue;
    const slot = masters.findIndex((m) => m.toLowerCase() === want.master.toLowerCase());
    if (slot < 0) { problems.push(`${want.edid} needs a keyword of ${want.master}, which is not a master any more`); continue; }
    const id = ((slot << 24) | want.local) >>> 0;
    const data = recordData(buf, r);
    const subs = [];
    for (let p = 0; p + 6 <= data.length;) {
      const len = data.readUInt16LE(p + 4);
      subs.push({ type: data.toString('latin1', p, p + 4), data: data.subarray(p + 6, p + 6 + len) });
      p += 6 + len;
    }
    const kwda = subs.find((x) => x.type === 'KWDA');
    const ids = [];
    if (kwda) for (let o = 0; o + 4 <= kwda.data.length; o += 4) ids.push(kwda.data.readUInt32LE(o));
    if (ids.includes(id)) continue;
    if (!kwda) { problems.push(`${want.edid} has no keywords at all`); continue; }
    ids.push(id);
    const list = Buffer.alloc(ids.length * 4);
    ids.forEach((v, i) => list.writeUInt32LE(v, i * 4));
    kwda.data = list;
    const size = Buffer.alloc(4);
    size.writeUInt32LE(ids.length, 0);
    subs.find((x) => x.type === 'KSIZ').data = size;
    const body = Buffer.concat(subs.map((x) => {
      const h = Buffer.alloc(6);
      h.write(x.type, 0, 'latin1');
      h.writeUInt16LE(x.data.length, 4);
      return Buffer.concat([h, x.data]);
    }));
    buf = replaceRecord(buf, r, body);
    notes.push(`${want.edid}: put back the keyword a save had dropped`);
  }
  return { buf, notes, problems };
}

/** False when restoreKeywords has something to repair or report. */
function keywordsKept(buf, name) {
  const r = restoreKeywords(buf, name);
  return r.notes.length === 0 && r.problems.length === 0;
}

/** The plugin with one record's fields replaced (stored uncompressed) and every group around it resized. */
function replaceRecord(buf, r, body) {
  const head = Buffer.from(buf.subarray(r.offset, r.offset + 24));
  head.writeUInt32LE(body.length, 4);
  head.writeUInt32LE((r.flags & ~COMPRESSED_FLAG) >>> 0, 8);
  const delta = body.length - r.size;
  const out = Buffer.concat([buf.subarray(0, r.offset), head, body, buf.subarray(r.offset + 24 + r.size)]);
  let at = 24 + buf.readUInt32LE(4);
  while (at < r.offset) {
    const size = buf.readUInt32LE(at + 4);
    if (buf.toString('latin1', at, at + 4) !== 'GRUP') { at += 24 + size; continue; }
    if (r.offset < at + size) { out.writeUInt32LE(size + delta, at + 4); at += 24; } else at += size;
  }
  return out;
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

/**
 * Runs before the client-mods manifest is built. For every Oathbound_* plugin
 * in client-mods:
 *   - takes the Creation Kit's copy from ckDataDir when it is newer (this PC);
 *   - checks it against the last copy that passed (goodDir) and repairs what
 *     it can; the repaired file also goes back to ckDataDir (old one kept as
 *     .bak-guard-<stamp>) so the next CK session starts from it;
 *   - throws, naming the records, when it cannot repair: nothing is shipped.
 * @returns {{name:string, pulled:boolean, changed:boolean, notes:string[]}[]}
 */
function guardPlugins({ clientModsDir, ckDataDir = null, goodDir, dirs, loadOrder = [], check = false, log = () => {} }) {
  const names = fs.readdirSync(clientModsDir).filter((n) => /^oathbound.*\.es[mp]$/i.test(n));
  if (names.length === 0) return [];
  const masterInfo = createMasterInfo([clientModsDir, ...dirs]);
  const results = [];
  const failures = [];
  for (const name of names) {
    const shipped = path.join(clientModsDir, name);
    const ck = ckDataDir ? path.join(ckDataDir, name) : null;
    let buf = fs.readFileSync(shipped);
    let pulled = false;
    if (ck && fs.existsSync(ck) && fs.statSync(ck).mtimeMs > fs.statSync(shipped).mtimeMs) {
      const ckBuf = fs.readFileSync(ck);
      if (sha(ckBuf) !== sha(buf)) { buf = ckBuf; pulled = true; }
    }
    const goodPath = path.join(goodDir, name);
    // No last good copy yet: the copy being shipped now is the best reference.
    const good = fs.existsSync(goodPath) ? fs.readFileSync(goodPath) : (pulled ? fs.readFileSync(shipped) : null);
    // A last good copy from before a keyword was required is repaired too.
    if (good && sha(good) === sha(buf) && keywordsKept(buf, name)) { results.push({ name, pulled, changed: false, notes: [] }); continue; }

    let r;
    try {
      r = checkPlugin({ buf, name, good, dirs, loadOrder, masterInfo });
    } catch (err) {
      failures.push(`${name}: could not be read (${err.message})`);
      continue;
    }
    if (!r.ok) {
      failures.push(`${name}${pulled ? ' (Creation Kit save)' : ''}:\n    ${r.problems.join('\n    ')}`);
      continue;
    }
    const kept = restoreKeywords(r.buf, name);
    if (kept.problems.length > 0) {
      failures.push(`${name}:\n    ${kept.problems.join('\n    ')}`);
      continue;
    }
    if (kept.notes.length > 0) r = { ...r, buf: kept.buf, changed: true, notes: [...r.notes, ...kept.notes] };
    // The CK writes every plugin loaded in the session as a master; keep only
    // the ones the records use (masterPrune.js), so the plugin does not need
    // plugins that load after it. Lazy require: masterPrune uses this file.
    try {
      const p = require('./masterPrune').pruneMasters(r.buf);
      if (p.changed) r = { ...r, buf: p.buf, changed: true, notes: [...r.notes, `masters ${p.before} -> ${p.after}: dropped the ones no record uses`] };
    } catch (err) {
      failures.push(`${name}: master cleanup failed (${err.message})`);
      continue;
    }
    if (pulled) log(`[plugin-guard] ${name}: newer Creation Kit save taken from ${ckDataDir}`);
    for (const n of r.notes) log(`[plugin-guard] ${name}: ${n}`);
    if (!check) {
      const writeBack = r.changed && ck && fs.existsSync(ck) && sha(fs.readFileSync(ck)) === sha(buf);
      if (writeBack) {
        try { fs.closeSync(fs.openSync(ck, 'r+')); } catch (err) {
          failures.push(`${name}: the repair is ready but ${ck} is locked (${err.code}). Close the Creation Kit and run the sync again.`);
          continue;
        }
      }
      if (pulled || r.changed) fs.writeFileSync(shipped, r.buf);
      if (writeBack) {
        fs.copyFileSync(ck, `${ck}.bak-guard-${stamp()}`);
        fs.writeFileSync(ck, r.buf);
        log(`[plugin-guard] ${name}: repaired copy written back to the Creation Kit's Data folder`);
      }
      fs.mkdirSync(goodDir, { recursive: true });
      fs.writeFileSync(goodPath, r.buf);
    }
    results.push({ name, pulled, changed: r.changed, notes: r.notes });
  }
  if (failures.length > 0) {
    throw new Error(`plugin check failed, nothing was shipped:\n  ${failures.join('\n  ')}\n` +
      'Open the plugin in the Creation Kit and delete or recreate the records listed, or send this message for a hand repair.');
  }
  return results;
}


/**
 * Every Oathbound plugin must load after all its masters. When one does not,
 * it is moved to just after its last master, but only when that keeps every
 * load index: the plugins it passes are all of the other kind (light vs full,
 * numbered apart) and none of them needs it. Otherwise nothing is moved and
 * the problem is reported.
 * @returns {{order:string[], moves:string[], problems:string[]}}
 */
function orderAfterMasters({ clientModsDir, dirs = [], loadOrder = [] }) {
  const order = [...loadOrder];
  const moves = [];
  const problems = [];
  const info = createMasterInfo([clientModsDir, ...dirs]);
  const at = (n) => order.findIndex((p) => p.toLowerCase() === n.toLowerCase());
  for (const name of loadOrder.filter((p) => /^oathbound.*.es[mpl]$/i.test(p))) {
    const self = info(name);
    if (!self.found) continue;
    const from = at(name);
    const late = self.masters.filter((m) => at(m) > from);
    if (late.length === 0) continue;
    const to = Math.max(...late.map(at));
    const passed = order.slice(from + 1, to + 1);
    const blockers = passed.filter((p) => { const i = info(p); return i.light === self.light || i.masters.some((m) => m.toLowerCase() === name.toLowerCase()); });
    if (blockers.length > 0) {
      problems.push(`${name} needs ${late.join(', ')}, which load after it; moving it would shift ${blockers.join(', ')}. Move it in the load order by hand.`);
      continue;
    }
    order.splice(from, 1);
    order.splice(to, 0, name);
    moves.push(`${name} moved after ${order[to - 1]} (it needs ${late.join(', ')}); load indexes unchanged`);
  }
  return { order, moves, problems };
}

module.exports = { checkPlugin, guardPlugins, restoreKeywords, orderAfterMasters, parseHeader, listRecords, withMasters };
