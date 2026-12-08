/**
 * Downgrade a Steam Skyrim AE install to 1.6.1170, the build SKSE 2.2.6 and
 * the server use.
 *
 * Bethesda's files can only come from Steam, with the player's own copy. The
 * player's own Steam client downloads them: `steam.exe -console
 * +download_depot <app> <depot> <manifest>` puts each 1.6.1170 depot in
 * <Steam>/steamapps/content/app_489830/depot_<id>. Steam is already logged in,
 * so the launcher never asks for a password or a Steam Guard code.
 *
 * Then, with Steam closed: the downloaded SkyrimSE.exe is checked against the
 * 1.6.1170 hash, SkyrimSE.exe and the five masters are backed up, the depots
 * are copied over the game folder (robocopy; once more as administrator if
 * the folder is protected), and the app manifest is set to build 1.6.1170,
 * "only update when I launch it", read-only, so Steam does not update it back.
 *
 * Pure Node (no Electron) so it can be unit-tested; main.ts wires it to IPC.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { SKYRIM_1170_SHA256, sha256File } from './skse-install.mjs';

/** Steam app 489830 (Skyrim SE/AE) at 1.6.1170 (Nexus "Steam Manifest List", article 6536). */
export const SKYRIM_1170 = Object.freeze({
  app: '489830',
  buildId: '13189953',
  depots: Object.freeze([
    Object.freeze({ id: '489831', manifest: '8442952117333549665', bytes: 7492390909 }),
    Object.freeze({ id: '489832', manifest: '8042843504692938467', bytes: 8566183335 }),
    Object.freeze({ id: '489833', manifest: '1914580699073641964', bytes: 37157144 })
  ])
});

const BACKUP_FILES = ['SkyrimSE.exe', 'Data/Skyrim.esm', 'Data/Update.esm', 'Data/Dawnguard.esm', 'Data/HearthFires.esm', 'Data/Dragonborn.esm'];

export class DowngradeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DowngradeError';
  }
}

function execText(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 30000, maxBuffer: 1 << 20, ...opts }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || '') });
    });
  });
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Steam ───────────────────────────────────────────────────────────────────

/** `reg query HKCU\Software\Valve\Steam /v SteamPath` output → path, or null. */
export function steamPathFromRegOutput(out) {
  const m = /SteamPath\s+REG_\w+\s+(.+)/i.exec(out || '');
  return m ? path.normalize(m[1].trim()) : null;
}

/** Folder holding steam.exe, or null. */
export async function findSteamRoot({ run = execText, exists = fs.existsSync } = {}) {
  const reg = await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
  const candidates = [
    steamPathFromRegOutput(reg.stdout),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Steam'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Steam')
  ].filter(Boolean);
  return candidates.find((dir) => exists(path.join(dir, 'steam.exe'))) || null;
}

export async function isProcessRunning(image, { run = execText } = {}) {
  const r = await run('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/NH', '/FO', 'CSV']);
  return r.stdout.toLowerCase().includes(`"${image.toLowerCase()}"`);
}

/** Asks Steam to exit and waits until steam.exe is gone. */
export async function shutDownSteam({ steamRoot, run = execText, spawnImpl = spawn, sleep = defaultSleep, timeoutMs = 90000, pollMs = 2000 }) {
  if (!(await isProcessRunning('steam.exe', { run }))) return;
  const child = spawnImpl(path.join(steamRoot, 'steam.exe'), ['-shutdown'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref?.();
  for (let waited = 0; waited < timeoutMs; waited += pollMs) {
    await sleep(pollMs);
    if (!(await isProcessRunning('steam.exe', { run }))) return;
  }
  throw new DowngradeError('Steam did not close. Exit Steam yourself (Steam menu > Exit) and try again.');
}

export function depotDir(steamRoot, depotId) {
  return path.join(steamRoot, 'steamapps', 'content', `app_${SKYRIM_1170.app}`, `depot_${depotId}`);
}

/** Has Steam's own client download one depot at a manifest (Steam starts if it is closed). */
export function startDepotDownload({ steamRoot, depot, spawnImpl = spawn }) {
  const child = spawnImpl(path.join(steamRoot, 'steam.exe'),
    ['-console', '+download_depot', SKYRIM_1170.app, depot.id, depot.manifest],
    { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref?.();
}

export function dirBytes(dir) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) total += dirBytes(full);
    else if (e.isFile()) { try { total += fs.statSync(full).size; } catch { /* being written */ } }
  }
  return total;
}

/**
 * Waits until a depot folder holds the depot's full size. Fails when nothing
 * new arrives for `stallMs` (Steam closed, offline, or it refused).
 */
export async function waitForDepot({ dir, bytes, onProgress, sleep = defaultSleep, now = Date.now, pollMs = 3000, stallMs = 10 * 60 * 1000, measure = dirBytes }) {
  let last = -1;
  let lastChange = now();
  for (;;) {
    const size = measure(dir);
    onProgress?.(Math.min(size, bytes));
    if (size >= bytes) return;
    if (size !== last) { last = size; lastChange = now(); }
    else if (now() - lastChange > stallMs) {
      throw new DowngradeError(size === 0
        ? 'Steam did not start the download. Make sure Steam is logged in to the account that owns Skyrim, then try again.'
        : 'The Steam download stopped. Check your connection and that Steam is still open, then try again.');
    }
    await sleep(pollMs);
  }
}

// ─── App manifest ────────────────────────────────────────────────────────────

/** <library>/steamapps for a game folder at <library>/steamapps/common/<game>, or null. */
export function steamappsDirOf(gamePath) {
  const common = path.dirname(path.resolve(gamePath));
  const steamapps = path.dirname(common);
  if (path.basename(common).toLowerCase() !== 'common' || path.basename(steamapps).toLowerCase() !== 'steamapps') return null;
  return steamapps;
}

function setAcfKey(text, key, value) {
  const re = new RegExp(`("${key}"\\s+")[^"]*(")`);
  if (re.test(text)) return text.replace(re, `$1${value}$2`);
  // Missing key: add it right after "appid".
  return text.replace(/("appid"\s+"[^"]*"[^\n]*\n)/, `$1\t"${key}"\t\t"${value}"\n`);
}

/**
 * appmanifest_489830.acf as Steam would write it for an up-to-date 1.6.1170
 * install that only updates when launched from Steam.
 */
export function patchAppManifest(text) {
  let out = text;
  if (!/"AppState"/.test(out)) throw new DowngradeError('The Steam app manifest for Skyrim looks damaged.');
  out = setAcfKey(out, 'StateFlags', '4');
  out = setAcfKey(out, 'buildid', SKYRIM_1170.buildId);
  if (/"TargetBuildID"/.test(out)) out = setAcfKey(out, 'TargetBuildID', SKYRIM_1170.buildId);
  out = setAcfKey(out, 'AutoUpdateBehavior', '1');
  for (const k of ['BytesToDownload', 'BytesDownloaded', 'BytesToStage', 'BytesStaged']) {
    if (new RegExp(`"${k}"`).test(out)) out = setAcfKey(out, k, '0');
  }
  for (const d of SKYRIM_1170.depots) {
    out = out.replace(new RegExp(`("${d.id}"\\s*\\{[^}]*?"manifest"\\s+")\\d+(")`), `$1${d.manifest}$2`);
  }
  return out;
}

function writeAcf(acf, text) {
  try { fs.chmodSync(acf, 0o666); } catch { /* not read-only */ }
  fs.writeFileSync(acf, text);
  fs.chmodSync(acf, 0o444); // read-only: Steam cannot flip it back to "update required"
}

/**
 * Undoes the update lock: the app manifest is writable again and Steam
 * updates Skyrim as usual (it then sees the 1.6.1170 build as out of date).
 * @returns {{changed:boolean, reason?:'not-steam'|'no-manifest'}}
 */
export function restoreSteamUpdates(gamePath) {
  const steamapps = steamappsDirOf(gamePath);
  if (!steamapps) return { changed: false, reason: 'not-steam' };
  const acf = path.join(steamapps, `appmanifest_${SKYRIM_1170.app}.acf`);
  if (!fs.existsSync(acf)) return { changed: false, reason: 'no-manifest' };
  try { fs.chmodSync(acf, 0o666); } catch { /* not read-only */ }
  const text = fs.readFileSync(acf, 'utf8');
  const next = setAcfKey(text, 'AutoUpdateBehavior', '0');
  if (next !== text) fs.writeFileSync(acf, next);
  return { changed: true };
}

// ─── Game files ──────────────────────────────────────────────────────────────

/** Copies SkyrimSE.exe and the masters aside once, before anything changes. */
export function backupGameFiles(gamePath) {
  const dir = path.join(gamePath, 'OATHBOUND_downgrade_backup');
  const saved = [];
  for (const rel of BACKUP_FILES) {
    const from = path.join(gamePath, ...rel.split('/'));
    const to = path.join(dir, ...rel.split('/'));
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    saved.push(rel);
  }
  return { dir, saved };
}

function assertCmdSafe(p) {
  if (/["%^&|<>\r\n]/.test(p)) throw new DowngradeError(`Cannot copy files with this path: ${p}`);
  return p;
}

/** Batch file: robocopy each depot over the game folder, worst exit code to exitFile. */
export function copyScript({ sources, dest, exitFile }) {
  const lines = ['@echo off', 'chcp 65001 >nul', 'set worst=0'];
  for (const src of sources) {
    lines.push(`robocopy "${assertCmdSafe(src)}" "${assertCmdSafe(dest)}" /E /IS /IT /R:2 /W:2 /NFL /NDL /NJH /NJS /NP >nul`);
    lines.push('if %errorlevel% GEQ 8 set worst=%errorlevel%');
  }
  lines.push(`> "${assertCmdSafe(exitFile)}" echo %worst%`, '');
  return lines.join('\r\n');
}

/**
 * Copies the depots over the game folder. A folder under Program Files needs
 * administrator rights: then the same copy runs again elevated (one UAC prompt).
 */
export async function copyDepotsIntoGame({ sources, dest, workDir, run = execText }) {
  fs.mkdirSync(workDir, { recursive: true });
  const script = path.join(workDir, 'copy-1170.cmd');
  const exitFile = path.join(workDir, 'copy-1170-exit.txt');
  fs.writeFileSync(script, copyScript({ sources, dest, exitFile }), 'utf8');
  const readExit = () => { try { return Number.parseInt(fs.readFileSync(exitFile, 'utf8').trim(), 10); } catch { return -1; } };

  fs.rmSync(exitFile, { force: true });
  await run('cmd.exe', ['/d', '/c', script], { timeout: 0 });
  if (readExit() === 0) return { elevated: false };

  fs.rmSync(exitFile, { force: true });
  const ps = `Start-Process -FilePath '${script.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait`;
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 0 });
  const code = readExit();
  if (code === 0) return { elevated: true };
  throw new DowngradeError(code === -1
    ? 'Copying the 1.6.1170 files needs administrator rights. Accept the Windows prompt and try again.'
    : `Copying the 1.6.1170 files into the game folder failed (robocopy ${code}). Close anything using the Skyrim folder and try again.`);
}

// ─── The whole downgrade ─────────────────────────────────────────────────────

/**
 * @param {{gamePath:string, workDir:string, onProgress?:(p:{phase:string, index?:number, count?:number, done?:number, total?:number})=>void,
 *          deps?:object}} opts
 * @returns {Promise<{backupDir:string, warnings:string[]}>}
 */
export async function downgradeThroughSteam({ gamePath, workDir, onProgress, deps = {} }) {
  const run = deps.run || execText;
  const spawnImpl = deps.spawnImpl || spawn;
  const sleep = deps.sleep || defaultSleep;
  const hash = deps.hash || sha256File;
  const copy = deps.copy || copyDepotsIntoGame;
  const wait = deps.waitForDepot || waitForDepot;
  const warnings = [];

  if (!fs.existsSync(path.join(gamePath, 'SkyrimSE.exe'))) throw new DowngradeError('Choose the Skyrim folder that contains SkyrimSE.exe.');
  const steamRoot = await (deps.findSteamRoot || findSteamRoot)({ run });
  if (!steamRoot) throw new DowngradeError('Steam was not found. The downgrade needs the Steam version of Skyrim and Steam installed.');

  const needed = SKYRIM_1170.depots.reduce((s, d) => s + d.bytes, 0);
  const freeBytes = deps.freeBytes || ((p) => { const st = fs.statfsSync(p); return Number(st.bavail) * Number(st.bsize); });
  let free = null;
  try { free = freeBytes(steamRoot); } catch { free = null; }
  if (free !== null && free < needed + 2 ** 30) {
    throw new DowngradeError(`The drive Steam is on needs ${Math.ceil(needed / 2 ** 30) + 1} GB free for the download.`);
  }

  // A fresh Steam start picks up the +download_depot commands reliably.
  onProgress?.({ phase: 'steam-exit' });
  await shutDownSteam({ steamRoot, run, spawnImpl, sleep });
  for (const d of SKYRIM_1170.depots) fs.rmSync(depotDir(steamRoot, d.id), { recursive: true, force: true });

  const count = SKYRIM_1170.depots.length;
  for (let index = 0; index < count; index++) {
    const depot = SKYRIM_1170.depots[index];
    onProgress?.({ phase: 'download', index, count, done: 0, total: depot.bytes });
    startDepotDownload({ steamRoot, depot, spawnImpl });
    await wait({ dir: depotDir(steamRoot, depot.id), bytes: depot.bytes, sleep,
      onProgress: (done) => onProgress?.({ phase: 'download', index, count, done, total: depot.bytes }) });
  }

  onProgress?.({ phase: 'verify' });
  const exeDepot = SKYRIM_1170.depots.find((d) => d.id === '489833');
  let downloadedOk = false;
  try { downloadedOk = (await hash(path.join(depotDir(steamRoot, exeDepot.id), 'SkyrimSE.exe'))) === SKYRIM_1170_SHA256; } catch { downloadedOk = false; }
  if (!downloadedOk) throw new DowngradeError('Steam downloaded a SkyrimSE.exe that is not 1.6.1170. Try again.');

  // Steam closed while files and its manifest change, so it cannot undo them.
  onProgress?.({ phase: 'steam-exit' });
  await shutDownSteam({ steamRoot, run, spawnImpl, sleep });

  onProgress?.({ phase: 'copy' });
  const backup = backupGameFiles(gamePath);
  await copy({ sources: SKYRIM_1170.depots.map((d) => depotDir(steamRoot, d.id)), dest: gamePath, workDir, run });
  let installedOk = false;
  try { installedOk = (await hash(path.join(gamePath, 'SkyrimSE.exe'))) === SKYRIM_1170_SHA256; } catch { installedOk = false; }
  if (!installedOk) throw new DowngradeError('The files were copied but SkyrimSE.exe is still not 1.6.1170. Try again, or ask staff for help.');

  const steamapps = steamappsDirOf(gamePath);
  const acf = steamapps && path.join(steamapps, `appmanifest_${SKYRIM_1170.app}.acf`);
  if (acf && fs.existsSync(acf)) {
    try {
      writeAcf(acf, patchAppManifest(fs.readFileSync(acf, 'utf8')));
    } catch {
      warnings.push('Could not stop Steam from updating Skyrim. In Steam, set Skyrim to "Only update this game when I launch it".');
    }
  } else {
    warnings.push('Steam app manifest not found. In Steam, set Skyrim to "Only update this game when I launch it".');
  }

  for (const d of SKYRIM_1170.depots) {
    try { fs.rmSync(depotDir(steamRoot, d.id), { recursive: true, force: true }); } catch { /* disk space only */ }
  }
  onProgress?.({ phase: 'done' });
  return { backupDir: backup.dir, warnings };
}
