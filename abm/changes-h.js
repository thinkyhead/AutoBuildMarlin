/**
 * Auto Build Marlin
 * abm/changes-h.js - Option renames from Marlin's Changes.h.
 *
 * Marlin lists every renamed option in Changes.h (and SanityCheck.h) as an
 * `#error "X is now Y."` message. The Marlin project being edited carries the
 * file for its own version, so those messages are the authoritative rename table
 * for migrating to it. This is a port of changes_renames() in Marlin's
 * buildroot/share/scripts/config-migrate.py, which reads the same messages.
 *
 * No VSCode API is used here, so it can be tested with plain node.
 */

'use strict';

const NAME = '[A-Z][A-Za-z0-9_\\[\\]\\(\\)|-]*[A-Za-z0-9_\\]\\)]';

const RENAME_RES = [
  new RegExp(`^(${NAME})(?: settings| \\([^)]*\\))? (?:is now(?: just| called)?|has been renamed(?: to)?|have been renamed(?: to)?|was renamed(?: to)?|has been replaced by|is replaced with|replaced with)(?: \\([^)]*\\))? (${NAME})(.*)$`),
  new RegExp(`^(${NAME}) is deprecated\\. Use (${NAME}) instead\\.?$`),
  new RegExp(`^(${NAME}(?:(?:, |,? and |/)${NAME})+) are now(?: \\([^)]*\\))? (${NAME}(?:(?:, |,? and |/)${NAME})+)\\.?$`),
];
const LIST_SEP = /, and |, | and |\//;

const isOption = n => /^[A-Za-z_]\w*$/.test(n) && (n.includes('_') || n === n.toUpperCase());

/**
 * Expand [XYZ], [0-7] and (A|B) groups into [choices, name] pairs.
 *   "E[0-2]_FOO" => [[['0'], 'E0_FOO'], [['1'], 'E1_FOO'], [['2'], 'E2_FOO']]
 */
function expand(pattern) {
  const m = pattern.match(/\[([A-Z0-9](?:-[A-Z0-9])?[A-Z0-9]*)\]|\(([A-Z0-9_|]+)\)/);
  if (!m) return [[[], pattern]];
  let alts;
  if (m[1]) {
    if (m[1].includes('-')) {
      alts = [];
      for (let c = m[1].charCodeAt(0); c <= m[1].charCodeAt(2); c++) alts.push(String.fromCharCode(c));
    }
    else alts = m[1].split('');
  }
  else alts = m[2].split('|');
  const out = [];
  for (const a of alts)
    for (const [ch, name] of expand(pattern.slice(0, m.index) + a + pattern.slice(m.index + m[0].length)))
      out.push([[a, ...ch], name]);
  return out;
}

/**
 * Parse "X is now Y" style messages from Changes.h / SanityCheck.h text.
 *
 * @param {string} text  The text of one or more header files
 * @returns {Object<string, {to: string, note: string}>}  old name => new name, and a note
 *          when the message says more than a plain rename (e.g. "Multiply old x 1000!").
 */
function parseRenames(text) {
  const renames = {};
  for (const match of String(text || '').matchAll(/#error\s+"([^"]+)"/g)) {
    const msg = match[1].split(/\s+/).filter(Boolean).join(' ');
    for (let n = 0; n < RENAME_RES.length; n++) {
      const m = msg.match(RENAME_RES[n]);
      if (!m) continue;
      let pairs, note;
      if (n < 2) {
        pairs = [[m[1], m[2]]];
        note = n === 0 ? m[3].trim() : '';
        if (note === '.') note = '';
        if (note || msg.startsWith(m[1] + ' (')) note = msg;
      }
      else {
        const olds = m[1].split(LIST_SEP), news = m[2].split(LIST_SEP);
        if (olds.length !== news.length) break;
        pairs = olds.map((o, i) => [o, news[i]]);
        note = '';
      }
      for (const [old, nu] of pairs) {
        const olds = expand(old), news = expand(nu);
        let mapping;
        if (news.length === 1) mapping = olds.map(([, o]) => [o, news[0][1]]);
        else {
          const nd = new Map(news.map(([ch, name]) => [ch.join('\0'), name]));
          mapping = olds.filter(([ch]) => nd.has(ch.join('\0'))).map(([ch, o]) => [o, nd.get(ch.join('\0'))]);
        }
        for (const [o, nn] of mapping)
          if (isOption(o) && isOption(nn) && o !== nn)
            renames[o] = { to: nn, note: note || (olds.length > 1 && news.length === 1 ? msg : '') };
      }
      break;
    }
  }
  return renames;
}

// Renames whose value changes too: [old name, converter(value) => new value or null]
const scale = (k, ceil) => v => {
  const x = parseFloat(v) * k;
  if (!isFinite(x)) return null;
  return String(Math.round((ceil ? Math.ceil(x) : x) * 1e6) / 1e6);
};
const VALUE_CONVERSIONS = {
  MINIMUM_STEPPER_PULSE: scale(1000, false),   // µs => ns
  TOUCH_IDLE_SLEEP: scale(1 / 60, true),       // seconds => minutes
};

/**
 * Apply the renames to flat config data (in place). The rules of the version chain run
 * first, so names they already moved aren't here any more.
 *
 * A rename whose message says more than "X is now Y" is applied only if the value can be
 * converted, otherwise it is left for the user, with the message as a warning.
 *
 * @param {object} config    Flat data: { NAME: { value, enabled }, ... }
 * @param {object} renames   From parseRenames()
 * @param {string[]} log
 * @param {string[]} warnings
 */
function applyRenames(config, renames, log, warnings) {
  for (const [old, { to, note }] of Object.entries(renames)) {
    if (!(old in config)) continue;
    const conv = VALUE_CONVERSIONS[old];
    let value = config[old].value;
    if (note && !conv) {
      const w = `${old}: ${note}`;
      if (!warnings.includes(w)) warnings.push(w);
      continue;
    }
    if (conv && config[old].enabled) {
      const nv = conv(value);
      if (nv === null) { warnings.push(`${old}: ${note || 'is now ' + to}`); continue; }
      value = nv;
    }
    if (to in config && config[to].enabled) continue;       // The user already has the new name
    config[to] = { value, enabled: config[old].enabled };
    delete config[old];
    log.push(`${old} → ${to}${conv ? ` (value ${config[to].value})` : ''} (Changes.h)`);
  }
}

module.exports = { parseRenames, applyRenames, expand };
