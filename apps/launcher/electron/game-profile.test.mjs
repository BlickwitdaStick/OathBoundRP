import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  profileRoot, profileDocsDir, hasOpenSession, deploySession, undeploySession,
  migrateIntoProfile, seedProfileInis, listProfileGameFiles, resolveDataFile, listSessionData
} from './game-profile.mjs';

function put(base, rel, content = rel) {
  const full = path.join(base, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

/** Every file under dir → content, for byte-for-byte comparison. */
function tree(dir, skip = []) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (skip.some((s) => rel === s || rel.startsWith(`${s}/`))) continue;
      if (e.isDirectory()) walk(full); else out[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

/** A Skyrim folder the way Mereth's launcher leaves it between sessions. */
function merethFolder() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
  const game = path.join(root, 'game');
  const docs = path.join(root, 'docs');
  for (const f of ['SkyrimSE.exe', 'skse64_loader.exe', 'skse64_1_6_1170.dll', 'Skyrim.ccc', 'BStarData/state.json',
    'Data/Skyrim.esm', 'Data/Update.esm', 'Data/ccbgssse001-fish.esm', 'Data/Skyrim - Textures0.bsa',
    'Data/Platform/Plugins/skymp5-client-settings.txt', 'Data/Platform/PluginsNoLoad/auth-data-no-load.js',
    'Data/SKSE/Plugins/EngineFixes.toml', 'Data/SKSE/Plugins/CharGen/preset.jslot']) put(game, f, `mereth:${f}`);
  fs.mkdirSync(path.join(game, 'Data', 'Video'));
  put(docs, 'Skyrim.ini', 'mereth ini');
  put(docs, 'SkyrimPrefs.ini', 'mereth prefs');
  return { game, docs };
}

function ourProfile(game) {
  const p = profileRoot(game);
  for (const f of ['skse64_loader.exe', 'skse64_1_6_1170.dll', 'Data/Oathbound_Core.esm', 'Data/Meshes/x/sword.nif',
    'Data/Platform/Plugins/skymp5-client.js', 'Data/Platform/Plugins/skymp5-client-settings.txt',
    'Data/SKSE/Plugins/SkyrimPlatformImpl.dll', 'Data/Platform/UI/index.html']) put(p, f, `ours:${f}`);
  put(p, 'OATHBOUND_plugins.txt', '*Oathbound_Core.esm');
  put(p, 'skymp_client_version.txt', '1');
  put(profileDocsDir(game), 'SkyrimPrefs.ini', 'our prefs');
}

test('the profile lists game files only, not its bookkeeping', () => {
  const { game } = merethFolder();
  ourProfile(game);
  put(profileRoot(game), 'Data/Big.bsa.oathbound-download-123', 'partial');
  const files = listProfileGameFiles(game).sort();
  assert.ok(files.includes('skse64_loader.exe'));
  assert.ok(files.includes('Data/Oathbound_Core.esm'));
  assert.ok(!files.some((f) => /OATHBOUND_plugins|skymp_client|Documents|download-123/.test(f)));
});

test('a session swaps our files in, sets every Mereth file in Platform/SKSE aside, and puts it all back exactly', () => {
  const { game, docs } = merethFolder();
  ourProfile(game);
  const gameBefore = tree(game, ['OATHBOUND']);
  const docsBefore = tree(docs);
  const profileBefore = tree(profileRoot(game));

  const r = deploySession({ gamePath: game, docsDir: docs });
  assert.ok(hasOpenSession(game));
  assert.equal(r.deployed, 9);
  const live = (rel) => fs.readFileSync(path.join(game, ...rel.split('/')), 'utf8');
  assert.equal(live('Data/Oathbound_Core.esm'), 'ours:Data/Oathbound_Core.esm');
  assert.equal(live('Data/Platform/Plugins/skymp5-client-settings.txt'), 'ours:Data/Platform/Plugins/skymp5-client-settings.txt');
  assert.equal(live('skse64_loader.exe'), 'ours:skse64_loader.exe');
  // Mereth's login and SKSE files are out of the game's reach for the session.
  assert.ok(!fs.existsSync(path.join(game, 'Data/Platform/PluginsNoLoad/auth-data-no-load.js')));
  assert.ok(!fs.existsSync(path.join(game, 'Data/SKSE/Plugins/EngineFixes.toml')));
  assert.equal(fs.readFileSync(path.join(docs, 'SkyrimPrefs.ini'), 'utf8'), 'our prefs');
  assert.equal(fs.readFileSync(path.join(docs, 'Skyrim.ini'), 'utf8'), 'mereth ini', 'no profile copy: left alone');

  // What the game and our client do during the session.
  put(game, 'Data/Platform/PluginsNoLoad/auth-data-no-load.js', 'our login');
  put(game, 'Data/ShaderCache/new.bin', 'cache');
  put(game, 'crash-2026.log', 'log');
  fs.writeFileSync(path.join(docs, 'SkyrimPrefs.ini'), 'our prefs, edited in game');

  const u = undeploySession({ gamePath: game });
  assert.ok(!hasOpenSession(game));
  assert.ok(u.captured >= 2);
  assert.deepEqual(tree(game, ['OATHBOUND']), gameBefore, 'game folder exactly as Mereth left it');
  assert.ok(fs.existsSync(path.join(game, 'Data', 'Video')), 'empty folders that were there stay');
  assert.deepEqual(tree(docs), docsBefore);

  const after = tree(profileRoot(game));
  for (const [rel, content] of Object.entries(profileBefore)) {
    if (rel !== 'Documents/SkyrimPrefs.ini') assert.equal(after[rel], content, rel);
  }
  assert.equal(after['Documents/SkyrimPrefs.ini'], 'our prefs, edited in game');
  assert.equal(after['Data/Platform/PluginsNoLoad/auth-data-no-load.js'], 'our login');
  assert.equal(after['Data/ShaderCache/new.bin'], 'cache');
  assert.equal(after['Logs/crash-2026.log'], 'log');
  assert.ok(!fs.existsSync(path.join(profileRoot(game), '.session')));
});

test('a session left open by a crash is undone, and a second deploy refuses until then', () => {
  const { game, docs } = merethFolder();
  ourProfile(game);
  const gameBefore = tree(game, ['OATHBOUND']);
  deploySession({ gamePath: game, docsDir: docs });
  assert.throws(() => deploySession({ gamePath: game, docsDir: docs }), { code: 'SESSION_OPEN' });
  undeploySession({ gamePath: game });
  assert.deepEqual(tree(game, ['OATHBOUND']), gameBefore);
});

test('a swap cut short halfway is undone without taking the other launcher\'s files', () => {
  const { game, docs } = merethFolder();
  ourProfile(game);
  const gameBefore = tree(game, ['OATHBOUND']);
  // Simulates the log of a crash: the stash of skse64_loader.exe was logged,
  // and the deploy too, but the deploy move never happened.
  const session = path.join(profileRoot(game), '.session');
  fs.mkdirSync(session, { recursive: true });
  fs.writeFileSync(path.join(session, 'snapshot.json'), JSON.stringify({ docsDir: docs, files: Object.keys(gameBefore), dirs: ['Data', 'Data/Video'] }));
  put(path.join(session, 'stash', 'game'), 'skse64_loader.exe', 'mereth:skse64_loader.exe');
  fs.rmSync(path.join(game, 'skse64_loader.exe'));
  fs.writeFileSync(path.join(session, 'ops.log'), [
    JSON.stringify({ k: 'stash', side: 'game', rel: 'skse64_loader.exe' }),
    JSON.stringify({ k: 'deploy', side: 'game', rel: 'skse64_loader.exe' }),
    JSON.stringify({ k: 'stash', side: 'game', rel: 'Data/Skyrim.esm' }) // logged, never moved
  ].join('\n'));
  undeploySession({ gamePath: game });
  assert.deepEqual(tree(game, ['OATHBOUND']), gameBefore);
  assert.equal(fs.readFileSync(path.join(profileRoot(game), 'skse64_loader.exe'), 'utf8'), 'ours:skse64_loader.exe');
  assert.ok(!fs.existsSync(path.join(profileRoot(game), 'Data', 'Skyrim.esm')));
});

test('a file still open keeps the session record so it can be retried', () => {
  const { game, docs } = merethFolder();
  ourProfile(game);
  deploySession({ gamePath: game, docsDir: docs });
  const realRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    // A file open inside a folder moved in whole blocks the folder's move.
    if (/Meshes$|sword\.nif$/.test(String(from))) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    return realRename(from, to);
  };
  try {
    assert.throws(() => undeploySession({ gamePath: game }), { code: 'UNDEPLOY_FAILED' });
    assert.ok(hasOpenSession(game));
  } finally {
    fs.renameSync = realRename;
  }
  undeploySession({ gamePath: game });
  assert.ok(!hasOpenSession(game));
  assert.ok(fs.existsSync(path.join(profileRoot(game), 'Data/Meshes/x/sword.nif')));
});

test('first run moves an older install out of a folder only we use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
  const game = path.join(root, 'game');
  for (const f of ['SkyrimSE.exe', 'Data/Skyrim.esm', 'skse64_loader.exe', 'skse64_1_6_1170.dll',
    'Data/Platform/Plugins/skymp5-client.js', 'Data/SKSE/Plugins/SkyrimPlatformImpl.dll',
    'Data/Oathbound_Core.esm', 'Data/meshes/a.nif', 'OATHBOUND_plugins.txt', 'skymp_client_version.txt',
    'OATHBOUND_RemovedMods/20261101-000000/old.esp']) put(game, f);
  put(game, 'OATHBOUND_server-files.json', JSON.stringify({ files: [{ path: 'Oathbound_Core.esm' }, { path: 'meshes/a.nif' }] }));

  const r = migrateIntoProfile({ gamePath: game });
  assert.equal(r.migrated, true);
  assert.deepEqual(Object.keys(tree(game, ['OATHBOUND'])).sort(), ['Data/Skyrim.esm', 'SkyrimSE.exe']);
  const p = tree(profileRoot(game));
  for (const f of ['skse64_loader.exe', 'Data/Platform/Plugins/skymp5-client.js', 'Data/Oathbound_Core.esm',
    'Data/meshes/a.nif', 'OATHBOUND_plugins.txt', 'OATHBOUND_RemovedMods/20261101-000000/old.esp']) assert.ok(f in p, f);
  assert.equal(migrateIntoProfile({ gamePath: game }).migrated, false, 'runs once');
});

test('first run in a folder Mereth manages leaves its files alone', () => {
  const { game } = merethFolder();
  put(game, 'Data/Oathbound_Core.esm', 'ours');
  put(game, 'OATHBOUND_server-files.json', JSON.stringify({ files: [{ path: 'Oathbound_Core.esm' }] }));
  migrateIntoProfile({ gamePath: game });
  assert.ok(fs.existsSync(path.join(game, 'skse64_loader.exe')));
  assert.ok(fs.existsSync(path.join(game, 'Data/Platform/PluginsNoLoad/auth-data-no-load.js')));
  assert.ok(fs.existsSync(path.join(game, 'Data/SKSE/Plugins/EngineFixes.toml')));
  assert.ok(!fs.existsSync(path.join(game, 'Data/Oathbound_Core.esm')), 'our recorded files still move');
});

test('INIs are seeded once from Documents, and Data reads prefer the profile', () => {
  const { game, docs } = merethFolder();
  ourProfile(game);
  fs.rmSync(path.join(profileDocsDir(game), 'SkyrimPrefs.ini'));
  seedProfileInis({ gamePath: game, docsDir: docs });
  assert.equal(fs.readFileSync(path.join(profileDocsDir(game), 'SkyrimPrefs.ini'), 'utf8'), 'mereth prefs');
  fs.writeFileSync(path.join(docs, 'SkyrimPrefs.ini'), 'changed later');
  seedProfileInis({ gamePath: game, docsDir: docs });
  assert.equal(fs.readFileSync(path.join(profileDocsDir(game), 'SkyrimPrefs.ini'), 'utf8'), 'mereth prefs');

  assert.equal(resolveDataFile(game, 'Oathbound_Core.esm'), path.join(profileRoot(game), 'Data', 'Oathbound_Core.esm'));
  assert.equal(resolveDataFile(game, 'Skyrim.esm'), path.join(game, 'Data', 'Skyrim.esm'));
  const names = listSessionData(game);
  assert.ok(names.includes('Skyrim.esm') && names.includes('Oathbound_Core.esm'));
  assert.equal(names.filter((n) => n.toLowerCase() === 'platform').length, 1);
});
