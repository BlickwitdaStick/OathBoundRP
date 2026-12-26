'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const client = require('./tamed-client');

test('getting on and off a mount is told once each', () => {
  const sent = [];
  let up = false;
  let frame = null;
  const ctx = { state: {}, sendEvent: (e) => sent.push(e), sp: { Game: { getPlayer: () => ({ isOnMount: () => up }) }, on: (e, f) => { frame = f; } } };
  new Function('ctx', client.SOURCE)(ctx);
  const go = () => { ctx.state.obAnimals.at = 0; frame(); };
  go(); up = true; go(); go(); up = false; go();
  assert.deepEqual(sent, [{ kind: 'hello' }, { kind: 'mount', on: true }, { kind: 'mount', on: false }]);
});
