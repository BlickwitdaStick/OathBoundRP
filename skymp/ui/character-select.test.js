'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const cs = require('./character-select');

test('slot line reads like the reference screen', () => {
  assert.equal(cs.slotsLabel(3, 3), 'Using 3 of 3 character slots');
  assert.equal(cs.slotsLabel(1, 1), 'Using 1 of 1 character slot');
  assert.equal(cs.slotsLabel(undefined, 5), 'Using 0 of 5 character slots');
});

test('race badges use the lore names of the elves and orcs', () => {
  assert.equal(cs.raceBadge('Dark Elf'), 'DUNMER');
  assert.equal(cs.raceBadge('Orc'), 'ORSIMER');
  assert.equal(cs.raceBadge('Nord'), 'NORD');
  assert.equal(cs.raceBadge(null), '');
});

test('the create form checks names like /rpname before asking the server', () => {
  assert.equal(cs.checkName('Hrolf', 'Stone-Fist'), null);
  assert.equal(cs.checkName("J'zargo", 'Khaj'), null);
  assert.match(cs.checkName('Hrolf', ''), /first and a last name/);
  assert.match(cs.checkName('Hr0lf', 'Stone'), /letters/);
  assert.match(cs.checkName('-Hrolf', 'Stone'), /letters/);
});

test('index.html hosts the screen and routes the server messages to it', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert.match(html, /<div id="charselect"/);
  assert.match(html, /<script src="character-select.js"><\/script>/);
  assert.match(html, /href="character-select.css"/);
  for (const type of ['charselect:open', 'charselect:error', 'charselect:close']) {
    assert.ok(html.includes(`message.type === '${type}'`), `${type} is handled`);
  }
  for (const id of ['cs-slots', 'cs-list', 'cs-status', 'cs-leave']) assert.ok(html.includes(`id="${id}"`), id);
});

test('the screen tells the server it is up, so the server does not fall back', () => {
  const src = fs.readFileSync(path.join(__dirname, 'character-select.js'), 'utf8');
  const open = src.slice(src.indexOf('function open('), src.indexOf('function close('));
  assert.ok(open.includes("send('charselect:shown')"));
});
