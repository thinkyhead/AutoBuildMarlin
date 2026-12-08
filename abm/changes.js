/**
 * Auto Build Marlin
 * abm/changes.js - Find what a user changed from the stock config they started with.
 *
 * Migrating every option of an old config re-applies the old defaults over the new
 * ones, and carries options that no longer exist. What should be migrated is what
 * the user changed. For that we need the stock config the user's files started from:
 * the embedded configs/<version>/ folders hold the stock files of each release.
 *
 * No VSCode API is used here, so it can be tested with plain node.
 */

'use strict';

const path = require('path'),
         fs = require('fs');

const { parseConfigsToFlatData } = require('./flatdata'),
         migRules = require('./migration-rules');

const squash = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * List the embedded stock releases, oldest first.
 *
 * @param {string} configsDir  The extension's configs/ folder
 * @returns {{ version: string, hex: string, dir: string }[]}
 *          hex is the CONFIGURATION_H_VERSION of the stock Configuration.h, e.g. "02010300"
 */
function listStockReleases(configsDir) {
  let names;
  try { names = fs.readdirSync(configsDir); } catch { return []; }
  const out = [];
  for (const version of names) {
    const dir = path.join(configsDir, version), file = path.join(dir, 'Configuration.h');
    if (!fs.existsSync(file)) continue;
    const m = fs.readFileSync(file, 'utf8').match(/^[ \t]*#define[ \t]+CONFIGURATION_H_VERSION[ \t]+(\d+)/m);
    out.push({ version, hex: m ? m[1] : '', dir });
  }
  return out.sort((a, b) => migRules.versionToHex(a.version).localeCompare(migRules.versionToHex(b.version)));
}

/**
 * Compare a user's flat data with the stock flat data.
 *
 * An option counts as changed if the user enabled or disabled it, changed the value
 * of one that is enabled, or added one the stock files don't have. The value of an
 * option that is disabled in both is only an unused default, so it doesn't count.
 *
 * @param {object} user   Flat data of the user's configs
 * @param {object} stock  Flat data of the stock configs
 * @returns {object}      Flat data of only the user's changes
 */
function diffFlatData(user, stock) {
  const changes = {};
  for (const [name, u] of Object.entries(user)) {
    const s = stock[name];
    if (!s || !!s.enabled !== !!u.enabled || (u.enabled && squash(s.value) !== squash(u.value)))
      changes[name] = u;
  }
  return changes;
}

/**
 * Find the stock release a user's configs started from: among the releases whose
 * CONFIGURATION_H_VERSION matches (or, if none does, the newest one before it), the
 * one with the fewest differences from the user's configs.
 *
 * @param {object} user         Flat data of the user's configs
 * @param {string} hex          The user's CONFIGURATION_H_VERSION
 * @param {{version:string,hex:string,dir:string}[]} releases  From listStockReleases()
 * @returns {{ version: string, dir: string, stock: object, changes: object }|null}
 */
function findStockBase(user, hex, releases) {
  if (!hex || !releases.length) return null;

  // Compare versions as 8-digit keys: older configs write a 6-digit hex (020005)
  const key = migRules.versionToHex, want = key(hex);
  let candidates = releases.filter(r => r.hex && key(r.hex) === want);
  if (!candidates.length) {
    const before = releases.filter(r => r.hex && key(r.hex) < want);
    if (!before.length) return null;
    const best = key(before[before.length - 1].hex);
    candidates = before.filter(r => key(r.hex) === best);
  }

  let found = null;
  for (const r of candidates) {
    const text = f => { try { return fs.readFileSync(path.join(r.dir, f), 'utf8'); } catch { return ''; } };
    const stock = parseConfigsToFlatData(text('Configuration.h'), text('Configuration_adv.h')),
        changes = diffFlatData(user, stock);
    // Fewest changes wins; on a tie the newer release (later in the list)
    if (!found || Object.keys(changes).length <= Object.keys(found.changes).length)
      found = { version: r.version, dir: r.dir, stock, changes };
  }
  return found;
}

module.exports = { listStockReleases, diffFlatData, findStockBase };
