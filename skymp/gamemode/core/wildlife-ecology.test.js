/**
 * Run: node --test core/wildlife-ecology.test.js
 */

'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const eco = require('./wildlife-ecology');

const H = 3600000;
const T0 = 1_800_000_000_000;
const zone = eco.zoneOf('3c:Skyrim.esm', [20000, -5000, 100], true);

test('races sort into prey and predators; livestock and undead are not wildlife', () => {
  assert.equal(eco.kindOfRace('DeerRace'), 'prey');
  assert.equal(eco.kindOfRace('ElkRace'), 'prey');
  assert.equal(eco.kindOfRace('WolfRace'), 'predator');
  assert.equal(eco.kindOfRace('FrostbiteSpiderRaceGiant'), 'predator');
  assert.equal(eco.kindOfRace('SabreCatSnowyRace'), 'predator');
  assert.equal(eco.kindOfRace('GoatDomesticsRace'), null);
  assert.equal(eco.kindOfRace('CowRace'), null);
  assert.equal(eco.kindOfRace('DraugrRace'), null);
});

test('zones are 4 x 4 exterior cells, or one interior cell', () => {
  assert.equal(zone.key, '3c:Skyrim.esm@1,-1');
  assert.equal(eco.zoneOf('3c:Skyrim.esm', [16383, 0], true).gx, 0);
  assert.equal(eco.zoneOf('165a7:Skyrim.esm', [0, 0], false).key, 'cell:165a7:Skyrim.esm');
});

test('a few kills change nothing; over-hunting stretches the respawn', () => {
  const s = eco.createState();
  for (let i = 0; i < 4; i += 1) eco.recordKill(s, zone, 'prey', T0);
  assert.equal(eco.respawnMultiplier(s, zone.key, 'prey', T0), 1);
  for (let i = 0; i < 4; i += 1) eco.recordKill(s, zone, 'prey', T0);
  assert.equal(eco.respawnMultiplier(s, zone.key, 'prey', T0), 2.6);
  assert.equal(eco.statusOf(s, zone.key, 'prey', T0), 'hunted out');
  for (let i = 0; i < 30; i += 1) eco.recordKill(s, zone, 'prey', T0);
  assert.equal(eco.respawnMultiplier(s, zone.key, 'prey', T0), 6);
});

test('pressure fades by half every half-life', () => {
  const s = eco.createState();
  for (let i = 0; i < 8; i += 1) eco.recordKill(s, zone, 'prey', T0);
  assert.equal(Math.round(eco.pressure(s, zone.key, 'prey', T0 + 36 * H)), 4);
  assert.equal(eco.respawnMultiplier(s, zone.key, 'prey', T0 + 36 * H), 1);
});

test('hunted-out prey drives predators away; culled predators let prey recover', () => {
  const s = eco.createState();
  for (let i = 0; i < 8; i += 1) eco.recordKill(s, zone, 'prey', T0);
  assert.equal(eco.respawnMultiplier(s, zone.key, 'predator', T0), 1.5);
  const s2 = eco.createState();
  for (let i = 0; i < 4; i += 1) eco.recordKill(s2, zone, 'predator', T0);
  assert.equal(eco.respawnMultiplier(s2, zone.key, 'prey', T0), 0.7);
});

test('busy places keep wildlife away, not outlaws', () => {
  const s = eco.createState();
  eco.recordPresence(s, zone, 8, T0);
  assert.equal(eco.respawnMultiplier(s, zone.key, 'prey', T0), 2);
  assert.equal(eco.respawnMultiplier(s, zone.key, 'outlaw', T0), 1);
});

test('stored rows load back; faded zones drop out of the snapshot', () => {
  const s = eco.createState();
  for (let i = 0; i < 6; i += 1) eco.recordKill(s, zone, 'predator', T0, { label: 'Whiterun Hold', pos: [20000, -5000, 100] });
  const back = eco.fromRows(eco.toRows(s, T0));
  const snap = eco.snapshot(back, T0);
  assert.equal(snap.length, 1);
  assert.equal(snap[0].label, 'Whiterun Hold');
  assert.equal(snap[0].kinds.predator, 6);
  assert.equal(snap[0].heat, 3);
  assert.equal(snap[0].status.predator, 'hunted out');
  assert.equal(eco.snapshot(back, T0 + 2000 * H).length, 0);
});
