'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { findConnectButton, createMainMenuSelect } = require('./main-menu-select');

const VIEW = { used: 1, total: 2, canCreate: true, characters: [{ id: 3, name: 'Merric Stormvein', level: 4, place: 'Bruma' }] };

function setup({ answers = {} } = {}) {
  const t = { requests: [], opened: [], errors: [], closed: 0, transport: null, clicks: 0, bodyClasses: new Set() };
  const doc = { body: { classList: { toggle: (c, on) => (on ? t.bodyClasses.add(c) : t.bodyClasses.delete(c)) } } };
  const select = {
    open: (view, options) => t.opened.push({ view, options }),
    close: () => { t.closed += 1; },
    error: (payload) => t.errors.push(payload.message),
    setTransport: (fn) => { t.transport = fn; }
  };
  const fetchFn = async (url, init) => {
    const pathname = url.replace('http://panel:3001', '');
    t.requests.push({ url, pathname, body: JSON.parse(init.body), headers: init.headers });
    const [status, data] = answers[pathname] || [200, pathname === '/api/game/characters' ? VIEW : { ok: true }];
    return { ok: status < 400, status, json: async () => data };
  };
  const menu = createMainMenuSelect({ doc, select, fetchFn, config: { session: 's'.repeat(40), panelUrl: 'http://panel:3001/' }, logger: { warn() {} } });
  const form = [{ type: 'form', caption: 'Blick', elements: [
    { type: 'text', text: 'Logged in' },
    { type: 'button', text: 'Play', tags: ['BUTTON_STYLE_FRAME'], click() { t.clicks += 1; } }
  ] }];
  return { t, menu, form };
}

const settle = () => new Promise((r) => setImmediate(r));

test('the stock form\'s Play is the framed button, else the one saying Play', () => {
  const framed = { type: 'button', text: 'Go', tags: ['BUTTON_STYLE_FRAME'], click() {} };
  assert.equal(findConnectButton([{ type: 'form', elements: [{ type: 'button', text: 'Discord', click() {} }, framed] }]), framed);
  const play = { type: 'button', text: 'Play', click() {} };
  assert.equal(findConnectButton([{ type: 'form', elements: [play] }]), play);
  assert.equal(findConnectButton([]), null);
  assert.equal(findConnectButton([{ type: 'form', elements: [{ type: 'text', text: 'Play' }] }]), null);
});

test('the login form brings up the select with the account\'s characters, over the form', async () => {
  const { t, menu, form } = setup();
  menu.onWidgets(form);
  await settle();
  assert.equal(t.requests[0].pathname, '/api/game/characters');
  assert.equal(t.requests[0].body.session, 's'.repeat(40));
  assert.equal(t.requests[0].headers['Content-Type'], 'text/plain');
  assert.deepEqual(t.opened, [{ view: VIEW, options: { leaveLabel: 'Back' } }]);
  assert.ok(t.bodyClasses.has('ob-menu-select'));
  assert.equal(typeof t.transport, 'function');
  // The form re-drawn does not open it twice.
  menu.onWidgets(form);
  await settle();
  assert.equal(t.opened.length, 1);
});

test('Play records the pick on the panel, then presses the form\'s Play', async () => {
  const { t, menu, form } = setup();
  menu.onWidgets(form);
  await settle();
  await t.transport('charselect:play', { characterId: 3 });
  assert.deepEqual(t.requests[1].body, { characterId: 3, session: 's'.repeat(40) });
  assert.equal(t.requests[1].pathname, '/api/game/characters/pick');
  assert.equal(t.clicks, 1);
  assert.ok(!t.bodyClasses.has('ob-menu-select'));
  assert.equal(t.closed, 1);
  // Back on the form after a failed connection: the select does not come back.
  menu.onWidgets(form);
  await settle();
  assert.equal(t.opened.length, 1);
});

test('a new character is made on the panel and then played', async () => {
  const { t, menu, form } = setup({ answers: { '/api/game/characters/create': [200, { ok: true, characterId: 9 }] } });
  menu.onWidgets(form);
  await settle();
  await t.transport('charselect:create', { firstName: 'Hrolf', lastName: 'Stone' });
  assert.equal(t.requests[1].pathname, '/api/game/characters/create');
  assert.equal(t.requests[1].body.firstName, 'Hrolf');
  assert.equal(t.clicks, 1);
});

test('a refused pick shows the panel\'s reason and does not connect', async () => {
  const { t, menu, form } = setup({ answers: { '/api/game/characters/pick': [400, { error: 'That character cannot be played.' }] } });
  menu.onWidgets(form);
  await settle();
  await t.transport('charselect:play', { characterId: 3 });
  assert.deepEqual(t.errors, ['That character cannot be played.']);
  assert.equal(t.clicks, 0);
});

test('Back returns to the login form, whose Play still works', async () => {
  const { t, menu, form } = setup();
  menu.onWidgets(form);
  await settle();
  await t.transport('charselect:leave', {});
  assert.ok(!t.bodyClasses.has('ob-menu-select'));
  assert.equal(t.closed, 1);
  assert.equal(menu.isActive(), false);
});

test('no answer from the panel leaves the login form as it was', async () => {
  const { t, menu, form } = setup({ answers: { '/api/game/characters': [401, { error: 'Your login expired.' }] } });
  menu.onWidgets(form);
  await settle();
  assert.equal(t.opened.length, 0);
  assert.ok(!t.bodyClasses.has('ob-menu-select'));
});

test('the form going away (logged in) closes the select', async () => {
  const { t, menu, form } = setup();
  menu.onWidgets(form);
  await settle();
  menu.onWidgets([]);
  assert.equal(t.closed, 1);
  assert.equal(menu.isActive(), false);
});

test('index.html loads the launcher\'s session file before the main-menu select', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const session = html.indexOf('<script src="oathbound-session.js"></script>');
  const menu = html.indexOf('<script src="main-menu-select.js"></script>');
  const select = html.indexOf('<script src="character-select.js"></script>');
  assert.ok(select > 0 && session > select && menu > session);
  const css = fs.readFileSync(path.join(__dirname, 'character-select.css'), 'utf8');
  assert.match(css, /body\.ob-menu-select #oathbound-auth-widgets \{ display: none !important; \}/);
});
