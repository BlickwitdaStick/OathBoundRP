/*
 * OATHBOUND — drop-down lists that open in the game.
 *
 * The game's browser draws pages off-screen, and a <select>'s list is a
 * separate native popup it never draws: clicking a drop-down in the admin
 * panel, the holdstone or the player panel did nothing visible. This file
 * opens an in-page list instead, for every <select> on the page, including
 * ones the panels create later. The <select> stays the source of truth: a
 * pick sets its value and fires the usual "input" and "change" events, so
 * the panels' own code is unchanged.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.OathboundDropdowns = api;
    if (root.document) api.install(root.document);
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const MAX_HEIGHT = 280;

  /** The rows a list shows: group headings and options, hidden ones left out. */
  function rowsOf(select) {
    const rows = [];
    const add = (opt, group) => {
      if (opt.hidden) return;
      rows.push({ kind: 'option', index: opt.index, label: opt.label || opt.text || opt.value, disabled: Boolean(opt.disabled || (group && group.disabled)) });
    };
    for (const child of Array.from(select.children || [])) {
      const tag = String(child.tagName || '').toUpperCase();
      if (tag === 'OPTGROUP') {
        rows.push({ kind: 'group', label: child.label || '' });
        for (const opt of Array.from(child.children || [])) add(opt, child);
      } else if (tag === 'OPTION') {
        add(child, null);
      }
    }
    return rows;
  }

  /** The next option row to highlight from `from` going `step` (+1/-1), skipping headings and disabled ones. */
  function step(rows, from, dir) {
    let i = from;
    for (let n = 0; n < rows.length; n++) {
      i += dir;
      if (i < 0 || i >= rows.length) return from;
      if (rows[i].kind === 'option' && !rows[i].disabled) return i;
    }
    return from;
  }

  /** Where the list goes: below the box, or above it when there is no room below. */
  function placement(rect, viewportHeight, listHeight) {
    const below = viewportHeight - rect.bottom - 6;
    const above = rect.top - 6;
    const height = Math.min(listHeight, MAX_HEIGHT);
    if (height <= below || below >= above) return { top: rect.bottom + 2, maxHeight: Math.max(80, Math.min(MAX_HEIGHT, below)) };
    const maxHeight = Math.max(80, Math.min(MAX_HEIGHT, above));
    return { top: rect.top - 2 - Math.min(height, maxHeight), maxHeight };
  }

  const STYLE = `
.ob-dropdown {
  position: fixed; z-index: 2147483000; box-sizing: border-box; overflow-y: auto;
  background: #14110d; color: #f2ead8; border: 1px solid rgba(217, 183, 110, 0.55);
  border-radius: 6px; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.6); padding: 4px 0;
  font: inherit; font-size: 13px; user-select: none;
}
.ob-dropdown-row { padding: 6px 12px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ob-dropdown-row.current { color: #ecd39a; }
.ob-dropdown-row.active { background: rgba(217, 183, 110, 0.22); }
.ob-dropdown-row.disabled { color: rgba(242, 234, 216, 0.32); cursor: default; }
.ob-dropdown-group { padding: 6px 10px 2px; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: rgba(242, 234, 216, 0.6); cursor: default; }
.ob-dropdown::-webkit-scrollbar { width: 8px; }
.ob-dropdown::-webkit-scrollbar-thumb { background: rgba(217, 183, 110, 0.35); border-radius: 4px; }
`;

  function install(doc) {
    if (!doc || doc.__obDropdowns) return;
    doc.__obDropdowns = true;
    const win = doc.defaultView;

    const style = doc.createElement('style');
    style.textContent = STYLE;
    (doc.head || doc.documentElement).appendChild(style);

    let open = null; // { select, list, rows, active, frame }

    const usable = (el) => el && String(el.tagName).toUpperCase() === 'SELECT' && !el.disabled && !el.multiple && !(el.size > 1);

    function close(refocus) {
      if (!open) return;
      const { select, list, frame } = open;
      open = null;
      if (frame) win.cancelAnimationFrame(frame);
      list.remove();
      if (refocus && select.isConnected) select.focus({ preventScroll: true });
    }

    function pick(index) {
      if (!open) return;
      const { select } = open;
      close(true);
      if (select.selectedIndex === index) return;
      select.selectedIndex = index;
      select.dispatchEvent(new win.Event('input', { bubbles: true }));
      select.dispatchEvent(new win.Event('change', { bubbles: true }));
    }

    function setActive(i) {
      if (!open) return;
      const els = open.list.children;
      if (els[open.active]) els[open.active].classList.remove('active');
      open.active = i;
      const row = els[i];
      if (!row) return;
      row.classList.add('active');
      const top = row.offsetTop, bottom = top + row.offsetHeight;
      if (top < open.list.scrollTop) open.list.scrollTop = top;
      else if (bottom > open.list.scrollTop + open.list.clientHeight) open.list.scrollTop = bottom - open.list.clientHeight;
    }

    function position() {
      if (!open) return;
      // A panel that redraws (the admin panel does on every update) puts a
      // new <select> where the old one was: the list follows it. If nothing
      // like it is there, the panel closed or changed and the list goes too.
      if (!open.select.isConnected && open.rect) {
        const r = open.rect;
        const hit = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const next = hit && hit.closest ? hit.closest('select') : null;
        if (usable(next) && next.options.length === open.select.options.length) {
          open.select = next;
          if (doc.activeElement !== next) next.focus({ preventScroll: true });
        }
      }
      const { select, list } = open;
      if (!select.isConnected || select.disabled || select.offsetParent === null) return close(false);
      const rect = select.getBoundingClientRect();
      open.rect = rect;
      const width = Math.max(rect.width, 120);
      const left = Math.max(4, Math.min(rect.left, win.innerWidth - width - 4));
      const place = placement(rect, win.innerHeight, list.scrollHeight);
      list.style.left = `${left}px`;
      list.style.minWidth = `${width}px`;
      list.style.maxWidth = `${Math.max(width, Math.min(480, win.innerWidth - left - 4))}px`;
      list.style.maxHeight = `${place.maxHeight}px`;
      list.style.top = `${place.top}px`;
      open.frame = win.requestAnimationFrame(position);
    }

    function show(select) {
      close(false);
      const rows = rowsOf(select);
      const list = doc.createElement('div');
      list.className = 'ob-dropdown';
      list.setAttribute('role', 'listbox');
      const font = win.getComputedStyle(select);
      list.style.fontFamily = font.fontFamily;
      let active = -1;
      rows.forEach((row, i) => {
        const el = doc.createElement('div');
        el.textContent = row.label;
        if (row.kind === 'group') {
          el.className = 'ob-dropdown-group';
        } else {
          el.className = 'ob-dropdown-row' + (row.disabled ? ' disabled' : '');
          el.setAttribute('role', 'option');
          if (row.index === select.selectedIndex) { el.classList.add('current'); active = i; }
          if (!row.disabled) {
            el.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
            el.addEventListener('click', (e) => { e.stopPropagation(); pick(row.index); });
            el.addEventListener('mousemove', () => { if (open && open.active !== i) setActive(i); });
          }
        }
        list.appendChild(el);
      });
      doc.body.appendChild(list);
      open = { select, list, rows, active: -1, frame: 0, rect: null };
      if (select !== doc.activeElement) select.focus({ preventScroll: true });
      position();
      setActive(active >= 0 ? active : step(rows, -1, 1));
    }

    // Capture phase, so it runs before the browser starts its own popup.
    doc.addEventListener('mousedown', (e) => {
      if (open && open.list.contains(e.target)) return;
      const select = e.target && e.target.closest ? e.target.closest('select') : null;
      if (e.button !== 0 || !usable(select)) { close(false); return; }
      e.preventDefault();
      if (open && open.select === select) close(true);
      else show(select);
    }, true);

    doc.addEventListener('keydown', (e) => {
      if (open) {
        const { rows } = open;
        if (e.key === 'ArrowDown') setActive(step(rows, open.active, 1));
        else if (e.key === 'ArrowUp') setActive(step(rows, open.active, -1));
        else if (e.key === 'Home') setActive(step(rows, -1, 1));
        else if (e.key === 'End') setActive(step(rows, rows.length, -1));
        else if (e.key === 'Enter' || e.key === ' ') { const row = rows[open.active]; if (row && row.kind === 'option') pick(row.index); else close(true); }
        else if (e.key === 'Tab') { close(false); return; }
        // Escape closes the list only, not the panel it is in.
        else if (e.key === 'Escape') { e.stopPropagation(); close(true); }
        else return;
        e.preventDefault();
        return;
      }
      // Keys that would open the browser's own popup open this one instead.
      const select = doc.activeElement;
      if (!usable(select)) return;
      if (e.key === ' ' || e.key === 'Enter' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) {
        e.preventDefault();
        show(select);
      }
    }, true);

    doc.addEventListener('scroll', (e) => { if (open && !open.list.contains(e.target)) close(false); }, true);
    win.addEventListener('resize', () => close(false));
    win.addEventListener('blur', () => close(false));
  }

  return { install, rowsOf, step, placement, MAX_HEIGHT };
});
