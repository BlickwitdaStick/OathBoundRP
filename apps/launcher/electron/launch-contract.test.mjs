import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const electronDir = path.dirname(fileURLToPath(import.meta.url));
const main = fs.readFileSync(path.join(electronDir, 'main.ts'), 'utf8');
const start = main.indexOf("ipcMain.handle('launch-game'");
const handler = main.slice(start);

test('launch-game refuses a running Skyrim, prepares the connection, swaps the profile in, then starts', () => {
  assert.ok(start >= 0, 'launch-game handler not found');
  const runningAt = handler.indexOf('await isGameRunning()');
  const prepareAt = handler.indexOf('prepareConnectionSettings({');
  const deployAt = handler.indexOf('deploySession({');
  const spawnAt = handler.indexOf('await startGameProcess(');

  // Another server's session may be running in the same folder: never kill it.
  assert.doesNotMatch(handler, /killGameProcesses\(\)/);
  assert.ok(runningAt >= 0 && runningAt < prepareAt, 'a running Skyrim was not refused first');
  assert.ok(prepareAt >= 0, 'the fail-closed writer was not called');
  assert.ok(deployAt > prepareAt, 'the profile was swapped in before the connection was validated');
  assert.ok(spawnAt > deployAt, 'the game was started before the profile was swapped in');
  assert.match(handler, /if \(deployed\) await finishSession\(folderPath\)/, 'a failed start must swap the profile back out');
});

test('launch-game returns a structured result and does not start SKSE through a shell', () => {
  assert.match(handler, /return \{ ok: true, pid: processResult\.pid \}/);
  assert.match(handler, /return \{ ok: false, code, error: message \}/);
  assert.doesNotMatch(handler, /exec\(`?['"]?\$?\{?exePath/);
});

test('bootstrap direto fica travado no contrato server-info-ignore', () => {
  const writer = fs.readFileSync(path.join(electronDir, 'connection-settings.mjs'), 'utf8');
  assert.match(writer, /clientSettings\['server-info-ignore'\]\s*=\s*true/);
  assert.match(writer, /writtenSettings\['server-info-ignore'\]\s*===\s*true/);
});

test("launch-game seeds the main menu's remote session without offline mode", () => {
  const call = handler.slice(handler.indexOf('prepareConnectionSettings({'));
  const callBody = call.slice(0, call.indexOf('});'));
  assert.match(callBody, /displayName:/, "the authorization widget needs the player's name");
  // profileId in gameData turns on the AuthService offline mode (connects
  // without the authentication screen and without checking the session on the master).
  assert.doesNotMatch(callBody, /profileId/);
  const writer = fs.readFileSync(path.join(electronDir, 'connection-settings.mjs'), 'utf8');
  assert.match(writer, /auth-data-no-load\.js/);
  assert.doesNotMatch(writer, /gameData\.profileId\s*=/);
});

test("PLAY installs/enables the server's mods BEFORE the parity check", () => {
  const home = fs.readFileSync(path.join(electronDir, '..', 'src', 'pages', 'Home.tsx'), 'utf8');
  const play = home.slice(home.indexOf('const handlePlay = async'));
  const checkAt = play.indexOf('checkServerMods(gamePath)');
  const askAt = play.indexOf('askToInstallServerMods(');
  const installAt = play.indexOf('installServerMods(gamePath');
  const verifyAt = play.indexOf('verifyMods(gamePath)');
  const queueAt = play.indexOf('joinQueue(serverMods.version)');
  assert.ok(checkAt > 0 && askAt > checkAt && installAt > askAt, 'checks, asks, only then downloads');
  assert.ok(verifyAt > installAt, 'parity after the install — otherwise it fails whoever just downloaded');
  assert.ok(queueAt > verifyAt, 'queue only after everything is validated');
});

test('PLAY turns the gamepad off once, in the section Skyrim reads, and leaves the rest of the file alone', async () => {
  const { transformWithOxc } = await import('vite');
  const cut = (name) => {
    const at = main.search(new RegExp(`(async )?function ${name}\\(`));
    assert.ok(at >= 0, name);
    return main.slice(at, main.slice(at).search(/\r?\n\}\r?\n/) + at + 4);
  };
  const { code } = await transformWithOxc(`${cut('updateIniSection')}\n${cut('turnGamepadOffOnce')}`, 'x.ts');
  let config = {};
  let running = true;
  const run = new Function('fs', 'path', 'readLauncherConfig', 'writeLauncherConfig', 'isGameRunning', `${code}\nreturn turnGamepadOffOnce;`)(
    fs, path, () => ({ ...config }), (next) => { config = next; }, async () => running,
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-pad-'));
  const prefs = path.join(dir, 'SkyrimPrefs.ini');
  const before = '[Display]\r\niSize W=2560\r\n[MAIN]\r\nbGamepadEnable=1\r\nfSkyCellRefFadeDistance=150000.0000\r\n';
  fs.writeFileSync(prefs, before);
  await run(prefs);
  assert.equal(fs.readFileSync(prefs, 'utf8'), before, 'not while the game runs');
  running = false;
  await run(prefs);
  assert.equal(fs.readFileSync(prefs, 'utf8'), before.replace('bGamepadEnable=1', 'bGamepadEnable=0'));
  fs.writeFileSync(prefs, before);
  await run(prefs);
  assert.equal(fs.readFileSync(prefs, 'utf8'), before, 'turned on again by the player: kept');
  fs.rmSync(dir, { recursive: true });
  assert.match(main, /await turnGamepadOffOnce\(prefsPath\);/);
});
