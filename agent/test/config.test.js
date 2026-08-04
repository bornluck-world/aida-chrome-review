import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, REPOSITORY_ROOT, aidaHome, configPath, loadConfig } from '../src/config.js';

test('relay stays off by default but the browser launcher can opt in through the environment', () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-config-test-'));
  const previous = process.env.AIDA_RELAY_ENABLED;

  try {
    delete process.env.AIDA_RELAY_ENABLED;
    assert.equal(DEFAULTS.relay.enabled, false);
    assert.equal(DEFAULTS.webShellMode, 'off');
    assert.equal(DEFAULTS.visiblePowerShell, false);
    // Well under every site's composer limit on purpose: a part too small costs
    // one extra round trip, a part too large costs a refused message.
    assert.equal(DEFAULTS.flowResultMaxChars, 8_000);
    assert.equal(DEFAULTS.flowScriptDirectory, join(REPOSITORY_ROOT, 'aida-temp-script'));
    assert.equal(loadConfig({ home, configFile: join(home, 'config.json') }).relay.enabled, false);

    process.env.AIDA_RELAY_ENABLED = 'true';
    assert.equal(loadConfig({ home, configFile: join(home, 'config.json') }).relay.enabled, true);
  } finally {
    if (previous === undefined) delete process.env.AIDA_RELAY_ENABLED;
    else process.env.AIDA_RELAY_ENABLED = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('a relative Flow script directory resolves from the repository root', () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-config-flow-script-test-'));
  const previous = process.env.AIDA_FLOW_SCRIPT_DIRECTORY;

  try {
    process.env.AIDA_FLOW_SCRIPT_DIRECTORY = './custom-flow-scripts';
    assert.equal(
      loadConfig({ home, configFile: join(home, 'config.json') }).flowScriptDirectory,
      join(REPOSITORY_ROOT, 'custom-flow-scripts'),
    );
  } finally {
    if (previous === undefined) delete process.env.AIDA_FLOW_SCRIPT_DIRECTORY;
    else process.env.AIDA_FLOW_SCRIPT_DIRECTORY = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('visible PowerShell can be disabled through the environment', () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-config-visible-test-'));
  const previous = process.env.AIDA_VISIBLE_POWERSHELL;

  try {
    process.env.AIDA_VISIBLE_POWERSHELL = 'false';
    assert.equal(loadConfig({ home, configFile: join(home, 'config.json') }).visiblePowerShell, false);
    process.env.AIDA_VISIBLE_POWERSHELL = 'true';
    assert.equal(loadConfig({ home, configFile: join(home, 'config.json') }).visiblePowerShell, true);
  } finally {
    if (previous === undefined) delete process.env.AIDA_VISIBLE_POWERSHELL;
    else process.env.AIDA_VISIBLE_POWERSHELL = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('config.json is a committed project file at the repository root, not state', () => {
  const previous = process.env.AIDA_CONFIG;
  try {
    delete process.env.AIDA_CONFIG;
    assert.equal(configPath(), join(REPOSITORY_ROOT, 'config.json'));
    // The point of the move: it is readable, diffable and reviewable, so it
    // must not sit inside the gitignored state directory.
    assert.notEqual(configPath(), join(aidaHome(), 'config.json'));
    assert.ok(existsSync(configPath()), 'the repository ships a config.json');

    process.env.AIDA_CONFIG = join(tmpdir(), 'somewhere-else.json');
    assert.equal(configPath(), join(tmpdir(), 'somewhere-else.json'));
  } finally {
    if (previous === undefined) delete process.env.AIDA_CONFIG;
    else process.env.AIDA_CONFIG = previous;
  }
});

test('an explicit configFile keeps the repository config out of a test run', () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-config-isolation-'));
  try {
    // The committed config enables relay and may set a permissive shellMode.
    // Tests that pin defaults must not inherit either, so isolation has to be
    // stated rather than assumed from `home`.
    const isolated = loadConfig({ home, configFile: join(home, 'config.json') });
    assert.equal(isolated.shellMode, 'off');
    assert.equal(isolated.relay.enabled, DEFAULTS.relay.enabled);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('default AIDA_HOME is the gitignored repository-local .aida directory', () => {
  const previous = process.env.AIDA_HOME;
  try {
    delete process.env.AIDA_HOME;
    assert.equal(aidaHome(), join(fileURLToPath(new URL('../..', import.meta.url)), '.aida'));
  } finally {
    if (previous === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previous;
  }
});

test('a mistyped command timeout is refused at startup, not at the first command', () => {
  // The failure mode this guards is silent and total: a string or a float
  // reaches `setTimeout` as NaN and fires on the next tick, so every command is
  // killed the instant it starts. That looks like broken PowerShell, not a
  // mistyped config, and the runner is the last place anyone would look.
  const home = mkdtempSync(join(tmpdir(), 'aida-config-timeout-test-'));
  const configFile = join(home, 'config.json');

  try {
    writeFileSync(configFile, JSON.stringify({ commandTimeoutMs: '5min' }));
    assert.throws(() => loadConfig({ home, configFile }), /commandTimeoutMs/);

    writeFileSync(configFile, JSON.stringify({ commandTimeoutMs: 600_000 }));
    assert.equal(loadConfig({ home, configFile }).commandTimeoutMs, 600_000);

    // Five minutes: long enough for an install or a build, still a ceiling
    // rather than a licence — the setup prompt asks for steps of about a minute.
    assert.equal(DEFAULTS.commandTimeoutMs, 300_000);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
