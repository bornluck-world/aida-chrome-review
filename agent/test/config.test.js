import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, REPOSITORY_ROOT, aidaHome, loadConfig } from '../src/config.js';

test('relay stays off by default but the browser launcher can opt in through the environment', () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-config-test-'));
  const previous = process.env.AIDA_RELAY_ENABLED;

  try {
    delete process.env.AIDA_RELAY_ENABLED;
    assert.equal(DEFAULTS.relay.enabled, false);
    assert.equal(DEFAULTS.webShellMode, 'off');
    assert.equal(DEFAULTS.visiblePowerShell, true);
    assert.equal(DEFAULTS.flowScriptDirectory, join(REPOSITORY_ROOT, 'aida-temp-script'));
    assert.equal(loadConfig({ home }).relay.enabled, false);

    process.env.AIDA_RELAY_ENABLED = 'true';
    assert.equal(loadConfig({ home }).relay.enabled, true);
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
      loadConfig({ home }).flowScriptDirectory,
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
    assert.equal(loadConfig({ home }).visiblePowerShell, false);
    process.env.AIDA_VISIBLE_POWERSHELL = 'true';
    assert.equal(loadConfig({ home }).visiblePowerShell, true);
  } finally {
    if (previous === undefined) delete process.env.AIDA_VISIBLE_POWERSHELL;
    else process.env.AIDA_VISIBLE_POWERSHELL = previous;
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
