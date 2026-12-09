#!/usr/bin/env node
/**
 * Auto Build Marlin — compare the JS migration rules with Marlin's config-migrate.py
 *
 * For each embedded release, turn on every option that the target Marlin no longer has
 * (renamed or removed since), as a user who had them enabled would. Then migrate with both
 * engines and compare the options that end up enabled in the target's stock files:
 *
 *   only python : config-migrate.py carried the option (e.g. renamed it) but the JS rules didn't
 *   only js     : the JS rules enabled an option that config-migrate.py didn't
 *
 * Needs a full Marlin git clone with tags (config-migrate.py reads the git history).
 *
 * With --off the user instead turns OFF every option the target no longer has that the stock
 * files enable (what a user who customized the defaults did). Neither engine should turn
 * anything on because of that.
 *
 * Usage:
 *   node test/tools/compare-engines.js --repo ~/Marlin [--to bugfix-2.1.x] [--off] [--verbose] [2.0.9.5 2.1.2.7 ...]
 *   (default releases: all embedded releases from 2.0.0 on)
 */

'use strict';

global.jQuery = { noConflict() { return this; } };
global.$ = global.jQuery;
global.window = { jQuery: global.jQuery };
String.prototype.dequote = function () { return this.replace(/^\s*"|"\s*$/g, '').replace(/\\/g, ''); };
String.prototype.toTitleCase = function () { return this.replace(/\b([A-Z])(\w+)\b/gi, (_, a, b) => a.toUpperCase() + b.toLowerCase()); };
String.prototype.toLabel = function () { return this.replace(/[\[\]]/g, '').replace(/_/g, ' ').toTitleCase(); };
Number.prototype.limit = function (a, b) { return b == null ? (this > a ? a : this) : (this < a ? a : this > b ? b : this); };

const path = require('path'),
         fs = require('fs'),
         os = require('os'),
         cp = require('child_process');

const { parseConfigsToFlatData, flatDataToConfigIni } = require('../../abm/flatdata'),
      { listStockReleases, findStockBase } = require('../../abm/changes'),
                       changesH = require('../../abm/changes-h'),
                                  migRules = require('../../abm/migration-rules');

// --- Arguments ---
const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(n); return i < 0 ? null : args.splice(i, 2)[1]; };
const verbose = args.includes('--verbose') && args.splice(args.indexOf('--verbose'), 1).length > 0;
const off = args.includes('--off') && args.splice(args.indexOf('--off'), 1).length > 0;
const repo = opt('--repo'), target = opt('--to') || 'bugfix-2.1.x';
if (!repo) { console.error('Usage: node test/tools/compare-engines.js --repo <Marlin clone> [--to REV] [release ...]'); process.exit(2); }

const CONFIGS = path.join(__dirname, '../../configs');
const releases = listStockReleases(CONFIGS);
const wanted = args.length ? args : releases.map(r => r.version).filter(v => migRules.versionToHex(v) >= '02000000');

const git = (...a) => cp.execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
const show = (rev, f) => git('show', `${rev}:Marlin/${f}`);
const FILES = ['Configuration.h', 'Configuration_adv.h'];
const enabledNames = d => new Set(Object.entries(d).filter(([, v]) => v.enabled).map(([n]) => n));

// Stock files of the target, and what a config.ini is applied to
const targetText = Object.fromEntries(FILES.map(f => [f, show(target, f)]));
const targetData = parseConfigsToFlatData(targetText[FILES[0]], targetText[FILES[1]]);
const targetOn = enabledNames(targetData);
const targetRenames = changesH.parseRenames(show(target, 'src/inc/Changes.h') + show(target, 'src/inc/SanityCheck.h'));

const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'abm-cmp-'));
const script = path.join(repo, 'buildroot/share/scripts/config-migrate.py');

const totals = { onlyPython: {}, onlyJs: {} };
let bad = 0;

for (const ver of wanted) {
  const dir = path.join(CONFIGS, ver);
  if (!fs.existsSync(path.join(dir, 'Configuration.h'))) { console.log(`${ver}: no embedded release`); continue; }

  // The user: stock files with every option the target no longer has turned on
  const stock = Object.fromEntries(FILES.map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
  const stockData = parseConfigsToFlatData(stock[FILES[0]], stock[FILES[1]]);
  // Options the target no longer has: turned on (default), or if --off the enabled ones turned off
  const gone = Object.keys(stockData).filter(n => !(n in targetData) && (off ? stockData[n].enabled : !stockData[n].enabled));
  const goneRe = off
    ? new RegExp(`^([ \\t]*)(#define[ \\t]+(?:${gone.join('|')})\\b)`, 'gm')
    : new RegExp(`^([ \\t]*)//[ \\t]*(#define[ \\t]+(?:${gone.join('|')})\\b)`, 'gm');
  const user = Object.fromEntries(FILES.map(f => [f, gone.length ? stock[f].replace(goneRe, off ? '$1//$2' : '$1$2') : stock[f]]));

  const inDir = path.join(tmp, ver, 'in'), outDir = path.join(tmp, ver, 'out');
  fs.mkdirSync(inDir, { recursive: true });
  for (const f of FILES) fs.writeFileSync(path.join(inDir, f), user[f]);

  // config-migrate.py
  let py, stale = [];
  try {
    cp.execFileSync('python3', [script, inDir, '--to', target, '-o', outDir, '--repo', repo], { encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 28 });
    const pyData = parseConfigsToFlatData(fs.readFileSync(path.join(outDir, FILES[0]), 'utf8'), fs.readFileSync(path.join(outDir, FILES[1]), 'utf8'));
    py = enabledNames(pyData);
    // config-migrate.py leaves options the target dropped in the files ("stale"); the JS removes them
    stale = [...py].filter(n => !(n in targetData)).sort();
    for (const n of stale) py.delete(n);
  } catch (e) {
    console.log(`${ver}: config-migrate.py failed: ${String(e.stderr || e.message).trim().split('\n').pop()}`);
    bad++; continue;
  }

  // The JS rules, on the user's changes only, applied to the target's stock files the way config.py does
  const userData = parseConfigsToFlatData(user[FILES[0]], user[FILES[1]]);
  const hex = stock[FILES[0]].match(/^#define CONFIGURATION_H_VERSION\s+(\d+)/m)[1];
  const base = findStockBase(userData, hex, releases);
  const res = migRules.migrateConfig(base ? base.changes : userData, ver, '2.1.3.1');
  changesH.applyRenames(res.config, targetRenames, res.log, res.warnings);
  const migrated = res.config;
  const js = new Set(targetOn);
  for (const [n, v] of Object.entries(migrated)) {
    if (!(n in targetData)) continue;           // config.py can only change options that exist
    if (v.enabled) js.add(n); else js.delete(n);
  }

  const onlyPython = [...py].filter(n => !js.has(n)).sort(),
        onlyJs     = [...js].filter(n => !py.has(n)).sort();
  if (verbose) { console.log('   stale in python output: ' + stale.length + ' ' + stale.slice(0, 8).join(' ')); console.log('   python-only: ' + onlyPython.join(' ')); console.log('   js-only:     ' + onlyJs.join(' ')); }
  for (const n of onlyPython) totals.onlyPython[n] = (totals.onlyPython[n] || 0) + 1;
  for (const n of onlyJs)     totals.onlyJs[n]     = (totals.onlyJs[n] || 0) + 1;
  console.log(`${ver.padEnd(9)} turned ${off ? 'off' : 'on'} ${String(gone.length).padStart(3)} removed options | only python ${String(onlyPython.length).padStart(3)} | only js ${String(onlyJs.length).padStart(3)}`
    + (onlyPython.length ? `   e.g. python-only: ${onlyPython.slice(0, 4).join(' ')}` : ''));
}

const top = o => Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
console.log('\nOptions config-migrate.py enables that the JS rules do not (count of releases):');
for (const [n, c] of top(totals.onlyPython)) console.log(`  ${String(c).padStart(3)}  ${n}`);
console.log('\nOptions the JS rules enable that config-migrate.py does not:');
for (const [n, c] of top(totals.onlyJs)) console.log(`  ${String(c).padStart(3)}  ${n}`);

fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
