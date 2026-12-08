import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  SKYRIM_1170, backupGameFiles, copyScript, depotDir, downgradeThroughSteam, patchAppManifest,
  steamPathFromRegOutput, steamappsDirOf, restoreSteamUpdates } from './skyrim-downgrade.mjs';
import { SKYRIM_1170_SHA256 } from './skse-install.mjs';

const ACF = [
  '"AppState"',
  '{',
  '\t"appid"\t\t"489830"',
  '\t"Universe"\t\t"1"',
  '\t"name"\t\t"The Elder Scrolls V: Skyrim Special Edition"',
  '\t"StateFlags"\t\t"6"',
  '\t"buildid"\t\t"20145528"',
  '\t"BytesToDownload"\t\t"123456"',
  '\t"AutoUpdateBehavior"\t\t"0"',
  '\t"TargetBuildID"\t\t"20145528"',
  '\t"InstalledDepots"',
  '\t{',
  '\t\t"489831"',
  '\t\t{',
  '\t\t\t"manifest"\t\t"1111111111111111111"',
  '\t\t\t"size"\t\t"7000000000"',
  '\t\t}',
  '\t\t"489832"',
  '\t\t{',
  '\t\t\t"manifest"\t\t"2222222222222222222"',
  '\t\t\t"size"\t\t"8000000000"',
  '\t\t}',
  '\t\t"489833"',
  '\t\t{',
  '\t\t\t"manifest"\t\t"3333333333333333333"',
  '\t\t\t"size"\t\t"37000000"',
  '\t\t}',
  '\t}',
  '}',
  ''
].join('\n');

test('the 1.6.1170 depots and manifests', () => {
  assert.equal(SKYRIM_1170.app, '489830');
  assert.deepEqual(SKYRIM_1170.depots.map((d) => [d.id, d.manifest]), [
    ['489831', '8442952117333549665'],
    ['489832', '8042843504692938467'],
    ['489833', '1914580699073641964']
  ]);
});

test('reads the Steam folder from the registry', () => {
  const out = '\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    c:/program files (x86)/steam\r\n';
  assert.equal(steamPathFromRegOutput(out), path.normalize('c:/program files (x86)/steam'));
  assert.equal(steamPathFromRegOutput('ERROR: not found'), null);
});

test('app manifest becomes 1.6.1170, launch-only updates, nothing left to download', () => {
  const out = patchAppManifest(ACF);
  assert.match(out, /"buildid"\t\t"13189953"/);
  assert.match(out, /"TargetBuildID"\t\t"13189953"/);
  assert.match(out, /"StateFlags"\t\t"4"/);
  assert.match(out, /"AutoUpdateBehavior"\t\t"1"/);
  assert.match(out, /"BytesToDownload"\t\t"0"/);
  for (const d of SKYRIM_1170.depots) assert.ok(out.includes(`"${d.id}"\n\t\t{\n\t\t\t"manifest"\t\t"${d.manifest}"`), d.id);
  assert.match(out, /"size"\t\t"7000000000"/, 'other keys untouched');
  const noAuto = patchAppManifest(ACF.replace('\t"AutoUpdateBehavior"\t\t"0"\n', ''));
  assert.match(noAuto, /"AutoUpdateBehavior"\t\t"1"/, 'added when missing');
  assert.throws(() => patchAppManifest('garbage'));
});

test('finds steamapps from a library game folder only', () => {
  assert.equal(steamappsDirOf('D:/SteamLibrary/steamapps/common/Skyrim Special Edition'), path.resolve('D:/SteamLibrary/steamapps'));
  assert.equal(steamappsDirOf('D:/Games/Skyrim'), null);
});

test('copy script robocopies every depot and records the worst exit code', () => {
  const s = copyScript({ sources: ['C:\\Steam\\a', 'C:\\Steam\\b'], dest: 'D:\\Lib\\common\\Skyrim Special Edition (x86)', exitFile: 'C:\\w\\exit.txt' });
  assert.equal((s.match(/^robocopy /gm) || []).length, 2);
  assert.ok(s.includes('robocopy "C:\\Steam\\a" "D:\\Lib\\common\\Skyrim Special Edition (x86)" /E'));
  assert.ok(s.includes('> "C:\\w\\exit.txt" echo %worst%'));
  assert.throws(() => copyScript({ sources: ['C:\\a&b'], dest: 'x', exitFile: 'y' }));
});

test('backs up the exe and masters once, never twice', () => {
  const game = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-'));
  fs.mkdirSync(path.join(game, 'Data'));
  fs.writeFileSync(path.join(game, 'SkyrimSE.exe'), 'new');
  fs.writeFileSync(path.join(game, 'Data', 'Skyrim.esm'), 'esm');
  assert.deepEqual(backupGameFiles(game).saved, ['SkyrimSE.exe', 'Data/Skyrim.esm']);
  fs.writeFileSync(path.join(game, 'SkyrimSE.exe'), 'downgraded');
  assert.deepEqual(backupGameFiles(game).saved, [], 'the first (original) backup is kept');
  assert.equal(fs.readFileSync(path.join(game, 'OATHBOUND_downgrade_backup', 'SkyrimSE.exe'), 'utf8'), 'new');
});

function fakeSetup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-steam-'));
  const steamRoot = path.join(root, 'Steam');
  fs.mkdirSync(steamRoot, { recursive: true });
  fs.writeFileSync(path.join(steamRoot, 'steam.exe'), '');
  const gamePath = path.join(root, 'Lib', 'steamapps', 'common', 'Skyrim Special Edition');
  fs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(gamePath, 'SkyrimSE.exe'), 'ae');
  const acf = path.join(root, 'Lib', 'steamapps', 'appmanifest_489830.acf');
  fs.writeFileSync(acf, ACF);
  const spawned = [];
  const deps = {
    findSteamRoot: async () => steamRoot,
    freeBytes: () => 64 * 2 ** 30,
    run: async () => ({ code: 0, stdout: 'INFO: No tasks are running which match the specified criteria.' }),
    sleep: async () => {},
    spawnImpl: (exe, args) => { spawned.push([path.basename(exe), ...args]); const c = new EventEmitter(); c.unref = () => {}; return c; },
    waitForDepot: async ({ dir }) => { fs.mkdirSync(dir, { recursive: true }); if (dir.endsWith('depot_489833')) fs.writeFileSync(path.join(dir, 'SkyrimSE.exe'), '1170'); },
    hash: async (file) => (fs.readFileSync(file, 'utf8') === '1170' ? SKYRIM_1170_SHA256 : 'other'),
    copy: async ({ sources, dest }) => { assert.equal(sources.length, 3); fs.copyFileSync(path.join(sources[2], 'SkyrimSE.exe'), path.join(dest, 'SkyrimSE.exe')); }
  };
  return { root, steamRoot, gamePath, acf, spawned, deps };
}

test('downgrade: Steam downloads each depot, files are verified, copied, and Steam is pinned to 1.6.1170', async () => {
  const f = fakeSetup();
  const phases = [];
  const r = await downgradeThroughSteam({ gamePath: f.gamePath, workDir: path.join(f.root, 'work'), deps: f.deps, onProgress: (p) => phases.push(p.phase) });
  assert.deepEqual(f.spawned, SKYRIM_1170.depots.map((d) => ['steam.exe', '-console', '+download_depot', '489830', d.id, d.manifest]),
    'no password anywhere: the logged-in Steam client downloads');
  assert.equal(fs.readFileSync(path.join(f.gamePath, 'SkyrimSE.exe'), 'utf8'), '1170');
  assert.equal(fs.readFileSync(path.join(r.backupDir, 'SkyrimSE.exe'), 'utf8'), 'ae');
  assert.match(fs.readFileSync(f.acf, 'utf8'), /"buildid"\t\t"13189953"/);
  assert.throws(() => fs.writeFileSync(f.acf, 'x'), 'manifest left read-only');
  fs.chmodSync(f.acf, 0o666);
  assert.deepEqual(r.warnings, []);
  assert.ok(!fs.existsSync(depotDir(f.steamRoot, '489831')), 'downloaded depots cleaned up');
  assert.deepEqual([...new Set(phases)], ['steam-exit', 'download', 'verify', 'copy', 'done']);
});

test('downgrade stops before touching the game when Steam sends the wrong exe', async () => {
  const f = fakeSetup();
  f.deps.hash = async () => 'other';
  let copied = false;
  f.deps.copy = async () => { copied = true; };
  await assert.rejects(downgradeThroughSteam({ gamePath: f.gamePath, workDir: path.join(f.root, 'work'), deps: f.deps }), /not 1\.6\.1170/);
  assert.equal(copied, false);
  assert.equal(fs.readFileSync(path.join(f.gamePath, 'SkyrimSE.exe'), 'utf8'), 'ae');
});

test('downgrade refuses when the Steam drive is too full', async () => {
  const f = fakeSetup();
  f.deps.freeBytes = () => 2 ** 30;
  await assert.rejects(downgradeThroughSteam({ gamePath: f.gamePath, workDir: path.join(f.root, 'work'), deps: f.deps }), /GB free/);
  assert.equal(f.spawned.length, 0);
});

test('removing OATHBOUND hands Skyrim updates back to Steam', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steam-'));
  const game = path.join(root, 'steamapps', 'common', 'Skyrim Special Edition');
  fs.mkdirSync(game, { recursive: true });
  const acf = path.join(root, 'steamapps', 'appmanifest_489830.acf');
  const locked = patchAppManifest(['"AppState"', '{', '\t"appid"\t\t"489830"', '\t"AutoUpdateBehavior"\t\t"0"', '}', ''].join('\n'));
  assert.match(locked, /"AutoUpdateBehavior"\s+"1"/);
  fs.writeFileSync(acf, locked);
  fs.chmodSync(acf, 0o444);
  assert.deepEqual(restoreSteamUpdates(game), { changed: true });
  assert.match(fs.readFileSync(acf, 'utf8'), /"AutoUpdateBehavior"\s+"0"/);
  fs.appendFileSync(acf, ''); // writable again: Steam can update it
  assert.equal(restoreSteamUpdates(path.join(root, 'Mereth RP')).reason, 'not-steam');
});
