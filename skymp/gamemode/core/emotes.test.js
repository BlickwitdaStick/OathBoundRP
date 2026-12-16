'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const emotes = require('./emotes');
const ui = require('../../ui/emote-panel');

test('the emote menu lists exactly the server\'s emotes', () => {
  assert.equal(ui.STOP, emotes.STOP);
  assert.deepEqual(ui.CATEGORIES.map((c) => [c.name, c.emotes]), emotes.CATEGORIES.map((c) => [c.name, c.emotes.map((e) => e.slice())]));
});

test('every emote is a distinct event', () => {
  assert.equal(new Set(emotes.EVENTS).size, emotes.EVENTS.length);
});
