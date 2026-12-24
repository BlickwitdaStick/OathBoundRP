'use strict';

// Keeps old launchers and stale mod sets out of the queue. The launcher sends
// its own version and the client-mods manifest version it synced; a launcher
// older than MIN_LAUNCHER_VERSION, or one carrying another patch, is turned
// away with a message old launchers print as is.

const DOWNLOAD_PAGE = 'https://github.com/BlickwitdaStick/OathBoundRP/releases/latest';

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function olderThan(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!y) return false;
  if (!x) return true;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/**
 * @returns {null | { code: string, message: string }}
 */
function checkClientVersions({ launcherVersion, patchVersion } = {}, { minLauncher, patch } = {}) {
  if (minLauncher && olderThan(launcherVersion, minLauncher)) {
    return {
      code: 'launcher_outdated',
      message: `Your launcher is out of date (needs ${minLauncher} or newer). Download the newest one from ${DOWNLOAD_PAGE} and install it.`
    };
  }
  if (patch && patchVersion && String(patchVersion) !== String(patch)) {
    return {
      code: 'patch_outdated',
      message: 'The server mods were just updated. Press Play again to update them.'
    };
  }
  return null;
}

module.exports = { checkClientVersions, olderThan };
