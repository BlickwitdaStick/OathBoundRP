'use strict';

/**
 * Server-wide staff announcements: `/announce <message>`.
 *
 * The message goes to every online character through the same `browserModal`
 * channel as chat lines and toasts, as a `toast` with `style: 'announcement'`. The
 * page (skymp/ui/index.html) draws that style as a yellow chat line that stays
 * visible longer than a normal line, so it is hard to miss and easy to tell
 * apart from player chat.
 *
 * Every announcement is permission-checked and written to the audit log.
 */

const commands = require('./commands');
const browserModal = require('./core/browser-modal');

const PERMISSION = 'announce';
// Rides the existing `toast` type (which every version of the page already draws)
// with `style: 'announcement'`: a page without the yellow style still shows the
// text, and a page with it draws the line in yellow.
const MODAL_TYPE = 'toast';
const STYLE = 'announcement';
const PREFIX = '[Announcement]';
const MAX_LENGTH = 300;

function admin() { return require('./admin-service'); }

/**
 * Cleans what staff typed: control characters out, runs of whitespace into one
 * space, trimmed, cut at MAX_LENGTH.
 * @param {unknown} text
 * @returns {string} possibly empty
 */
function sanitizeText(text) {
  return String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LENGTH)
    .trim();
}

/**
 * The line players see. The yellow colour is the page's job (CSS class
 * `.chat-line.announcement`); this only builds the text.
 * @param {string} text already sanitized
 */
function formatAnnouncement(text) {
  return `${PREFIX} ${text}`;
}

/**
 * Sends an announcement line to one player.
 * @param {number} actorId
 * @param {string} text already sanitized
 * @returns {boolean} false when it could not be sent
 */
function sendAnnouncement(actorId, text) {
  return browserModal.pushModal(actorId, MODAL_TYPE, { message: formatAnnouncement(text), style: STYLE });
}

/**
 * Sends an announcement to everyone online.
 * @param {string} text already sanitized
 * @returns {number} how many players it reached
 */
function broadcastAnnouncement(text) {
  let delivered = 0;
  for (const actorId of commands.listActiveActorIds()) {
    if (sendAnnouncement(actorId, text)) delivered += 1;
  }
  return delivered;
}

/**
 * Staff announces a message to the whole server.
 * @param {number} staffActorId who asks (needs the `announce` permission)
 * @param {string} rawText
 * @returns {Promise<{ok: true, delivered: number, text: string} | {ok: false, error: string}>}
 */
async function announce(staffActorId, rawText) {
  if (!admin().hasPermission(staffActorId, PERMISSION)) {
    return { ok: false, error: 'Permission denied: announcements need staff.' };
  }
  const text = sanitizeText(rawText);
  if (!text) return { ok: false, error: 'Usage: /announce <message>' };

  const delivered = broadcastAnnouncement(text);
  console.log(`[announce] ${delivered} player(s) reached: "${text}"`);

  const me = commands.getActiveCharacterData(staffActorId);
  await admin().auditLog(me?.accountId ?? null, null, 'staff:announce',
    `role=${admin().getRole(staffActorId)} delivered=${delivered} text=${text}`);
  return { ok: true, delivered, text };
}

function commandDefs() {
  return [{
    name: ['/announce'],
    description: `[Staff] Announce a message to every online player (yellow, max ${MAX_LENGTH} characters)`,
    usage: '/announce <message>',
    handler: async (actorId, args) => {
      const r = await announce(actorId, args);
      if (!r.ok) return commands.sendNotification(actorId, r.error);
      commands.sendNotification(actorId, `Announcement sent to ${r.delivered} player${r.delivered === 1 ? '' : 's'}.`);
    }
  }];
}

module.exports = {
  PERMISSION,
  MODAL_TYPE,
  STYLE,
  PREFIX,
  MAX_LENGTH,
  sanitizeText,
  formatAnnouncement,
  sendAnnouncement,
  broadcastAnnouncement,
  announce,
  commandDefs
};