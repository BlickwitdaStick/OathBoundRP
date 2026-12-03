/**
 * main-menu-select.js
 *
 * The character select on Skyrim's main menu, in place of the stock login
 * form's Play button. The launcher writes `oathbound-session.js` next to this
 * page (`window.OATHBOUND_SESSION = { session, panelUrl }`); with it the page
 * asks the panel for the account's characters (apps/web/gameCharacters.js),
 * records the pick there, then presses the form's Play for the player. The
 * game server plays the picked character on Connect (gamemode/whitelist.js).
 *
 * Without the session file, or when the panel does not answer, the stock form
 * stays and the select opens in the game after Connect, as before.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.MainMenuSelect = api;
    if (root.document && typeof root.document.addEventListener === 'function') {
      root.document.addEventListener('DOMContentLoaded', () => api.start(root, root.document));
    }
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /** The stock login form's button that connects (its "Play"). */
  function findConnectButton(widgets) {
    for (const w of widgets || []) {
      if (!w || w.type !== 'form' || !Array.isArray(w.elements)) continue;
      const buttons = w.elements.filter((e) => e && e.type === 'button' && typeof e.click === 'function');
      const found = buttons.find((e) => Array.isArray(e.tags) && e.tags.includes('BUTTON_STYLE_FRAME')) ||
        buttons.find((e) => /play|connect|join/i.test(String(e.text || '')));
      if (found) return found;
    }
    return null;
  }

  /**
   * @param {{
   *   doc: Document,
   *   select: { open: Function, close: Function, error: Function, setTransport: Function },
   *   fetchFn: typeof fetch,
   *   config: { session: string, panelUrl: string },
   *   logger?: Pick<Console, 'warn'>
   * }} opts
   */
  function createMainMenuSelect({ doc, select, fetchFn, config, logger = console }) {
    let button = null;      // the stock form's Play, while the form is up
    let active = false;     // the select is up in place of the form
    let entered = false;    // Play was pressed through the select
    let loading = false;

    function hideForm(hidden) {
      if (doc && doc.body) doc.body.classList.toggle('ob-menu-select', hidden);
    }

    async function call(pathname, body) {
      const res = await fetchFn(String(config.panelUrl).replace(/\/+$/, '') + pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ ...body, session: config.session })
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) throw new Error((data && data.error) || 'The server did not answer. Try again.');
      return data || {};
    }

    /** Back to the stock form. */
    function back() {
      active = false;
      select.setTransport(null);
      select.close();
      hideForm(false);
    }

    function enter() {
      entered = true;
      const play = button;
      back();
      if (play) play.click();
    }

    async function transport(type, data) {
      try {
        if (type === 'charselect:play') {
          await call('/api/game/characters/pick', { characterId: data.characterId });
          enter();
        } else if (type === 'charselect:create') {
          await call('/api/game/characters/create', { firstName: data.firstName, lastName: data.lastName });
          enter();
        } else if (type === 'charselect:leave') {
          back();
        }
      } catch (err) {
        select.error({ message: err.message });
      }
    }

    async function show() {
      if (loading || active || entered) return;
      loading = true;
      try {
        const view = await call('/api/game/characters', {});
        if (!button || entered) return;
        active = true;
        hideForm(true);
        select.setTransport(transport);
        select.open(view, { leaveLabel: 'Back' });
      } catch (err) {
        logger.warn('[main-menu-select] staying on the login form:', err.message);
      } finally {
        loading = false;
      }
    }

    /** widgets.set() listener: the form came up, changed or went away. */
    function onWidgets(widgets) {
      button = findConnectButton(widgets);
      if (!button) {
        if (active) back();
        return;
      }
      show();
    }

    return { onWidgets, show, back, isActive: () => active };
  }

  /** Hooks the stock form once SkyrimPlatform has installed `widgets` (auth-widgets.js). */
  function start(win, doc) {
    const config = win.OATHBOUND_SESSION;
    if (!config || typeof config.session !== 'string' || typeof config.panelUrl !== 'string' || !config.panelUrl) return null;
    if (!win.CharacterSelect || typeof win.fetch !== 'function') return null;
    const menu = createMainMenuSelect({ doc, select: win.CharacterSelect, fetchFn: win.fetch.bind(win), config, logger: win.console || console });
    const timer = win.setInterval(() => {
      const widgets = win.skyrimPlatform && win.skyrimPlatform.widgets;
      if (!widgets || typeof widgets.addListener !== 'function') return;
      win.clearInterval(timer);
      widgets.addListener(menu.onWidgets);
      if (typeof widgets.get === 'function') menu.onWidgets(widgets.get());
    }, 250);
    return menu;
  }

  return { findConnectButton, createMainMenuSelect, start };
});
