/**
 * core/written-texts.js — letters and books players write.
 *
 * The blank records are in Oathbound_Misc.esp
 * (tools/crafting/build-written-texts.js); the table written_texts says what is
 * written in each. Players own these items: never move the ids.
 */
'use strict';

const PLUGIN = 'Oathbound_Misc.esp';
const LETTERS = Object.freeze({ first: 0x200000, count: 4000 });
const BOOKS = Object.freeze({ first: 0x210000, count: 1000 });
/** One Notice Board per hold (ids as in data/holdstones.json): only add at the end, 16 at most. */
const FIRST_BOARD_LOCAL = 0x220000;
const BOARDS = Object.freeze([
  ['whiterun', 'Whiterun'], ['solitude', 'Solitude'], ['riften', 'Riften'], ['windhelm', 'Windhelm'], ['markarth', 'Markarth'], ['falkreath', 'Falkreath'],
  ['morthal', 'Morthal'], ['dawnstar', 'Dawnstar'], ['winterhold', 'Winterhold'], ['bruma', 'Bruma'], ['raven_rock', 'Raven Rock'], ['skaal_village', 'Skaal Village']
].map(([hold, name], i) => Object.freeze({ hold, name, local: FIRST_BOARD_LOCAL + i })));
const FIRST_RECIPE_LOCAL = 0x220010;

const PAPER = { id: 0x33761, name: 'Roll of Paper' };
const INK = { id: 0x4c3c6, name: 'Inkwell' };
const QUILL = { id: 0x4c3c8, name: 'Quill' };
const STRIPS = { id: 0x800e4, name: 'Leather Strips' };

/** `cost` is used up, `tools` only have to be carried. */
const KINDS = Object.freeze({
  letter: { range: LETTERS, title: 50, pages: 1, page: 1500, cost: [{ ...PAPER, count: 1 }], tools: [QUILL, INK] },
  book: { range: BOOKS, title: 60, pages: 20, page: 1200, cost: [{ ...PAPER, count: 5 }, { ...STRIPS, count: 1 }], tools: [QUILL, INK] }
});

const carries = (entries, id) => (entries || []).some((e) => (e.baseId >>> 0) === id && e.count > 0);

/** What the writer still lacks, by name. */
function missing(entries, kind) {
  const k = KINDS[kind];
  const have = (id) => (entries || []).reduce((n, e) => n + ((e.baseId >>> 0) === id ? e.count : 0), 0);
  return [
    ...k.tools.filter((t) => !carries(entries, t.id)).map((t) => t.name),
    ...k.cost.filter((c) => have(c.id) < c.count).map((c) => (c.count > 1 ? `${c.name} x${c.count}` : c.name))
  ];
}

// eslint-disable-next-line no-control-regex
const tidy = (text) => String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ');

/** { title, pages } ready to keep, or { error }. */
function check(kind, title, pages) {
  const k = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
  if (!k) return { error: 'You can write a letter or a book.' };
  const name = tidy(title).replace(/\s+/g, ' ').trim();
  if (!name) return { error: kind === 'letter' ? 'Give the letter a subject.' : 'Give the book a title.' };
  if (name.length > k.title) return { error: `The title is too long (${k.title} letters at most).` };
  if (!Array.isArray(pages) || pages.length > k.pages) return { error: `${k.pages} pages at most.` };
  const list = pages.map((p) => tidy(p).trimEnd());
  while (list.length && !list[list.length - 1].trim()) list.pop();
  if (!list.length) return { error: 'The page is empty.' };
  if (list.some((p) => p.length > k.page)) return { error: `A page holds ${k.page} letters at most.` };
  return { title: name, pages: list };
}

const kindOfLocal = (local) => Object.keys(KINDS).find((k) => local >= KINDS[k].range.first && local < KINDS[k].range.first + KINDS[k].range.count) || null;

/** One item more or less in a list of entries. */
function add(entries, id) {
  const same = entries.findIndex((e) => (e.baseId >>> 0) === id && Object.keys(e).length === 2);
  if (same < 0) return [...entries, { baseId: id, count: 1 }];
  return entries.map((e, i) => (i === same ? { ...e, count: e.count + 1 } : e));
}

module.exports = { PLUGIN, LETTERS, BOOKS, BOARDS, FIRST_RECIPE_LOCAL, KINDS, carries, missing, check, kindOfLocal, add };
