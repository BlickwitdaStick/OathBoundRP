#!/usr/bin/env node
/**
 * build-nexus-sources.js
 *
 * Builds skymp/config/nexus-sources.json: for each Nexus file listed in
 * skymp/config/nexus-sources.input.json, which of its files are hosted in
 * skymp/client-mods (same size + SHA-256), and under which path.
 *
 * Runs on the owner's PC, where the original archives / unpacked copies are.
 * Reads the manifest sync-client-mods.js wrote (client-mods-manifest.json), so
 * run that first after changing client-mods. File names, versions and sizes
 * come from the public Nexus GraphQL API (no key needed).
 *
 * The launcher matches archive entries by path suffix or name + size and
 * checks every SHA-256 before installing, so a wrong guess here only costs a
 * wasted download — the file then comes from the game server.
 *
 * An entry can also have:
 *   no "local"   the archive is not on this PC: its file list on Nexus is
 *                matched by name + size instead (the launcher still checks the
 *                SHA-256 after downloading);
 *   "edited"     hosted files that are this mod's file with our changes. They
 *                go in as a patch on the author's file (filePatch.js).
 *
 * Usage:
 *   node scripts/build-nexus-sources.js [--root E:/SkyrimRP] [--keep]
 *   --keep leaves mods that are already right alone and only opens the rest.
 *   SEVEN_ZIP=path/to/7za.exe overrides the 7-Zip used to open archives.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const { makePatch } = require('../filePatch');

const GAME_API_DIR = path.resolve(__dirname, '..');
const REPO_DIR = path.resolve(GAME_API_DIR, '..', '..');
const INPUT = path.join(REPO_DIR, 'skymp', 'config', 'nexus-sources.input.json');
const OUTPUT = path.join(REPO_DIR, 'skymp', 'config', 'nexus-sources.json');
const MANIFEST = process.env.CLIENT_MODS_MANIFEST_PATH || path.join(GAME_API_DIR, 'client-mods-manifest.json');
const SEVEN_ZIP = process.env.SEVEN_ZIP ||
  path.join(REPO_DIR, 'apps', 'launcher', 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');

const WINDOWS_TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function resolveLocal(root, local) {
  if (local.startsWith('~/')) return path.join(os.homedir(), local.slice(2));
  return path.isAbsolute(local) ? local : path.join(root, local);
}

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

function sha256File(p) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  const buf = Buffer.alloc(8 * 1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

async function nexusFiles(gameId, modId) {
  const body = { query: `{ modFiles(modId: ${modId}, gameId: ${gameId}) { fileId name version sizeInBytes uri category } }` };
  const res = await fetch('https://api.nexusmods.com/v2/graphql', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`Nexus GraphQL HTTP ${res.status} for mod ${modId}`);
  const j = await res.json();
  if (j.errors) throw new Error(`Nexus GraphQL error for mod ${modId}: ${JSON.stringify(j.errors).slice(0, 200)}`);
  return j.data.modFiles || [];
}

async function nexusContents(gameId, modId, fileId) {
  const query = 'query($f: ModFileContentSearchFilter, $o: Int) { modFileContents(filter: $f, offset: $o, count: 80) { totalCount nodes { filePath fileSize } } }';
  const is = (value) => [{ value, op: 'EQUALS' }];
  const out = [];
  for (;;) {
    const res = await fetch('https://api.nexusmods.com/v2/graphql', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { o: out.length, f: { gameId: is(gameId), modId: is(modId), fileId: is(fileId) } } })
    });
    if (!res.ok) throw new Error(`Nexus GraphQL HTTP ${res.status} for file ${fileId}`);
    const j = await res.json();
    if (j.errors) throw new Error(`Nexus GraphQL error for file ${fileId}: ${JSON.stringify(j.errors).slice(0, 200)}`);
    const page = j.data.modFileContents;
    for (const n of page.nodes) out.push({ src: n.filePath.replace(/\\/g, '/'), size: Number(n.fileSize) });
    if (page.nodes.length === 0 || out.length >= page.totalCount) return out;
  }
}

// Files of an archive we only know by its list. The longest shared path wins
// when two hosted files have the same name and size.
function matchByList(contents, files) {
  const provides = [];
  const key = (p, size) => `${path.posix.basename(p).toLowerCase()}|${size}`;
  const byKey = new Map();
  for (const c of contents) {
    if (!byKey.has(key(c.src, c.size))) byKey.set(key(c.src, c.size), []);
    byKey.get(key(c.src, c.size)).push(c);
  }
  const shared = (a, b) => {
    const x = a.toLowerCase().split('/').reverse();
    const y = b.toLowerCase().split('/').reverse();
    let n = 0;
    while (n < x.length && x[n] === y[n]) n++;
    return n;
  };
  for (const f of files) {
    const hits = byKey.get(key(f.path, f.size)) || [];
    if (hits.length === 0) continue;
    const best = hits.reduce((a, b) => (shared(b.src, f.path) > shared(a.src, f.path) ? b : a));
    provides.push({ src: best.src, path: f.path, sha256: f.sha256 });
  }
  return provides;
}

function unpack(archive, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const fd = fs.openSync(archive, 'r');
  const head = Buffer.alloc(4);
  fs.readSync(fd, head, 0, 4, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') !== 'Rar!') {
    execFileSync(SEVEN_ZIP, ['x', archive, `-o${dir}`, '-y', '-bd'], { stdio: 'ignore' });
    return;
  }
  // Same tool the launcher uses for .rar.
  spawnSync(WINDOWS_TAR, ['-xf', path.relative(dir, archive)], { cwd: dir, stdio: 'ignore' });
}

function safeName(s) {
  return String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 120) || 'file';
}

async function main() {
  const root = arg('--root', 'E:/SkyrimRP');
  const input = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const bySize = new Map();
  for (const f of manifest.files) {
    if (!bySize.has(f.size)) bySize.set(f.size, []);
    bySize.get(f.size).push(f);
  }
  const assigned = new Set();
  const sources = [];
  // The previous recipe: a mod whose local archive is gone keeps its entry as
  // long as the Nexus file is the same and its files are still in the manifest
  // (archives get moved or deleted after install; Nexus still has them).
  let previous = [];
  try { previous = (JSON.parse(fs.readFileSync(OUTPUT, 'utf8')).sources) || []; } catch { previous = []; }
  const byPath = new Map(manifest.files.map(f => [f.path, f]));
  const keep = process.argv.includes('--keep');
  const clientModsDir = process.env.CLIENT_MODS_DIR || path.join(REPO_DIR, 'skymp', 'client-mods');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-sources-'));

  try {
    for (const s of input.sources) {
      if (keep && !s.edited) {
        const old = previous.find(p => p.id === s.id && p.modId === s.modId && p.fileId === s.fileId);
        if (old && old.provides.every(p => byPath.get(p.path)?.sha256 === p.sha256 && !assigned.has(p.path))) {
          for (const p of old.provides) assigned.add(p.path);
          sources.push(old);
          continue;
        }
      }
      const files = await nexusFiles(input.gameId, s.modId);
      const nf = files.find(f => f.fileId === s.fileId);
      if (!nf) { console.log(`SKIP ${s.id}: file ${s.fileId} not on Nexus mod ${s.modId}`); continue; }
      if (nf.category === 'REMOVED' || nf.category === 'DELETED') { console.log(`SKIP ${s.id}: Nexus file is ${nf.category}`); continue; }

      const local = s.local ? resolveLocal(root, s.local) : null;
      if (local && !fs.existsSync(local)) {
        const old = previous.find(p => p.id === s.id && p.modId === s.modId && p.fileId === s.fileId);
        const kept = old ? old.provides.filter(p => byPath.has(p.path) && byPath.get(p.path).sha256 === p.sha256 && !assigned.has(p.path)) : [];
        if (kept.length === 0) { console.log(`SKIP ${s.id}: local copy not found (${local})`); continue; }
        for (const p of kept) assigned.add(p.path);
        sources.push({ ...old, provides: kept });
        console.log(`KEPT ${s.id}: local copy gone; ${kept.length} file(s) from the previous recipe`);
        continue;
      }
      let contentDir = local;
      let localArchiveSize = 0;
      if (local && fs.statSync(local).isFile()) {
        localArchiveSize = fs.statSync(local).size;
        contentDir = path.join(tmpRoot, s.id);
        unpack(local, contentDir);
      }

      const provides = [];
      const editable = new Map();
      if (!local) {
        const list = await nexusContents(input.gameId, s.modId, s.fileId);
        provides.push(...matchByList(list, manifest.files.filter(f => !assigned.has(f.path))));
        for (const p of provides) assigned.add(p.path);
      }
      for (const p of local ? walk(contentDir) : []) {
        if (s.edited) editable.set(path.relative(contentDir, p).split(path.sep).join('/').toLowerCase(), p);
        const size = fs.statSync(p).size;
        const candidates = (bySize.get(size) || []).filter(c => !assigned.has(c.path));
        if (candidates.length === 0) continue;
        const sha = sha256File(p);
        const src = path.relative(contentDir, p).split(path.sep).join('/');
        for (const c of candidates) {
          if (c.sha256 !== sha) continue;
          provides.push({ src, path: c.path, sha256: c.sha256 });
          assigned.add(c.path);
        }
      }
      for (const target of s.edited || []) {
        const f = byPath.get(target);
        if (!f || assigned.has(target)) { console.log(`WARN ${s.id}: ${target} is ${f ? 'the author\'s own copy' : 'not hosted'}, no patch needed`); continue; }
        // The file with the longest matching path in the archive.
        const parts = target.toLowerCase().split('/');
        let hit = null;
        for (let i = 0; i < parts.length && !hit; i++) {
          const tail = parts.slice(i).join('/');
          hit = [...editable].find(([src]) => src === tail || src.endsWith(`/${tail}`));
        }
        if (!hit) { console.log(`WARN ${s.id}: no original for ${target} in the archive`); continue; }
        const original = fs.readFileSync(hit[1]);
        const data = makePatch(original, fs.readFileSync(path.join(clientModsDir, target)));
        if (data.length > f.size / 2) { console.log(`WARN ${s.id}: ${target} shares too little with the original, stays on the server`); continue; }
        provides.push({
          src: path.relative(contentDir, hit[1]).split(path.sep).join('/'), path: target, sha256: f.sha256,
          patch: { size: original.length, sha256: sha256File(hit[1]), data }
        });
        assigned.add(target);
      }
      if (contentDir && contentDir !== local) fs.rmSync(contentDir, { recursive: true, force: true });

      const nexusSize = Number(nf.sizeInBytes) || 0;
      if (localArchiveSize && nexusSize && localArchiveSize !== nexusSize) {
        console.log(`WARN ${s.id}: local archive is ${localArchiveSize} bytes, Nexus file is ${nexusSize}`);
      }
      const uriIsName = nf.uri && !nf.uri.includes('/');
      const ext = path.extname(uriIsName ? nf.uri : local || '') || '.7z';
      const entry = {
        id: s.id,
        name: String(nf.name).replace(/\s+/g, ' ').trim(),
        modId: s.modId,
        fileId: s.fileId,
        version: nf.version || '',
        fileName: uriIsName ? safeName(nf.uri) : `${safeName(nf.name)}-${s.modId}-${s.fileId}${ext}`,
        size: nexusSize || localArchiveSize,
        provides
      };
      const bytes = provides.reduce((sum, p) => sum + (manifest.files.find(f => f.path === p.path)?.size || 0), 0);
      console.log(`${provides.length ? 'OK  ' : 'NONE'} ${s.id}: ${provides.length} file(s), ${(bytes / 1048576).toFixed(1)} MB from a ${(entry.size / 1048576).toFixed(1)} MB archive`);
      if (provides.length > 0) sources.push(entry);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const coveredBytes = manifest.files.filter(f => assigned.has(f.path)).reduce((s, f) => s + f.size, 0);
  const out = {
    '//': 'Generated by apps/game-api/scripts/build-nexus-sources.js from nexus-sources.input.json. Do not edit by hand.',
    generatedAt: new Date().toISOString(),
    game: input.game,
    manifestVersion: manifest.version,
    sources
  };
  fs.writeFileSync(OUTPUT, `${JSON.stringify(out, null, 1)}\n`);
  console.log(`\n${sources.length} Nexus source(s) cover ${assigned.size}/${manifest.files.length} file(s), ` +
    `${(coveredBytes / 1073741824).toFixed(2)} of ${(manifest.totalBytes / 1073741824).toFixed(2)} GB. Wrote ${OUTPUT}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
