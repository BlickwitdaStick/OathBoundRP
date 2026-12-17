import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  ServerModsError,
  createHashCache,
  dataPathOf,
  enableServerPlugins,
  orderCreationClub,
  installServerMods,
  planServerModSync,
  recordServerFiles,
  removeRetiredServerFiles,
  REMOVED_MODS_DIR,
  validateManifest
} from './server-mods.mjs';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const FILES = {
  'SkyUI_SE.esp': 'skyui-esp',
  'SkyUI_SE.bsa': 'skyui-bsa-contents',
  'SKSE/Plugins/skee64.dll': 'dll-bytes'
};

function manifestOf(files = FILES, plugins = ['SkyUI_SE.esp']) {
  return {
    formatVersion: 1,
    version: 'v1',
    plugins,
    totalBytes: Object.values(files).reduce((s, c) => s + c.length, 0),
    files: Object.entries(files).map(([p, c]) => ({ path: p, size: c.length, sha256: sha(c) }))
  };
}

let tmp;
let gamePath;
let server;
let baseUrl;
let served; // path -> body the fake game-api returns

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'server-mods-'));
  gamePath = path.join(tmp, 'Skyrim');
  fs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  served = { ...FILES };
  server = http.createServer((req, res) => {
    const prefix = '/client-mods/files/';
    const rel = req.url.startsWith(prefix) ? decodeURIComponent(req.url.slice(prefix.length)) : null;
    if (rel === null || !(rel in served)) { res.statusCode = 404; return res.end(); }
    res.end(served[rel]);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const dataFile = (rel) => path.join(gamePath, 'Data', ...rel.split('/'));

describe('validateManifest', () => {
  test('accepts a well-formed manifest', () => {
    assert.ok(validateManifest(manifestOf()));
  });

  test('refuses anything that could escape Data/ or replace a base-game master', () => {
    const bad = (p) => () => validateManifest(manifestOf({ [p]: 'x' }, []));
    for (const p of ['../evil.dll', 'Skyrim.esm', 'Dawnguard.esm', 'C:/Windows/x.dll', 'a\\b.esp']) {
      assert.throws(bad(p), ServerModsError, p);
    }
  });

  test('accepts the SkyMP client files the server ships', () => {
    for (const p of ['Platform/Distribution/CEF/chrome_100_percent.pak', 'Platform/Plugins/skymp5-client.js',
      'SKSE/Plugins/MpClientPlugin.dll', 'SKSE/Plugins/SkyrimPlatform.dll']) {
      assert.ok(validateManifest(manifestOf({ [p]: 'x' }, [])), p);
    }
  });

  test('refuses duplicates, bad hashes and plugins that are not in the file list', () => {
    const m = manifestOf();
    assert.throws(() => validateManifest({ ...m, files: [...m.files, { ...m.files[0], path: m.files[0].path.toUpperCase() }] }), /Duplicate/);
    assert.throws(() => validateManifest({ ...m, files: [{ ...m.files[0], sha256: 'abc' }] }), /Invalid entry/);
    assert.throws(() => validateManifest({ ...m, plugins: ['Missing.esp'] }), /Invalid plugin/);
    assert.throws(() => validateManifest({ ...m, formatVersion: 2 }), /unknown/);
  });
});

describe('planServerModSync', () => {
  test('force lists every file, even intact ones (Redownload Mods)', async () => {
    fs.writeFileSync(dataFile('SkyUI_SE.esp'), FILES['SkyUI_SE.esp']);
    assert.equal((await planServerModSync({ manifest: manifestOf(), gamePath })).toDownload.length, 2);
    const plan = await planServerModSync({ manifest: manifestOf(), gamePath, force: true });
    assert.equal(plan.toDownload.length, 3);
    assert.equal(plan.totalBytes, manifestOf().totalBytes);
  });

  test('everything missing on a clean install', async () => {
    const plan = await planServerModSync({ manifest: manifestOf(), gamePath });
    assert.equal(plan.toDownload.length, 3);
    assert.equal(plan.upToDate, 0);
    assert.equal(plan.totalBytes, manifestOf().totalBytes);
  });

  test('matching files are up to date; changed or same-size-different files are re-downloaded', async () => {
    fs.writeFileSync(dataFile('SkyUI_SE.esp'), FILES['SkyUI_SE.esp']);
    fs.mkdirSync(path.dirname(dataFile('SKSE/Plugins/skee64.dll')), { recursive: true });
    fs.writeFileSync(dataFile('SKSE/Plugins/skee64.dll'), 'dll-bytez'); // same size, different bytes
    const plan = await planServerModSync({ manifest: manifestOf(), gamePath });
    assert.deepEqual(plan.toDownload.map(f => f.path).sort(), ['SKSE/Plugins/skee64.dll', 'SkyUI_SE.bsa']);
    assert.equal(plan.upToDate, 1);
  });

  test('hash cache skips re-hashing unchanged files (size + mtime)', async () => {
    const cacheFile = path.join(tmp, 'cache.json');
    fs.writeFileSync(dataFile('SkyUI_SE.esp'), FILES['SkyUI_SE.esp']);
    const cache = createHashCache(cacheFile);
    await planServerModSync({ manifest: manifestOf(), gamePath, hashCache: cache });
    cache.save();
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.equal(Object.values(cached)[0].sha256, sha(FILES['SkyUI_SE.esp']));
  });

  test('progress after every file counts the files read in full, none once they are cached', async () => {
    fs.writeFileSync(dataFile('SkyUI_SE.esp'), FILES['SkyUI_SE.esp']);
    const cache = createHashCache(null);
    const first = [];
    await planServerModSync({ manifest: manifestOf(), gamePath, hashCache: cache, onProgress: p => first.push(p) });
    const total = manifestOf().files.length;
    assert.equal(first.length, total);
    assert.deepEqual(first.at(-1), { done: total, total, read: 1 });
    const again = [];
    await planServerModSync({ manifest: manifestOf(), gamePath, hashCache: cache, onProgress: p => again.push(p) });
    assert.equal(again.at(-1).read, 0);
  });
});

describe('installServerMods', () => {
  test('downloads, verifies and installs into Data/, creating folders', async () => {
    const manifest = manifestOf();
    const plan = await planServerModSync({ manifest, gamePath });
    const progress = [];
    const res = await installServerMods({ gamePath, baseUrl, toDownload: plan.toDownload, onProgress: p => progress.push(p) });
    assert.equal(res.installed.length, 3);
    for (const [rel, body] of Object.entries(FILES)) assert.equal(fs.readFileSync(dataFile(rel), 'utf8'), body);
    assert.equal(progress.at(-1).bytesDone, manifest.totalBytes);
    const after = await planServerModSync({ manifest, gamePath });
    assert.equal(after.toDownload.length, 0);
  });

  test('a corrupted download is rejected and the old file stays intact', async () => {
    fs.writeFileSync(dataFile('SkyUI_SE.esp'), 'old-version');
    served['SkyUI_SE.esp'] = 'tampered!'; // same length as the real file
    const manifest = manifestOf();
    const plan = await planServerModSync({ manifest, gamePath });
    await assert.rejects(
      installServerMods({ gamePath, baseUrl, toDownload: plan.toDownload.filter(f => f.path === 'SkyUI_SE.esp') }),
      (e) => e instanceof ServerModsError && e.code === 'VERIFY_FAILED'
    );
    assert.equal(fs.readFileSync(dataFile('SkyUI_SE.esp'), 'utf8'), 'old-version');
    assert.deepEqual(fs.readdirSync(path.join(gamePath, 'Data')).filter(n => n.includes('oathbound-download')), []);
  });

  test('oversized responses are cut off', async () => {
    served['SkyUI_SE.esp'] = 'skyui-esp-and-a-lot-more';
    const plan = await planServerModSync({ manifest: manifestOf(), gamePath });
    await assert.rejects(
      installServerMods({ gamePath, baseUrl, toDownload: plan.toDownload.filter(f => f.path === 'SkyUI_SE.esp') }),
      /larger than the manifest/
    );
  });

  test('a busy server (429 + Retry-After) is retried, not fatal', async () => {
    // First two requests for every file get 429; then the server serves normally.
    const busy = new Map();
    const realFetch = globalThis.fetch;
    const waits = [];
    const fetchImpl = async (url) => {
      const n = (busy.get(url) || 0) + 1;
      busy.set(url, n);
      if (n <= 2) return new Response('{"error":"rate_limited"}', { status: 429, headers: { 'Retry-After': '10' } });
      return realFetch(url);
    };
    const plan = await planServerModSync({ manifest: manifestOf(), gamePath });
    const res = await installServerMods({ gamePath, baseUrl, toDownload: plan.toDownload, fetchImpl, sleep: async (ms) => { waits.push(ms); } });
    assert.equal(res.installed.length, 3);
    assert.ok(waits.length === 6 && waits.every(ms => ms === 10000), 'honors Retry-After (10s) twice per file');
  });

  test('gives up after maxAttempts on a server that stays busy', async () => {
    const fetchImpl = async () => new Response('', { status: 503 });
    const plan = await planServerModSync({ manifest: manifestOf(), gamePath });
    await assert.rejects(
      installServerMods({ gamePath, baseUrl, toDownload: plan.toDownload, fetchImpl, sleep: async () => {}, maxAttempts: 3 }),
      (e) => e.code === 'DOWNLOAD_FAILED' && /503/.test(e.message)
    );
  });

  test('HTTP errors surface as DOWNLOAD_FAILED', async () => {
    delete served['SkyUI_SE.bsa'];
    const plan = await planServerModSync({ manifest: manifestOf(), gamePath });
    await assert.rejects(
      installServerMods({ gamePath, baseUrl, toDownload: plan.toDownload.filter(f => f.path === 'SkyUI_SE.bsa') }),
      (e) => e.code === 'DOWNLOAD_FAILED' && /404/.test(e.message)
    );
  });
});

describe('enableServerPlugins', () => {
  function lists(pluginsTxt, loadOrderTxt) {
    fs.writeFileSync(path.join(gamePath, 'OATHBOUND_plugins.txt'), pluginsTxt);
    fs.writeFileSync(path.join(gamePath, 'OATHBOUND_loadorder.txt'), loadOrderTxt);
  }
  const read = (n) => fs.readFileSync(path.join(gamePath, n), 'utf8').split(/\r?\n/).filter(Boolean);

  test('appends the server plugins enabled, in order, after the existing lines', () => {
    lists('*Skyrim.esm\r\n*Update.esm\r\n', 'Skyrim.esm\r\nUpdate.esm\r\n');
    const r = enableServerPlugins({ gamePath, plugins: ['RaceMenu.esp', 'RaceMenuPlugin.esp', 'SkyUI_SE.esp'] });
    assert.equal(r.changed, true);
    assert.deepEqual(read('OATHBOUND_plugins.txt'), ['*Skyrim.esm', '*Update.esm', '*RaceMenu.esp', '*RaceMenuPlugin.esp', '*SkyUI_SE.esp']);
    assert.deepEqual(read('OATHBOUND_loadorder.txt'), ['Skyrim.esm', 'Update.esm', 'RaceMenu.esp', 'RaceMenuPlugin.esp', 'SkyUI_SE.esp']);
    assert.ok(fs.readdirSync(gamePath).some(n => n.startsWith('OATHBOUND_plugins.txt.bak-server-mods-')), 'backed up');
  });

  test('idempotent, and re-enables/reorders a server plugin the user disabled', () => {
    lists('*Skyrim.esm\r\nSkyUI_SE.esp\r\n*Mine.esp\r\n', 'Skyrim.esm\r\nSkyUI_SE.esp\r\nMine.esp\r\n');
    enableServerPlugins({ gamePath, plugins: ['SkyUI_SE.esp'] });
    assert.deepEqual(read('OATHBOUND_plugins.txt'), ['*Skyrim.esm', '*Mine.esp', '*SkyUI_SE.esp']);
    assert.equal(enableServerPlugins({ gamePath, plugins: ['SkyUI_SE.esp'] }).changed, false);
  });

  test('a fresh install gets both lists: the five base masters, then the server plugins', () => {
    assert.equal(enableServerPlugins({ gamePath, plugins: ['_ResourcePack.esl', 'SkyUI_SE.esp'] }).changed, true);
    assert.deepEqual(read('OATHBOUND_plugins.txt'),
      ['*Skyrim.esm', '*Update.esm', '*Dawnguard.esm', '*HearthFires.esm', '*Dragonborn.esm', '*_ResourcePack.esl', '*SkyUI_SE.esp']);
    assert.deepEqual(read('OATHBOUND_loadorder.txt'),
      ['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm', '_ResourcePack.esl', 'SkyUI_SE.esp']);
    assert.equal(enableServerPlugins({ gamePath, plugins: ['_ResourcePack.esl', 'SkyUI_SE.esp'] }).changed, false, 'second run changes nothing');
  });

  test('a renamed server plugin: the old name leaves both lists, the new one is enabled, the player\'s own stay', () => {
    // Lists as a pre-state-file launcher left them (no OATHBOUND_server-plugins.json).
    lists('*Skyrim.esm\r\n*SkyUI_SE.esp\r\n*Mine.esp\r\n*OathboundHoldstone.esp\r\n',
      'Skyrim.esm\r\nSkyUI_SE.esp\r\nMine.esp\r\nOathboundHoldstone.esp\r\n');
    const r = enableServerPlugins({ gamePath, plugins: ['SkyUI_SE.esp', 'Oathbound_Holdstone.esp'] });
    assert.equal(r.changed, true);
    assert.deepEqual(r.removed, ['OathboundHoldstone.esp']);
    assert.deepEqual(read('OATHBOUND_plugins.txt'), ['*Skyrim.esm', '*Mine.esp', '*SkyUI_SE.esp', '*Oathbound_Holdstone.esp']);
    assert.deepEqual(read('OATHBOUND_loadorder.txt'), ['Skyrim.esm', 'Mine.esp', 'SkyUI_SE.esp', 'Oathbound_Holdstone.esp']);
    assert.equal(enableServerPlugins({ gamePath, plugins: ['SkyUI_SE.esp', 'Oathbound_Holdstone.esp'] }).changed, false);
  });

  test('drops a plugin the last sync managed and the server no longer sends; never the player\'s own', () => {
    lists('*Skyrim.esm\r\n*Mine.esp\r\n', 'Skyrim.esm\r\nMine.esp\r\n');
    enableServerPlugins({ gamePath, plugins: ['Old.esp', 'SkyUI_SE.esp'] });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(gamePath, 'OATHBOUND_server-plugins.json'), 'utf8')).plugins,
      ['Old.esp', 'SkyUI_SE.esp']);
    const r = enableServerPlugins({ gamePath, plugins: ['SkyUI_SE.esp'] });
    assert.deepEqual(r.removed, ['Old.esp']);
    assert.deepEqual(read('OATHBOUND_plugins.txt'), ['*Skyrim.esm', '*Mine.esp', '*SkyUI_SE.esp']);
    assert.deepEqual(read('OATHBOUND_loadorder.txt'), ['Skyrim.esm', 'Mine.esp', 'SkyUI_SE.esp']);
  });

  test('a corrupt state file removes nothing extra', () => {
    lists('*Skyrim.esm\r\n*Mine.esp\r\n', 'Skyrim.esm\r\nMine.esp\r\n');
    fs.writeFileSync(path.join(gamePath, 'OATHBOUND_server-plugins.json'), '{not json');
    const r = enableServerPlugins({ gamePath, plugins: ['SkyUI_SE.esp'] });
    assert.deepEqual(r.removed, []);
    assert.deepEqual(read('OATHBOUND_plugins.txt'), ['*Skyrim.esm', '*Mine.esp', '*SkyUI_SE.esp']);
  });
});

describe('base-game plugins (Creation Club masters)', () => {
  const sha64 = 'a'.repeat(64);
  const withBase = () => ({
    ...manifestOf(),
    plugins: ['ccBGSSSE001-Fish.esm', 'SkyUI_SE.esp'],
    basePlugins: [{ name: 'ccBGSSSE001-Fish.esm', size: 10, sha256: sha64 }]
  });

  test('a base plugin may be in the plugin list without being a hosted file', () => {
    assert.ok(validateManifest(withBase()));
  });

  test('unsafe or unknown base entries are refused', () => {
    assert.throws(() => validateManifest({ ...withBase(), basePlugins: [{ name: '../x.esm', size: 1, sha256: sha64 }] }), /base-game plugin/);
    assert.throws(() => validateManifest({ ...withBase(), basePlugins: [] }), /Invalid plugin/);
  });

  test('plan reports base plugins the player lacks (they are never downloaded)', async () => {
    let plan = await planServerModSync({ manifest: withBase(), gamePath });
    assert.deepEqual(plan.missingBase, ['ccBGSSSE001-Fish.esm']);
    assert.ok(!plan.toDownload.some(f => f.path === 'ccBGSSSE001-Fish.esm'));
    fs.writeFileSync(dataFile('ccBGSSSE001-Fish.esm'), 'present');
    plan = await planServerModSync({ manifest: withBase(), gamePath });
    assert.deepEqual(plan.missingBase, []);
  });

  test('enableServerPlugins enables base plugins in manifest order too', () => {
    fs.writeFileSync(path.join(gamePath, 'OATHBOUND_plugins.txt'), '*Skyrim.esm\r\n');
    fs.writeFileSync(path.join(gamePath, 'OATHBOUND_loadorder.txt'), 'Skyrim.esm\r\n');
    enableServerPlugins({ gamePath, plugins: withBase().plugins });
    const lines = fs.readFileSync(path.join(gamePath, 'OATHBOUND_plugins.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
    assert.deepEqual(lines, ['*Skyrim.esm', '*ccBGSSSE001-Fish.esm', '*SkyUI_SE.esp']);
  });
});

describe('files the server stopped sending', () => {
  const put = (rel, body) => {
    const full = path.join(gamePath, 'Data', ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
    return full;
  };
  const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

  test("retired files with the server's hash move to OATHBOUND_RemovedMods; the player's own copies stay", async () => {
    const m = manifestOf();
    m.retiredFiles = [
      { path: 'COTN - Morthal.bsa', sha256: sha('cotn-bsa') },
      { path: 'meshes/cotn/house.nif', sha256: sha('cotn-nif') },
      { path: 'textures/mine.dds', sha256: sha('server-version') }
    ];
    validateManifest(m);
    put('COTN - Morthal.bsa', 'cotn-bsa');
    put('meshes/cotn/house.nif', 'cotn-nif');
    put('textures/mine.dds', 'players-own-edit');
    const r = await removeRetiredServerFiles({ gamePath, manifest: m, now: NOW });
    assert.deepEqual(r.removed.sort(), ['COTN - Morthal.bsa', 'meshes/cotn/house.nif']);
    assert.deepEqual(r.failed, []);
    assert.ok(!fs.existsSync(path.join(gamePath, 'Data', 'COTN - Morthal.bsa')));
    assert.ok(!fs.existsSync(path.join(gamePath, 'Data', 'meshes')), 'emptied folders are removed');
    assert.ok(fs.existsSync(path.join(gamePath, 'Data', 'textures', 'mine.dds')), 'different hash: left alone');
    assert.equal(fs.readFileSync(path.join(r.backupDir, 'meshes', 'cotn', 'house.nif'), 'utf8'), 'cotn-nif');
    assert.ok(r.backupDir.startsWith(path.join(gamePath, REMOVED_MODS_DIR)));
  });

  test('a file the last sync installed and the server dropped is removed; still-listed ones are not', async () => {
    const old = manifestOf({ ...FILES, 'Old.esp': 'old-esp' }, ['SkyUI_SE.esp', 'Old.esp']);
    for (const [p, c] of Object.entries({ ...FILES, 'Old.esp': 'old-esp' })) put(p, c);
    recordServerFiles({ gamePath, manifest: old });
    const r = await removeRetiredServerFiles({ gamePath, manifest: manifestOf(), now: NOW });
    assert.deepEqual(r.removed, ['Old.esp']);
    for (const p of Object.keys(FILES)) assert.ok(fs.existsSync(path.join(gamePath, 'Data', ...p.split('/'))), p);
  });

  test('a retired path the server lists again is kept', async () => {
    const m = manifestOf();
    m.retiredFiles = [{ path: 'SkyUI_SE.esp', sha256: sha('skyui-esp') }];
    put('SkyUI_SE.esp', 'skyui-esp');
    const r = await removeRetiredServerFiles({ gamePath, manifest: m, now: NOW });
    assert.deepEqual(r.removed, []);
    assert.equal(r.backupDir, null);
  });

  test('removed-file folders older than the keep period are deleted', async () => {
    const root = path.join(gamePath, REMOVED_MODS_DIR);
    fs.mkdirSync(path.join(root, '20261101-000000'), { recursive: true });
    fs.mkdirSync(path.join(root, '20261201-000000'), { recursive: true });
    await removeRetiredServerFiles({ gamePath, manifest: manifestOf(), now: NOW });
    assert.deepEqual(fs.readdirSync(root), ['20261201-000000']);
  });

  test('unsafe or base-game retired entries are refused', () => {
    for (const bad of [{ path: '../x.esp', sha256: sha('x') }, { path: 'Skyrim.esm', sha256: sha('x') }, { path: 'a.esp', sha256: 'nope' }]) {
      const m = manifestOf();
      m.retiredFiles = [bad];
      assert.throws(() => validateManifest(m), (e) => e instanceof ServerModsError && e.code === 'INVALID_MANIFEST', bad.path);
    }
  });
});

test('the hash cache follows files moved into the OATHBOUND profile', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-adopt-'));
  const game = path.join(root, 'game');
  const file = path.join(game, 'Data', 'meshes', 'a.nif');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'nif');
  const cacheFile = path.join(root, 'cache.json');
  const cache = createHashCache(cacheFile);
  const sha = await cache.hash(file);
  cache.save();

  const moved = path.join(game, 'OATHBOUND', 'Data', 'meshes', 'a.nif');
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.renameSync(file, moved);
  const again = createHashCache(cacheFile);
  assert.equal(again.adopt(path.join(game, 'Data'), path.join(game, 'OATHBOUND', 'Data')), 1);
  again.save();
  // The cached checksum is used: the file is never read again.
  const realOpen = fs.createReadStream;
  fs.createReadStream = () => { throw new Error('read again'); };
  try {
    assert.equal(await createHashCache(cacheFile).hash(moved), sha);
  } finally {
    fs.createReadStream = realOpen;
  }
});

test('a long hash run saves its progress as it goes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-progress-'));
  const cacheFile = path.join(root, 'cache.json');
  const cache = createHashCache(cacheFile, { saveEvery: 2 });
  for (const n of ['a', 'b', 'c']) {
    fs.writeFileSync(path.join(root, n), n);
    await cache.hash(path.join(root, n));
  }
  // Never saved by hand: the first two were written after the second read.
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(cacheFile, 'utf8'))).length, 2);
});

test('Skyrim.ccc: the profile copy follows the server order, the game folder keeps its own', () => {
  const game = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-'));
  const profile = path.join(game, 'OATHBOUND');
  const own = 'ccBGSSSE001-Fish.esm\r\nccQDRSSE001-SurvivalMode.esl\r\nccBGSSSE037-Curios.esl\r\nccBGSSSE025-AdvDSGS.esm\r\n_ResourcePack.esl\r\nccExtra.esl\r\n';
  fs.writeFileSync(path.join(game, 'Skyrim.ccc'), own);
  const order = ['Skyrim.esm', '_ResourcePack.esl', 'ccbgssse001-fish.esm', 'ccbgssse025-advdsgs.esm', 'ccbgssse037-curios.esl', 'ccQDRSSE001-SurvivalMode.esl'];
  assert.equal(orderCreationClub({ gamePath: game, profilePath: profile, order }).changed, true);
  assert.deepEqual(fs.readFileSync(path.join(profile, 'Skyrim.ccc'), 'utf8').trim().split('\r\n'),
    ['_ResourcePack.esl', 'ccBGSSSE001-Fish.esm', 'ccBGSSSE025-AdvDSGS.esm', 'ccBGSSSE037-Curios.esl', 'ccQDRSSE001-SurvivalMode.esl', 'ccExtra.esl']);
  assert.equal(fs.readFileSync(path.join(game, 'Skyrim.ccc'), 'utf8'), own);
  assert.equal(orderCreationClub({ gamePath: game, profilePath: profile, order }).changed, false, 'unchanged on the next sync');
  fs.unlinkSync(path.join(game, 'Skyrim.ccc'));
  assert.equal(orderCreationClub({ gamePath: path.join(game, 'none'), profilePath: profile, order }).changed, false, 'no Skyrim.ccc, nothing to do');
});

test('Root/ files go next to SkyrimSE.exe, only the Engine Fixes ones', () => {
  const game = path.resolve('C:/Game/OATHBOUND');
  assert.equal(dataPathOf(game, 'Root/tbbmalloc.dll'), path.join(game, 'tbbmalloc.dll'));
  assert.equal(dataPathOf(game, 'Root/d3dx9_42.dll'), path.join(game, 'd3dx9_42.dll'));
  assert.equal(dataPathOf(game, 'SKSE/Plugins/EngineFixes.dll'), path.join(game, 'Data', 'SKSE', 'Plugins', 'EngineFixes.dll'));
  for (const bad of ['Root/SkyrimSE.exe', 'Root/skse64_loader.exe', 'Root/steam_api64.dll', 'Root/sub/tbb.dll', 'Root/../tbb.dll']) {
    assert.throws(() => dataPathOf(game, bad), (e) => e.code === 'PROTECTED_PATH', bad);
  }
});
