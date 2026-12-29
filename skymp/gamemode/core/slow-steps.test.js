'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('./slow-steps');

test('a slow timer is named once, a quick one is not, and errors still come out', () => {
  let t = 0;
  const timers = [];
  const said = [];
  const root = { setInterval: (fn, ms) => { timers.push(fn); return { ms }; } };
  install({ root, now: () => t, logger: { warn: (s) => said.push(s) } });
  assert.deepEqual(root.setInterval(() => { t += 2900; }, 2000), { ms: 2000 });
  root.setInterval(() => { t += 5; }, 2000);
  root.setInterval(() => { throw new Error('x'); }, 2000);
  timers[1](); timers[1](); timers[2]();
  assert.equal(said.length, 1);
  assert.match(said[0], /slow-steps\.test\.js:\d+ held the server for 2900 ms/);
  assert.throws(() => timers[3](), /x/);
  timers[0]();
  assert.equal(said.length, 1, 'the pause is explained by the timer');
  t += 2000;
  timers[0]();
  assert.match(said[1], /stood still for 1500 ms/);
});
