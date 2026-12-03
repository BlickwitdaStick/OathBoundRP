#!/usr/bin/env node
/**
 * Puts the weapon-skill damage entries (core/weapon-damage.js) into
 * server-settings.json, under "damageMultConditionalFormulaSettings".
 * Every other key, and any non-OATHBOUND entry of that object, is kept.
 * SkyMP reads it at boot: restart the server after writing.
 *
 * Usage (from skymp/gamemode):
 *   node scripts/weapon-damage-settings.js            check only
 *   node scripts/weapon-damage-settings.js --write    write (backup next to it)
 *   node scripts/weapon-damage-settings.js --write --settings <path>
 */
'use strict';

const fs = require('fs');
const path = require('path');
const weaponDamage = require('../core/weapon-damage');

const DEFAULT_SETTINGS = path.resolve(__dirname, '..', '..', 'server', 'server-settings.json');

/** Returns new settings with the OATHBOUND entries replaced, the rest untouched. */
function merge(settings) {
  const current = settings[weaponDamage.SETTINGS_KEY];
  const kept = {};
  if (current && typeof current === 'object') {
    for (const [k, v] of Object.entries(current)) if (!k.startsWith(weaponDamage.ENTRY_PREFIX)) kept[k] = v;
  }
  return { ...settings, [weaponDamage.SETTINGS_KEY]: { ...kept, ...weaponDamage.formulaSettings() } };
}

function main(argv) {
  const write = argv.includes('--write');
  const i = argv.indexOf('--settings');
  const file = i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : DEFAULT_SETTINGS;
  const raw = fs.readFileSync(file, 'utf8');
  const settings = JSON.parse(raw);
  if (weaponDamage.settingsInstalled(settings)) {
    console.log(`[weapon-damage] ${file}: entries already current.`);
    return 0;
  }
  if (!write) {
    console.log(`[weapon-damage] ${file}: entries missing or outdated. Run again with --write, then restart the server.`);
    return 1;
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  fs.writeFileSync(`${file}.bak-weapon-damage-${stamp}`, raw);
  fs.writeFileSync(file, `${JSON.stringify(merge(settings), null, 2)}\n`);
  console.log(`[weapon-damage] ${file}: ${Object.keys(weaponDamage.formulaSettings()).length} entries written (backup .bak-weapon-damage-${stamp}). Restart the server.`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { merge, main, DEFAULT_SETTINGS };
