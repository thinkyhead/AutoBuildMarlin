#!/usr/bin/env node
/**
 * Auto Build Marlin — Import (do_import) tests
 *
 * Standalone (no VSCode): runs abm/importsrc.js directly, and runs abm/importer.js
 * against a stub `vscode` module to exercise the whole Import command:
 * pick old configs → detect version → migrate to the open project's version → config.ini.
 *
 * Usage:
 *   node test/suite/import-source.test.js
 */

'use strict';

const path = require('path'),
         fs = require('fs'),
         os = require('os'),
     crypto = require('crypto'),
     Module = require('module');

const ROOT = path.join(__dirname, '../..');

// ---------------------------------------------------------------
// Stub the VSCode API (the importer needs it at load time) and the
// browser globals schema.js expects.
// ---------------------------------------------------------------

const ui = { info: [], warn: [], error: [], pick: null, executed: [] };
const vscodeStub = {
  workspace: { workspaceFolders: [] },
  commands: { executeCommand: c => { ui.executed.push(c); }, registerCommand: () => {} },
  window: {
    showInformationMessage: m => { ui.info.push(m); return Promise.resolve(undefined); },
    showWarningMessage:     m => { ui.warn.push(m); return Promise.resolve(undefined); },
    showErrorMessage:       m => { ui.error.push(m); return Promise.resolve(undefined); },
    showOpenDialog:         () => Promise.resolve(ui.pick ? [{ fsPath: ui.pick }] : undefined),
    createOutputChannel:    () => ({ appendLine() {}, clear() {}, show() {} }),
  },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? vscodeStub : origLoad.call(this, request, ...rest);
};

global.jQuery = { noConflict() { return this; } };
global.$ = global.jQuery;
global.window = { jQuery: global.jQuery };
String.prototype.dequote = function () { return this.replace(/^\s*"|"\s*$/g, '').replace(/\\/g, ''); };
String.prototype.toTitleCase = function () { return this.replace(/\b([A-Z])(\w+)\b/gi, (_, a, b) => a.toUpperCase() + b.toLowerCase()); };
String.prototype.toLabel = function () { return this.replace(/[\[\]]/g, '').replace(/_/g, ' ').toTitleCase(); };
Number.prototype.limit = function (a, b) { return b == null ? (this > a ? a : this) : (this < a ? a : this > b ? b : this); };

const impsrc = require('../../abm/importsrc');

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------

const tmpRoot = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'abm-import-'));
const embedded = (ver, f) => fs.readFileSync(path.join(ROOT, 'configs', ver, f), 'utf8');
const sha = f => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

function write(dir, name, text) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
}

// An old config folder from an embedded release, with a recognizable user edit
function makeOld(name, ver, opts = {}) {
  const dir = path.join(tmpRoot, name);
  let cfg = embedded(ver, 'Configuration.h');
  for (const n of opts.enable || []) cfg = cfg.replace(new RegExp(`^//(#define ${n}\\b)`, 'm'), '$1');
  cfg = cfg.replace(/^#define DEFAULT_AXIS_STEPS_PER_UNIT .*$/m, '#define DEFAULT_AXIS_STEPS_PER_UNIT   { 81, 82, 401, 93 }');
  write(dir, 'Configuration.h', opts.hexOverride ? cfg.replace(/^(#define CONFIGURATION_H_VERSION\s+)\S+/m, `$1${opts.hexOverride}`) : cfg);
  if (!opts.noAdv) write(dir, 'Configuration_adv.h', embedded(ver, 'Configuration_adv.h'));
  return dir;
}

// The open project: stock configs of a release, with Version.h at the given MARLIN_HEX_VERSION
function makeWorkspace(name, ver, hex) {
  const wr = path.join(tmpRoot, name), m = path.join(wr, 'Marlin');
  write(m, 'Configuration.h', embedded(ver, 'Configuration.h'));
  write(m, 'Configuration_adv.h', embedded(ver, 'Configuration_adv.h'));
  write(path.join(m, 'src', 'inc'), 'Version.h', `#define SHORT_BUILD_VERSION "test"\n#define MARLIN_HEX_VERSION ${hex}\n`);
  write(path.join(m, 'src', 'inc'), 'Changes.h', '#if 0\n#elif defined(Z_PROBE_END_SCRIPT)\n  #error "Z_PROBE_END_SCRIPT is now EVENT_GCODE_AFTER_G29."\n#endif\n');
  return wr;
}

// Point the importer at a workspace (marlin.js reads these when the extension loads the project)
function openWorkspace(wr) {
  const marlin = require('../../abm/js/marlin');
  marlin.workspaceRoot = wr;
  const m = path.join(wr, 'Marlin');
  marlin.files.config.text     = fs.readFileSync(path.join(m, 'Configuration.h'), 'utf8');
  marlin.files.config_adv.text = fs.readFileSync(path.join(m, 'Configuration_adv.h'), 'utf8');
  marlin.files.version.text    = fs.readFileSync(path.join(m, 'src', 'inc', 'Version.h'), 'utf8');
}

function resetUI(pick) { ui.info = []; ui.warn = []; ui.error = []; ui.executed = []; ui.pick = pick; }

// ---------------------------------------------------------------
// Tests
// ---------------------------------------------------------------

const TESTS = [
  {
    name: 'findConfigFiles: file, folder, Marlin folder, project root',
    run: () => {
      const e = [], proj = path.join(tmpRoot, 'proj');
      write(path.join(proj, 'Marlin'), 'Configuration.h', '#define CONFIGURATION_H_VERSION 02000500\n');
      write(path.join(proj, 'Marlin'), 'Configuration_adv.h', '');
      const want = path.join(proj, 'Marlin');
      for (const [label, pick] of [['project root', proj], ['Marlin folder', want],
                                   ['Configuration.h file', path.join(want, 'Configuration.h')],
                                   ['Configuration_adv.h file', path.join(want, 'Configuration_adv.h')]]) {
        const f = impsrc.findConfigFiles(pick);
        if (!f || f.dir !== want || !f.adv) e.push(`${label}: expected ${want} with both files, got ${JSON.stringify(f)}`);
      }
      return e;
    }
  },
  {
    name: 'findConfigFiles: nothing found, missing path, no _adv',
    run: () => {
      const e = [], empty = path.join(tmpRoot, 'empty');
      fs.mkdirSync(empty, { recursive: true });
      if (impsrc.findConfigFiles(empty) !== null) e.push('empty folder should give null');
      if (impsrc.findConfigFiles(path.join(tmpRoot, 'nope')) !== null) e.push('missing path should give null');
      if (impsrc.findConfigFiles('') !== null) e.push('empty string should give null');
      const f = impsrc.findConfigFiles(makeOld('noadv', '2.0.5', { noAdv: true }));
      if (!f || f.adv !== null) e.push('missing Configuration_adv.h should give adv: null');
      return e;
    }
  },
  {
    name: 'defineValue: reads enabled defines only',
    run: () => {
      const e = [], t = '//#define FOO 1\n  #define BAR 02010300 // note\n#define BAZ\n';
      if (impsrc.defineValue(t, 'FOO') !== '') e.push('commented FOO should be empty');
      if (impsrc.defineValue(t, 'BAR') !== '02010300') e.push('BAR should be 02010300');
      if (impsrc.defineValue(t, 'MISSING') !== '') e.push('missing option should be empty');
      return e;
    }
  },
  {
    name: 'do_import 2.0.9.5 → project at 02010301: user edit kept, config.ini + backup written',
    run: async () => {
      const e = [], old = makeOld('old2095', '2.0.9.5'), wr = makeWorkspace('ws1', '2.1.3', '02010301');
      const before = sha(path.join(old, 'Configuration.h'));
      openWorkspace(wr); resetUI(old);
      await require('../../abm/importer').do_import();
      const ini = path.join(wr, 'Marlin', 'config.ini');
      if (ui.error.length) e.push('unexpected errors: ' + ui.error.join('; '));
      if (!fs.existsSync(ini)) return e.concat('config.ini was not written');
      const text = fs.readFileSync(ini, 'utf8');
      if (!/^default_axis_steps_per_unit\s+=\s+\{ 81, 82, 401, 93 \}$/m.test(text)) e.push('user DEFAULT_AXIS_STEPS_PER_UNIT is not a live line in config.ini');
      // Only the user's change is migrated, not the whole old config
      const live = text.split('\n').filter(l => /^\w/.test(l)).filter(l => !/^ini_use_config/.test(l));
      if (live.length !== 1) e.push(`expected only the user's change in config.ini, got ${live.length} live lines: ${live.slice(0, 5).join(' | ')}`);
      if (!ui.info.some(m => m.startsWith('Config imported 2.0.9.5 → 2.1.3.1'))) e.push('expected "Config imported 2.0.9.5 → 2.1.3.1", got ' + JSON.stringify(ui.info));
      const bk = path.join(wr, 'config', 'backup');
      if (!fs.existsSync(bk) || !fs.readdirSync(bk).some(d => d.startsWith('pre-migrate-'))) e.push('project configs were not backed up');
      if (sha(path.join(old, 'Configuration.h')) !== before) e.push('picked Configuration.h was modified');
      return e;
    }
  },
  {
    name: 'do_import: renames listed in the project\'s Changes.h are applied',
    run: async () => {
      const e = [], old = makeOld('oldren', '2.0.9.5', { enable: ['Z_PROBE_END_SCRIPT'] }), wr = makeWorkspace('ws5', '2.1.3', '02010301');
      openWorkspace(wr); resetUI(old);
      await require('../../abm/importer').do_import();
      const text = fs.readFileSync(path.join(wr, 'Marlin', 'config.ini'), 'utf8');
      if (!/^event_gcode_after_g29\s+=/m.test(text)) e.push('event_gcode_after_g29 should be a live line');
      if (/z_probe_end_script/.test(text)) e.push('z_probe_end_script should be gone');
      return e;
    }
  },
  {
    name: 'do_import: same version still imports (no "up to date" bail-out)',
    run: async () => {
      const e = [], old = makeOld('old213', '2.1.3'), wr = makeWorkspace('ws2', '2.1.3', '02010300');
      openWorkspace(wr); resetUI(path.join(old, 'Configuration.h'));
      await require('../../abm/importer').do_import();
      if (!fs.existsSync(path.join(wr, 'Marlin', 'config.ini'))) e.push('config.ini was not written');
      if (ui.info.some(m => /up to date/.test(m))) e.push('same-version import must not say "up to date"');
      if (!ui.info.some(m => m.startsWith('Config imported 2.1.3 → 2.1.3'))) e.push('expected an imported message, got ' + JSON.stringify(ui.info));
      return e;
    }
  },
  {
    name: 'do_import: configs newer than the project are refused',
    run: async () => {
      const e = [], old = makeOld('oldnew', '2.1.3', { hexOverride: '02010301' }), wr = makeWorkspace('ws3', '2.1.3', '02010300');
      openWorkspace(wr); resetUI(old);
      await require('../../abm/importer').do_import();
      if (fs.existsSync(path.join(wr, 'Marlin', 'config.ini'))) e.push('config.ini must not be written');
      if (!ui.warn.some(m => /newer than firmware/.test(m))) e.push('expected a "newer than firmware" warning, got ' + JSON.stringify(ui.warn));
      return e;
    }
  },
  {
    name: 'do_import: folder with no Configuration.h, cancelled pick, no version',
    run: async () => {
      const e = [], wr = makeWorkspace('ws4', '2.1.3', '02010300'), imp = require('../../abm/importer');
      openWorkspace(wr);
      resetUI(path.join(tmpRoot, 'empty'));
      await imp.do_import();
      if (!ui.error.some(m => /No Configuration\.h found/.test(m))) e.push('expected "No Configuration.h found", got ' + JSON.stringify(ui.error));
      resetUI(null);
      await imp.do_import();
      if (ui.error.length || ui.info.length || ui.warn.length) e.push('a cancelled pick must say nothing');
      const nover = path.join(tmpRoot, 'nover');
      write(nover, 'Configuration.h', '#define EXTRUDERS 1\n');
      resetUI(nover);
      await imp.do_import();
      if (!ui.error.some(m => /CONFIGURATION_H_VERSION/.test(m))) e.push('expected a missing-version error, got ' + JSON.stringify(ui.error));
      if (fs.existsSync(path.join(wr, 'Marlin', 'config.ini'))) e.push('config.ini must not be written');
      return e;
    }
  },
];

(async () => {
  console.log('\n  Auto Build Marlin — Import Tests\n');
  let passed = 0, failed = 0;
  for (const t of TESTS) {
    let errors;
    try { errors = await t.run(); } catch (err) { errors = ['threw: ' + (err.stack || err.message)]; }
    if (errors.length) { failed++; console.log(`  ❌ FAIL  ${t.name}\n      ${errors.join('\n      ')}`); }
    else               { passed++; console.log(`  ✅ PASS  ${t.name}`); }
  }
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
