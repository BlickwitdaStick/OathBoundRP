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

test('emote:play plays a listed emote through the server, once per gap, never while downed', async () => {
  const played = [];
  let now = 10000;
  let downed = false;
  const h = emotes.createUiHandler({ play: (a, ev) => played.push([a, ev]), isDowned: () => downed, now: () => now });
  assert.equal(await h(0xff000001, { type: 'emote:play', data: { event: 'IdleWave' } }), true);
  assert.equal(await h(0xff000001, { type: 'emote:play', data: { event: 'IdleLaugh' } }), false);
  now += emotes.MIN_GAP_MS;
  assert.equal(await h(0xff000001, { type: 'emote:play', data: { event: 'KillMove' } }), false);
  downed = true;
  assert.equal(await h(0xff000001, { type: 'emote:play', data: { event: 'IdleLaugh' } }), false);
  downed = false;
  assert.equal(await h(0xff000001, { type: 'emote:play', data: { event: emotes.STOP } }), true);
  assert.equal(await h(0xff000001, { type: 'emote:close', data: {} }), true);
  assert.deepEqual(played, [[0xff000001, 'IdleWave'], [0xff000001, emotes.STOP]]);
});
