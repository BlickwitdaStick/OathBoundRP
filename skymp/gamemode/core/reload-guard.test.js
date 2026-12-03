'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert');
const guard = require('./reload-guard');

/** Like ScampServer: names must be unique until clear() drops them all. */
function fakeServer() {
  const made = new Map();
  return {
    made,
    makeProperty(name, options) {
      if (made.has(`p:${name}`)) throw new Error(`propertyName '${name}' is not unique`);
      made.set(`p:${name}`, options);
    },
    makeEventSource(name, body) {
      if (made.has(`e:${name}`)) throw new Error(`eventName '${name}' is not unique`);
      made.set(`e:${name}`, body);
    },
    clear() { made.clear(); }
  };
}

const quiet = { error() {}, warn() {} };

describe('reload guard (SkyMP re-running phase0-basic.js on a live server)', () => {
  beforeEach(() => guard._reset());

  it('the first run is not a reload and records what it makes', () => {
    const mp = fakeServer();
    assert.strictEqual(guard.isReload(), false);
    guard.record(mp);
    mp.makeProperty('browserModal', { isVisibleByOwner: true });
    mp.makeEventSource('_onHit', 'body');
    assert.strictEqual(guard.isReload(), true);
    assert.strictEqual(guard._made.length, 2);
  });

  it('after SkyMP clears everything, a reload puts every property and event source back', () => {
    const mp = fakeServer();
    guard.record(mp);
    mp.makeProperty('browserVisible', { a: 1 });
    mp.makeProperty('browserModal', { b: 2 });
    mp.makeEventSource('_onHit', 'body');
    mp.clear();
    assert.strictEqual(mp.made.size, 0);
    assert.strictEqual(guard.restore(quiet), 3);
    assert.deepStrictEqual(mp.made.get('p:browserModal'), { b: 2 });
    assert.strictEqual(mp.made.get('e:_onHit'), 'body');
    assert.strictEqual(guard._made.length, 3, 'restoring does not record twice');
  });

  it('works when the methods are read-only on the prototype, as on ScampServer', () => {
    class Server {}
    const made = [];
    Object.defineProperty(Server.prototype, 'makeProperty', { value(name) { made.push(name); }, writable: false, configurable: false });
    const mp = new Server();
    assert.throws(() => { 'use strict'; mp.makeProperty = () => {}; });
    guard.record(mp, quiet);
    mp.makeProperty('browserModal', {});
    assert.deepStrictEqual(made, ['browserModal']);
    assert.strictEqual(guard._made.length, 1);
  });

  it('never throws at boot, even on a frozen server object', () => {
    const mp = Object.freeze(fakeServer());
    assert.doesNotThrow(() => guard.record(mp, quiet));
    assert.doesNotThrow(() => mp.makeProperty('x', {}));
  });

  it('a failed make is not recorded', () => {
    const mp = fakeServer();
    guard.record(mp);
    mp.makeProperty('x', {});
    assert.throws(() => mp.makeProperty('x', {}));
    assert.strictEqual(guard._made.length, 1);
  });
});
