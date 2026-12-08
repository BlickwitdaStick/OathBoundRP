/**
 * The OATHBOUND profile: our files live in <game>/OATHBOUND, never in Data/,
 * so the Skyrim folder stays vanilla 1.6.1170 between sessions and can be
 * shared with another server's launcher (Mereth's BStarRP launcher swaps its
 * own profile in the same way).
 *
 * On PLAY the profile is swapped in:
 *   - every file in Data/Platform and Data/SKSE is set aside (both SkyMP
 *     servers keep their client, login and settings there);
 *   - any other file at a path we deploy is set aside;
 *   - the profile's files move into the game folder, and its INIs into
 *     Documents/My Games/Skyrim Special Edition.
 * When Skyrim closes it is swapped out: our files (including what the game
 * wrote during the session) move back into the profile, files the session
 * created are taken along, and everything set aside goes back.
 *
 * Every move is a rename on the same drive, so a swap takes seconds and
 * keeps the other launcher's files byte for byte (and their timestamps).
 * Each move is logged before it happens; a session left open by a crash or a
 * killed launcher is undone by the next launcher start.
 *
 * Pure Node (no Electron) so it can be unit-tested; main.ts wires it in.
 */

import fs from 'node:fs';
import path from 'node:path';

export const PROFILE_DIR = 'OATHBOUND';
export const SESSION_DIR = '.session';
export const LOGS_DIR = 'Logs';
export const DOCS_DIR = 'Documents';
export const PROFILE_MARKER = '.profile';
export const PROFILE_VERSION = 1;

/** INIs the game reads from Documents/My Games/Skyrim Special Edition. */
export const PROFILE_INIS = Object.freeze(['Skyrim.ini', 'SkyrimPrefs.ini']);

/** Folders both SkyMP servers use; emptied for our session. */
export const SHARED_DIRS = Object.freeze(['Data/Platform', 'Data/SKSE']);

/** Profile root files that are our bookkeeping, not game files. */
const STATE_FILE = /^(oathbound_|skymp_)/i;
/** Temp files of a download in progress. */
const PARTIAL = /\.oathbound-download-\d+$/i;

export class ProfileError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ProfileError';
    this.code = code;
    this.details = details;
  }
}

export function profileRoot(gamePath) {
  return path.join(gamePath, PROFILE_DIR);
}

export function profileDocsDir(gamePath) {
  return path.join(profileRoot(gamePath), DOCS_DIR);
}

function sessionDir(gamePath) { return path.join(profileRoot(gamePath), SESSION_DIR); }
function snapshotFile(gamePath) { return path.join(sessionDir(gamePath), 'snapshot.json'); }
function opsFile(gamePath) { return path.join(sessionDir(gamePath), 'ops.log'); }
function deployedFile(gamePath) { return path.join(sessionDir(gamePath), 'deployed'); }
function stashDir(gamePath) { return path.join(sessionDir(gamePath), 'stash'); }

const toRel = (p) => p.split(path.sep).join('/');
const fromRel = (base, rel) => path.join(base, ...rel.split('/'));
const lower = (s) => s.toLowerCase();

/** True while files are swapped in (or a swap was cut short). */
export function hasOpenSession(gamePath) {
  return !!gamePath && fs.existsSync(snapshotFile(gamePath));
}

/** Files under `dir`, as forward-slash paths relative to `base`; `skip` folders are not entered. */
function walkFiles(dir, base, out = [], dirs = null, skip = null) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const rel = toRel(path.relative(base, full));
      if (skip && skip.has(lower(rel))) continue;
      if (dirs) dirs.push(rel);
      walkFiles(full, base, out, dirs, skip);
    } else if (e.isFile()) {
      out.push(toRel(path.relative(base, full)));
    }
  }
  return out;
}

/** Game-folder files: Data/** and the files in the root (no other folders). */
function listGameFiles(gamePath, dirs = null, skip = null) {
  const files = walkFiles(path.join(gamePath, 'Data'), gamePath, [], dirs, skip);
  if (dirs) dirs.push('Data');
  let entries = [];
  try { entries = fs.readdirSync(gamePath, { withFileTypes: true }); } catch { /* empty */ }
  for (const e of entries) if (e.isFile()) files.push(e.name);
  return files;
}

/**
 * What the profile puts in the game folder: Data/** and root files that are
 * not our bookkeeping.
 */
export function listProfileGameFiles(gamePath) {
  const root = profileRoot(gamePath);
  const files = walkFiles(path.join(root, 'Data'), root).filter((f) => !PARTIAL.test(f));
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { /* no profile yet */ }
  for (const e of entries) {
    if (e.isFile() && !STATE_FILE.test(e.name) && !e.name.startsWith('.')) files.push(e.name);
  }
  return files;
}

/** Folders known to exist during one swap, so each is created once. */
let madeDirs = new Set();

/** Rename, or copy + delete across drives (Documents can be elsewhere). */
function moveFile(from, to) {
  const dir = path.dirname(to);
  if (!madeDirs.has(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    madeDirs.add(dir);
  }
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err?.code !== 'EXDEV') throw err;
    fs.copyFileSync(from, to);
    const st = fs.statSync(from);
    try { fs.utimesSync(to, st.atime, st.mtime); } catch { /* timestamps best effort */ }
    fs.unlinkSync(from);
  }
}

/** Removes empty folders under (and including) `dir`, deepest first, except those in `keep`. */
function pruneEmptyDirs(dir, keep = () => false) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) if (e.isDirectory()) pruneEmptyDirs(path.join(dir, e.name), keep);
  if (keep(dir)) return;
  try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); } catch { /* in use */ }
}

/**
 * Where each side of a move lives.
 *   side 'game': real = <game>/<rel>,           profile = <game>/OATHBOUND/<rel>
 *   side 'docs': real = <docs>/<rel>,           profile = <game>/OATHBOUND/Documents/<rel>
 *   stash:       <game>/OATHBOUND/.session/stash/<side>/<rel>
 */
function places(ctx, side, rel) {
  const realBase = side === 'docs' ? ctx.docsDir : ctx.gamePath;
  const profileBase = side === 'docs' ? profileDocsDir(ctx.gamePath) : profileRoot(ctx.gamePath);
  return {
    real: fromRel(realBase, rel),
    profile: fromRel(profileBase, rel),
    stash: fromRel(path.join(stashDir(ctx.gamePath), side), rel),
    realBase
  };
}

function readOps(gamePath) {
  try {
    return fs.readFileSync(opsFile(gamePath), 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Swaps the profile in. Throws when a session is already open (undo it
 * first) or when a move fails; a failed swap is rolled back before throwing.
 * @returns {{deployed:number, setAside:number}}
 */
export function deploySession({ gamePath, docsDir, now = Date.now() }) {
  if (hasOpenSession(gamePath)) {
    throw new ProfileError('SESSION_OPEN', 'The last OATHBOUND session was not swapped out yet.');
  }
  const ctx = { gamePath, docsDir };
  const dirs = [];
  const snapshot = listGameFiles(gamePath, dirs);
  fs.mkdirSync(sessionDir(gamePath), { recursive: true });
  // The snapshot is the session marker: written first, removed last.
  fs.writeFileSync(snapshotFile(gamePath), JSON.stringify({ version: 1, startedAt: now, docsDir, files: snapshot, dirs }));
  // Every move is planned and logged before the first one happens: an undo
  // checks what actually moved, so a log ahead of the disk is safe.
  const shared = SHARED_DIRS.map((d) => `${lower(d)}/`);
  const before = new Set(snapshot.map(lower));
  const ops = [];
  for (const rel of snapshot) {
    if (shared.some((d) => lower(rel).startsWith(d))) ops.push({ k: 'stash', side: 'game', rel });
  }
  const setAsideAlready = new Set(ops.map((o) => lower(o.rel)));
  const deployFile = (rel) => {
    if (before.has(lower(rel)) && !setAsideAlready.has(lower(rel))) ops.push({ k: 'stash', side: 'game', rel });
    ops.push({ k: 'deploy', side: 'game', rel });
  };
  // A profile folder the game folder does not have moves in one rename.
  const root = profileRoot(gamePath);
  const visit = (relDir) => {
    let entries = [];
    try { entries = fs.readdirSync(fromRel(root, relDir), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = `${relDir}/${e.name}`;
      if (e.isDirectory()) {
        if (fs.existsSync(fromRel(gamePath, rel))) visit(rel);
        else ops.push({ k: 'deploy', side: 'game', rel, dir: true });
      } else if (e.isFile() && !PARTIAL.test(e.name)) {
        deployFile(rel);
      }
    }
  };
  visit('Data');
  for (const rel of listProfileGameFiles(gamePath)) if (!rel.includes('/')) deployFile(rel);
  for (const name of PROFILE_INIS) {
    const p = places(ctx, 'docs', name);
    if (!fs.existsSync(p.profile)) continue;
    if (fs.existsSync(p.real)) ops.push({ k: 'stash', side: 'docs', rel: name });
    ops.push({ k: 'deploy', side: 'docs', rel: name });
  }
  fs.writeFileSync(opsFile(gamePath), ops.map((o) => `${JSON.stringify(o)}\n`).join(''));

  let deployed = 0;
  let setAside = 0;
  madeDirs = new Set();
  try {
    for (const op of ops) {
      const p = places(ctx, op.side, op.rel);
      if (op.k === 'stash') {
        moveFile(p.real, p.stash);
        setAside++;
      } else {
        moveFile(p.profile, p.real);
        deployed++;
      }
    }
    fs.writeFileSync(deployedFile(gamePath), String(now));
  } catch (err) {
    try { undeploySession({ gamePath }); } catch { /* the next start retries */ }
    throw new ProfileError('DEPLOY_FAILED', `Could not set up the OATHBOUND files: ${err?.message || err}`, err);
  } finally {
    madeDirs = new Set();
  }
  return { deployed, setAside };
}

/**
 * Swaps the profile out (also undoes a swap cut short by a crash). Files the
 * session created in the game folder go into the profile (Data/ files) or
 * the profile's Logs folder (root files). Keeps the session record and
 * throws when a file cannot be moved (still open), so it can be retried.
 * @returns {{returned:number, restored:number, captured:number}}
 */
export function undeploySession({ gamePath }) {
  if (!hasOpenSession(gamePath)) return { returned: 0, restored: 0, captured: 0 };
  let snap;
  try {
    snap = JSON.parse(fs.readFileSync(snapshotFile(gamePath), 'utf8'));
  } catch {
    throw new ProfileError('SESSION_UNREADABLE', `The OATHBOUND session record in ${sessionDir(gamePath)} cannot be read.`);
  }
  const ctx = { gamePath, docsDir: snap.docsDir };
  const ops = readOps(gamePath);
  const before = new Set((snap.files || []).map(lower));
  const ours = new Set(ops.filter((o) => o.k === 'deploy' && o.side === 'game' && !o.dir).map((o) => lower(o.rel)));
  // Folders moved in whole: whatever is in them now goes back with them.
  const ourDirs = new Set(ops.filter((o) => o.k === 'deploy' && o.dir).map((o) => lower(o.rel)));
  const failed = [];
  let returned = 0;
  let restored = 0;
  let captured = 0;
  const attempt = (rel, fn) => {
    try { fn(); } catch (err) { failed.push(`${rel}: ${err?.message || err}`); }
  };
  madeDirs = new Set();

  // 1. Files the session created (the game's, the client's): ours.
  for (const rel of listGameFiles(gamePath, null, ourDirs)) {
    const key = lower(rel);
    if (before.has(key) || ours.has(key)) continue;
    const isData = key.startsWith('data/');
    const dest = isData ? fromRel(profileRoot(gamePath), rel) : path.join(profileRoot(gamePath), LOGS_DIR, rel);
    attempt(rel, () => { moveFile(fromRel(gamePath, rel), dest); captured++; });
  }

  // 2. Undo the moves, last first.
  for (let i = ops.length - 1; i >= 0; i--) {
    const { k, side, rel } = ops[i];
    const p = places(ctx, side, rel);
    if (k === 'deploy') {
      attempt(rel, () => {
        // Profile still holding it means the move never happened.
        if (fs.existsSync(p.real) && !fs.existsSync(p.profile)) { moveFile(p.real, p.profile); returned++; }
      });
    } else if (k === 'stash') {
      attempt(rel, () => {
        if (!fs.existsSync(p.stash)) return;
        // Written at a set-aside path during the session: ours.
        if (fs.existsSync(p.real)) moveFile(p.real, p.profile);
        moveFile(p.stash, p.real);
        restored++;
      });
    }
  }

  madeDirs = new Set();
  if (failed.length > 0) {
    throw new ProfileError('UNDEPLOY_FAILED', `Could not put back ${failed.length} file(s); close Skyrim and anything using its folder.`, failed);
  }

  // 3. Folders the session created.
  const dirsBefore = new Set((snap.dirs || []).map(lower));
  pruneEmptyDirs(path.join(gamePath, 'Data'), (d) => dirsBefore.has(lower(toRel(path.relative(gamePath, d)))));

  fs.rmSync(sessionDir(gamePath), { recursive: true, force: true });
  return { returned, restored, captured };
}

/**
 * First run with the profile: moves what earlier launchers put straight into
 * the game folder into the profile, so the folder is vanilla afterwards.
 *   - bookkeeping files in the root (OATHBOUND_*, skymp_*) and their folders;
 *   - Data/ files the last server sync recorded (OATHBOUND_server-files.json);
 *   - SKSE, Data/Platform and Data/SKSE, unless another launcher manages the
 *     folder (BStarData/ next to the game): then those are left where they
 *     are, the session swap sets them aside, and Verify Mods fetches ours.
 * Idempotent: a marker in the profile records it ran.
 * @returns {{migrated:boolean, moved:number}}
 */
export function migrateIntoProfile({ gamePath, skseRootFiles = ['skse64_loader.exe', 'skse64_1_6_1170.dll'] }) {
  const root = profileRoot(gamePath);
  const marker = path.join(root, PROFILE_MARKER);
  if (fs.existsSync(marker)) return { migrated: false, moved: 0 };
  if (hasOpenSession(gamePath)) throw new ProfileError('SESSION_OPEN', 'The last OATHBOUND session was not swapped out yet.');
  fs.mkdirSync(root, { recursive: true });
  let moved = 0;
  const take = (rel) => {
    const from = fromRel(gamePath, rel);
    const to = fromRel(root, rel);
    if (!fs.existsSync(from) || fs.existsSync(to)) return;
    moveFile(from, to);
    moved++;
  };

  let rootEntries = [];
  try { rootEntries = fs.readdirSync(gamePath, { withFileTypes: true }); } catch { /* empty */ }
  for (const e of rootEntries) {
    if (STATE_FILE.test(e.name)) {
      const from = path.join(gamePath, e.name);
      const to = path.join(root, e.name);
      if (!fs.existsSync(to)) { fs.renameSync(from, to); moved++; }
    }
  }

  try {
    const state = JSON.parse(fs.readFileSync(path.join(root, 'OATHBOUND_server-files.json'), 'utf8'));
    for (const f of Array.isArray(state?.files) ? state.files : []) {
      if (typeof f?.path === 'string' && !f.path.includes('..')) take(`Data/${f.path}`);
    }
  } catch { /* no sync yet */ }

  const sharedWithAnotherLauncher = fs.existsSync(path.join(gamePath, 'BStarData'));
  if (!sharedWithAnotherLauncher) {
    for (const name of skseRootFiles) take(name);
    for (const dir of SHARED_DIRS) {
      for (const rel of walkFiles(fromRel(gamePath, dir), gamePath)) take(rel);
      pruneEmptyDirs(fromRel(gamePath, dir));
    }
  }

  fs.writeFileSync(marker, JSON.stringify({ version: PROFILE_VERSION, migratedAt: new Date().toISOString(), moved }));
  return { migrated: true, moved };
}

/**
 * Seeds the profile's INIs from the current Documents copies the first time,
 * so the player's resolution and settings carry over.
 */
export function seedProfileInis({ gamePath, docsDir }) {
  const dir = profileDocsDir(gamePath);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of PROFILE_INIS) {
    const to = path.join(dir, name);
    const from = path.join(docsDir, name);
    if (!fs.existsSync(to) && fs.existsSync(from)) fs.copyFileSync(from, to);
  }
  return dir;
}

/**
 * A Data/ file as the game will see it in our session: the profile's copy
 * when there is one, else the game folder's (base game, Creation Club).
 */
export function resolveDataFile(gamePath, name) {
  const mine = path.join(profileRoot(gamePath), 'Data', name);
  return fs.existsSync(mine) ? mine : path.join(gamePath, 'Data', name);
}

/** Top-level Data/ entries in our session: the game folder's plus the profile's. */
export function listSessionData(gamePath) {
  const names = new Map();
  for (const dir of [path.join(gamePath, 'Data'), path.join(profileRoot(gamePath), 'Data')]) {
    try {
      for (const n of fs.readdirSync(dir)) if (!names.has(lower(n))) names.set(lower(n), n);
    } catch { /* missing */ }
  }
  return [...names.values()];
}
