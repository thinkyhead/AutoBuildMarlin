#!/usr/bin/env node
/**
 * Auto Build Marlin — Changes-only migration tests
 *
 * Only what the user changed from their stock starting point is migrated, so old
 * defaults aren't re-applied over the new ones. The stock files are the embedded
 * configs/<version>/ releases.
 *
 * Usage:
 *   node test/suite/changes.test.js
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
         fs = require('fs');

const { parseConfigsToFlatData, flatDataToConfigIni } = require('../../abm/flatdata'),
      { listStockReleases, diffFlatData, findStockBase } = require('../../abm/changes'),
                                                migRules = require('../../abm/migration-rules');

const CONFIGS = path.join(__dirname, '../../configs'),
     releases = listStockReleases(CONFIGS);

const stockText = (ver, f) => fs.readFileSync(path.join(CONFIGS, ver, f), 'utf8');
const hexOf = ver => stockText(ver, 'Configuration.h').match(/^#define CONFIGURATION_H_VERSION\s+(\d+)/m)[1];

// A user's flat data: the stock files of `ver` with some edits to Configuration.h
function userData(ver, edit = t => t) {
  return parseConfigsToFlatData(edit(stockText(ver, 'Configuration.h')), stockText(ver, 'Configuration_adv.h'));
}
const names = o => Object.keys(o).sort();

const TESTS = [
  {
    name: 'embedded releases are listed with their config versions',
    run: () => {
      const e = [];
      if (releases.length < 20) e.push(`expected 20+ releases, got ${releases.length}`);
      for (const r of releases)
        if (!r.hex) e.push(`${r.version} has no CONFIGURATION_H_VERSION`);
      return e;
    }
  },
  {
    name: 'an unmodified stock config has no changes, and its release is found',
    run: () => {
      const e = [];
      for (const ver of ['2.0.9.5', '2.1.2.4', '2.1.3']) {
        const b = findStockBase(userData(ver), hexOf(ver), releases);
        if (!b) { e.push(`${ver}: no base found`); continue; }
        if (b.version !== ver) e.push(`${ver}: found base ${b.version}`);
        if (Object.keys(b.changes).length) e.push(`${ver}: expected no changes, got ${names(b.changes).slice(0, 5)}`);
      }
      return e;
    }
  },
  {
    name: 'only the user\'s edits are changes',
    run: () => {
      const e = [], user = userData('2.0.9.5', t => t
        .replace(/^#define DEFAULT_AXIS_STEPS_PER_UNIT .*$/m, '#define DEFAULT_AXIS_STEPS_PER_UNIT   { 81, 82, 401, 93 }')
        .replace(/^#define TEMP_SENSOR_0 .*$/m, '#define TEMP_SENSOR_0 5')
        .replace('//#define S_CURVE_ACCELERATION', '#define S_CURVE_ACCELERATION'));
      const b = findStockBase(user, hexOf('2.0.9.5'), releases);
      if (!b || b.version !== '2.0.9.5') return ['base should be 2.0.9.5: ' + (b && b.version)];
      const got = names(b.changes).join(','), want = 'DEFAULT_AXIS_STEPS_PER_UNIT,S_CURVE_ACCELERATION,TEMP_SENSOR_0';
      if (got !== want) e.push(`changes: expected ${want}, got ${got}`);
      return e;
    }
  },
  {
    name: 'turning off a stock option is a change, written as "name = off"',
    run: () => {
      const user = userData('2.1.3', t => t.replace(/^(#define EXTRUDERS\b.*)$/m, '//$1'));
      const b = findStockBase(user, hexOf('2.1.3'), releases);
      if (!b || !b.changes.EXTRUDERS || b.changes.EXTRUDERS.enabled !== false)
        return ['EXTRUDERS should be a disabled change: ' + JSON.stringify(b && b.changes.EXTRUDERS)];
      const ini = flatDataToConfigIni(b.changes, { header: false, off: true });
      return /^extruders\s+=\s+off$/m.test(ini) ? [] : ['expected "extruders = off" in:\n' + ini];
    }
  },
  {
    name: 'the value of an option that is off in both files is not a change; an added option is',
    run: () => {
      const stock = { A: { value: '1', enabled: false }, B: { value: '2', enabled: true }, C: { value: '3', enabled: true } },
             user = { A: { value: '9', enabled: false }, B: { value: ' 2 ', enabled: true }, C: { value: '4', enabled: true }, MINE: { value: '', enabled: true } };
      const got = names(diffFlatData(user, stock)).join(',');
      return got === 'C,MINE' ? [] : [`expected C,MINE, got ${got}`];
    }
  },
  {
    name: 'releases sharing a config version: the one the user started from wins',
    run: () => {
      const e = [], shared = releases.filter(r => r.hex === '02010206').map(r => r.version);
      if (shared.length < 2) return ['expected 2.1.2.6 and 2.1.2.7 to share a config version, got ' + shared];
      for (const ver of shared) {
        const b = findStockBase(userData(ver), '02010206', releases);
        if (!b || Object.keys(b.changes).length) e.push(`${ver}: expected a base with no changes, got ${b && b.version} (${b && Object.keys(b.changes).length} changes)`);
      }
      return e;
    }
  },
  {
    name: 'a newer config version than any release uses the newest earlier release',
    run: () => {
      const b = findStockBase(userData('2.1.3'), '02010301', releases);
      return b && b.version === '2.1.3' && !Object.keys(b.changes).length ? [] : ['expected base 2.1.3 with no changes, got ' + (b && b.version)];
    }
  },
  {
    name: 'a config version older than every release has no base',
    run: () => findStockBase(userData('2.1.3'), '010100', releases) === null ? [] : ['expected null']
  },
  {
    name: 'migrating only the changes: renames apply, and nothing else is carried along',
    run: () => {
      const e = [], user = userData('2.0.9.5', t => t
        .replace('//#define Z_HOMING_HEIGHT', '#define Z_HOMING_HEIGHT')
        .replace(/^#define X_BED_SIZE .*$/m, '#define X_BED_SIZE 235'));
      const b = findStockBase(user, hexOf('2.0.9.5'), releases);
      const out = migRules.migrateConfig(b.changes, '2.0.9.5', '2.1.3.1').config;
      const ini = flatDataToConfigIni(out, { header: false, off: true });
      const live = ini.split('\n').filter(l => /^\w/.test(l)).map(l => l.split(/\s+/)[0]);
      if (!live.includes('x_bed_size')) e.push('x_bed_size should be a live line');
      if (live.includes('z_homing_height') || !live.includes('z_clearance_for_homing')) e.push('Z_HOMING_HEIGHT should have become Z_CLEARANCE_FOR_HOMING: ' + live.join(' '));
      if (live.length > 4) e.push(`only the changes expected, got ${live.length}: ${live.join(' ')}`);
      return e;
    }
  },
];

console.log('\n  Auto Build Marlin — Changes-only Migration Tests\n');
let passed = 0, failed = 0;
for (const t of TESTS) {
  let errors;
  try { errors = t.run(); } catch (err) { errors = ['threw: ' + (err.stack || err.message)]; }
  if (errors.length) { failed++; console.log(`  ❌ FAIL  ${t.name}\n      ${errors.join('\n      ')}`); }
  else               { passed++; console.log(`  ✅ PASS  ${t.name}`); }
}
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
