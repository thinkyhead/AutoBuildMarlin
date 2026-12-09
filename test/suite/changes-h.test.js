#!/usr/bin/env node
/**
 * Auto Build Marlin — Changes.h rename tests
 *
 * The open Marlin project's Changes.h / SanityCheck.h list every renamed option as
 * `#error "X is now Y."`. abm/changes-h.js reads them (a port of config-migrate.py's
 * changes_renames) and applies them to the migrated flat data.
 *
 * Usage:
 *   node test/suite/changes-h.test.js
 */

'use strict';

const { parseRenames, applyRenames, expand } = require('../../abm/changes-h'),
      rules = require('../../abm/migration-rules');

const CHANGES = `
#if CONFIGURATION_H_VERSION < 1
  #error "Z_PROBE_END_SCRIPT is now EVENT_GCODE_AFTER_G29."
#elif defined(ANET_FULL_GRAPHICS_LCD_ALT_WIRING)
  #error "ANET_FULL_GRAPHICS_LCD_ALT_WIRING is now CTC_A10S_A13."
#elif defined(MINIMUM_STEPPER_PULSE)
  #error "MINIMUM_STEPPER_PULSE (in µs) is now MINIMUM_STEPPER_PULSE_NS. Multiply old MINIMUM_STEPPER_PULSE x 1000!"
#elif defined(TOUCH_IDLE_SLEEP)
  #error "TOUCH_IDLE_SLEEP (seconds) is now DISPLAY_SLEEP_MINUTES (minutes)."
#elif defined(MORGAN_SCARA)
  #error "MORGAN_SCARA is now just SCARA."
#elif defined(OLD_E0_FOO) || defined(OLD_E1_FOO)
  #error "OLD_E[0-1]_FOO is now NEW_E[0-1]_FOO."
#elif defined(A_THING)
  #error "A_THING has been renamed to B_THING."
#elif defined(DEPRECATED_THING)
  #error "DEPRECATED_THING is deprecated. Use SHINY_THING instead."
#elif defined(SD_DETECT_INVERTED)
  #error "SD_DETECT_INVERTED is now SD_DETECT_STATE (HIGH)."
#elif defined(LOOKS_LIKE_A_RENAME)
  #error "Remove LOOKS_LIKE_A_RENAME from Configuration.h."
#endif
`;

const TESTS = [
  {
    name: 'parseRenames: the message forms',
    run: () => {
      const e = [], r = parseRenames(CHANGES), want = {
        Z_PROBE_END_SCRIPT: ['EVENT_GCODE_AFTER_G29', false],
        ANET_FULL_GRAPHICS_LCD_ALT_WIRING: ['CTC_A10S_A13', false],
        MORGAN_SCARA: ['SCARA', false],
        A_THING: ['B_THING', false],
        DEPRECATED_THING: ['SHINY_THING', false],
        MINIMUM_STEPPER_PULSE: ['MINIMUM_STEPPER_PULSE_NS', true],   // says more than a rename
        TOUCH_IDLE_SLEEP: ['DISPLAY_SLEEP_MINUTES', true],
        SD_DETECT_INVERTED: ['SD_DETECT_STATE', true],
      };
      for (const [old, [to, note]] of Object.entries(want)) {
        if (!r[old]) e.push(`${old}: not found`);
        else if (r[old].to !== to || !!r[old].note !== note) e.push(`${old}: expected ${to}${note ? ' with a note' : ''}, got ${JSON.stringify(r[old])}`);
      }
      if (r.LOOKS_LIKE_A_RENAME) e.push('"Remove X from Configuration.h" is not a rename');
      return e;
    }
  },
  {
    name: 'parseRenames: [0-1] groups expand per index',
    run: () => {
      const r = parseRenames(CHANGES), e = [];
      for (const i of [0, 1]) if (r[`OLD_E${i}_FOO`]?.to !== `NEW_E${i}_FOO`) e.push(`OLD_E${i}_FOO => ${JSON.stringify(r[`OLD_E${i}_FOO`])}`);
      if (JSON.stringify(expand('E[0-2]_X').map(([, n]) => n)) !== '["E0_X","E1_X","E2_X"]') e.push('expand([0-2])');
      if (JSON.stringify(expand('X_(MIN|MAX)_Y').map(([, n]) => n)) !== '["X_MIN_Y","X_MAX_Y"]') e.push('expand((MIN|MAX))');
      return e;
    }
  },
  {
    name: 'applyRenames: plain renames keep value and enabled state',
    run: () => {
      const e = [], log = [], warn = [], r = parseRenames(CHANGES);
      const cfg = {
        Z_PROBE_END_SCRIPT: { value: '"G28"', enabled: true },
        MORGAN_SCARA: { value: '', enabled: false },
        UNRELATED: { value: '1', enabled: true },
      };
      applyRenames(cfg, r, log, warn);
      if (cfg.EVENT_GCODE_AFTER_G29?.value !== '"G28"' || !cfg.EVENT_GCODE_AFTER_G29.enabled) e.push('EVENT_GCODE_AFTER_G29: ' + JSON.stringify(cfg.EVENT_GCODE_AFTER_G29));
      if (!cfg.SCARA || cfg.SCARA.enabled !== false) e.push('SCARA should stay disabled: ' + JSON.stringify(cfg.SCARA));
      if ('Z_PROBE_END_SCRIPT' in cfg || 'MORGAN_SCARA' in cfg) e.push('old names should be gone');
      if (cfg.UNRELATED.value !== '1') e.push('unrelated option changed');
      return e;
    }
  },
  {
    name: 'applyRenames: values that change units are converted',
    run: () => {
      const e = [], r = parseRenames(CHANGES), cfg = {
        MINIMUM_STEPPER_PULSE: { value: '2', enabled: true },
        TOUCH_IDLE_SLEEP: { value: '90', enabled: true },
      };
      applyRenames(cfg, r, [], []);
      if (cfg.MINIMUM_STEPPER_PULSE_NS?.value !== '2000') e.push('MINIMUM_STEPPER_PULSE_NS should be 2000: ' + JSON.stringify(cfg.MINIMUM_STEPPER_PULSE_NS));
      if (cfg.DISPLAY_SLEEP_MINUTES?.value !== '2') e.push('DISPLAY_SLEEP_MINUTES should be 2 (90 s rounded up): ' + JSON.stringify(cfg.DISPLAY_SLEEP_MINUTES));
      return e;
    }
  },
  {
    name: 'applyRenames: a rename that needs more than a new name is left for the user, with a warning',
    run: () => {
      const e = [], warn = [], cfg = { SD_DETECT_INVERTED: { value: '', enabled: true } };
      applyRenames(cfg, parseRenames(CHANGES), [], warn);
      if (!('SD_DETECT_INVERTED' in cfg) || 'SD_DETECT_STATE' in cfg) e.push('should not be renamed without a value conversion');
      if (!warn.some(w => /SD_DETECT_STATE/.test(w))) e.push('expected a warning, got ' + JSON.stringify(warn));
      return e;
    }
  },
  {
    name: 'applyRenames: the new name already set by the user is kept',
    run: () => {
      const cfg = { A_THING: { value: '1', enabled: true }, B_THING: { value: '2', enabled: true } };
      applyRenames(cfg, parseRenames(CHANGES), [], []);
      return cfg.B_THING.value === '2' ? [] : ['B_THING was overwritten: ' + JSON.stringify(cfg.B_THING)];
    }
  },
  {
    name: 'rules: an old option that is off migrates to a new option that is off',
    run: () => {
      const e = [], off = v => ({ value: v, enabled: false });
      const cases = [
        ['2.1.2.5', '2.1.2.6', { DEFAULT_Kp: off('22.2') }, 'DEFAULT_KP'],
        ['2.1.2.1', '2.1.2.2', { DISABLE_INACTIVE_EXTRUDER: off('true') }, 'DISABLE_OTHER_EXTRUDERS'],
        ['2.1.1', '2.1.2', { LIN_ADVANCE_K: off('0.22') }, 'ADVANCE_K'],
        ['2.1.2.5', '2.1.3', { MILLISECONDS_PREHEAT_TIME: off('0') }, 'PREHEAT_TIME_HOTEND_MS'],
      ];
      for (const [from, to, cfg, newName] of cases) {
        const out = rules.migrateConfig(cfg, from, to).config;
        if (!out[newName]) e.push(`${newName} missing after migrating ${Object.keys(cfg)[0]}`);
        else if (out[newName].enabled) e.push(`${newName} was turned on by migrating a disabled ${Object.keys(cfg)[0]}`);
      }
      return e;
    }
  },
  {
    name: 'rules: renames that were missing or forced on keep their state and value',
    run: () => {
      const e = [], on = v => ({ value: v, enabled: true }), off = v => ({ value: v, enabled: false });
      const chk = (cfg, from, to, name, value, enabled) => {
        const o = rules.migrateConfig(cfg, from, to).config[name];
        if (!o) e.push(`${name} missing`);
        else if (o.enabled !== enabled || (value !== undefined && o.value !== value)) e.push(`${name}: expected ${value}/${enabled}, got ${JSON.stringify(o)}`);
      };
      chk({ GRAPHICAL_TFT_ROTATE_180: on('') }, '2.0.7', '2.0.8', 'TFT_ROTATION', 'TFT_ROTATE_180', true);
      chk({ GRAPHICAL_TFT_ROTATE_180: off('') }, '2.0.7', '2.0.8', 'TFT_ROTATION', 'TFT_ROTATE_180', false);
      chk({ DGUS_LCD: on('') }, '2.0.1', '2.0.2', 'DGUS_LCD_UI', 'ORIGIN', true);
      chk({ NEOPIXEL_BKGD_LED_INDEX: off('3') }, '2.0.8.1', '2.0.8.2', 'NEOPIXEL_BKGD_INDEX_LAST', '3', false);
      chk({ NEOPIXEL_BKGD_LED_INDEX: on('3') }, '2.0.8.1', '2.0.8.2', 'NEOPIXEL_BKGD_INDEX_FIRST', '3', true);
      chk({ XPT2046_X_OFFSET: off('5') }, '2.0.7', '2.0.8', 'TOUCH_OFFSET_X', '5', false);
      chk({ CONTROLLERFAN_SPEED_Z_ONLY: off('127') }, '2.0.4', '2.0.5', 'CONTROLLER_FAN_USE_Z_ONLY', undefined, false);
      return e;
    }
  },
  {
    name: 'rules: MILLISECONDS_PREHEAT_TIME becomes only PREHEAT_TIME_HOTEND_MS',
    run: () => {
      const out = rules.migrateConfig({ MILLISECONDS_PREHEAT_TIME: { value: '5000', enabled: true } }, '2.1.2.5', '2.1.3').config;
      const e = [];
      if (out.PREHEAT_TIME_HOTEND_MS?.value !== '5000') e.push('PREHEAT_TIME_HOTEND_MS should be 5000');
      if ('PREHEAT_TIME_BED_MS' in out) e.push('PREHEAT_TIME_BED_MS is a new option and must not be set');
      return e;
    }
  },
];

console.log('\n  Auto Build Marlin — Changes.h Rename Tests\n');
let passed = 0, failed = 0;
for (const t of TESTS) {
  let errors;
  try { errors = t.run(); } catch (err) { errors = ['threw: ' + (err.stack || err.message)]; }
  if (errors.length) { failed++; console.log(`  ❌ FAIL  ${t.name}\n      ${errors.join('\n      ')}`); }
  else               { passed++; console.log(`  ✅ PASS  ${t.name}`); }
}
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
