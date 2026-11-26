import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { REPOSITORY_ROOT } from './paths.js';
import { MODEL_CATALOG, DEFAULT_MODEL_ID } from './providers/model-store.js';
import { API_CATALOG } from './providers/api-catalog.js';
import { mergeEndpoints } from './providers/endpoints.js';
// Ids only, and `shells.js` imports nothing at all — the same property
// `paths.js` was created for. A module with no dependencies of its own cannot
// take part in the import cycle that once deadlocked this file.
import { SHELL_IDS } from './shell/shells.js';
import { restrictToOwner } from './private-files.js';

// Re-exported: this was defined here, and plenty already imports it from here.
export { REPOSITORY_ROOT };

const DEFAULTS = {
  port: 8787,
  // §6.1 — loopback by default. `0.0.0.0` is an opt-in, set by hand in
  // config.json, that makes the web panel reachable over Tailscale or the LAN
  // (D210). A caller from another address then reaches the password-gated web
  // panel and nothing else — `remoteGuard` refuses the token, pairing and
  // every other route — so the shell endpoint is still not network-facing.
  host: '127.0.0.1',
  // §4 / D4 — execution is off until the user opts in.
  shellMode: 'off',
  // The debug ports `/electron/<port>` may reach (D503), added on this PC in
  // Manage → Debug ports. None until one is added.
  electronPorts: [],
  // §12.4 — external callers get their own mode, clamped so it can never be
  // more permissive than the local one.
  mcpShellMode: 'off',
  // Browser-authored AIDA_CALL requests have their own ceiling. The mode
  // chosen in the Flow UI may make a run stricter, never more permissive.
  webShellMode: 'off',
  /**
   * The ceiling for a chat turn answered by a **hosted** model.
   *
   * `auto`, by explicit request (2026-08-17). It was `approve`, on the argument
   * that a hosted model is a vendor's model reached over the network while a
   * local one runs on weights on this disk — and with the browser skill
   * enabled, the commands it composes can reach a browser holding live
   * signed-in sessions. That argument is still true and is why this is
   * *documented* rather than quietly flipped.
   *
   * What makes it defensible: **the clamp**. `shellMode` is still `off` by
   * default, and hosted can never be more permissive than local — so a fresh
   * install runs nothing whatever this says. This value only decides what
   * happens *after* someone deliberately turns local execution on: hosted then
   * follows, rather than stopping for a second approval the user has already
   * given once by raising `shellMode`.
   *
   * Set it back to `approve` — in `config.json` or from the Tools panel — for
   * the old two-gate behaviour.
   */
  hostedShellMode: 'auto',
  allowlist: [],
  // §12.4.1 — MCP is off by default and enabling the agent must not
  // silently enable an MCP shell.
  mcp: { enabled: false, browserTools: false, shell: true, peers: {} },
  // D4 web relay — experimental, off by default (§14.1).
  relay: { enabled: false },
  workingDir: null,
  // How long a command may run before the whole process tree is killed.
  //
  // Two minutes was sized for a shell tool answering a chat turn. Flow uses the
  // same runner for work nobody is watching, where two minutes is short enough
  // to be hit by ordinary steps — an install, a build, a large copy — and the
  // kill is reported as a non-zero exit with partial output, so the model reads
  // it as a broken script and rewrites a command that was never wrong.
  //
  // Five minutes is still a ceiling, not a licence: the setup prompt asks for
  // steps of about a minute, and a step that needs longer than five is one that
  // should have been split.
  commandTimeoutMs: 300_000,
  maxOutputBytes: 262_144,
  // Run through the hidden pipe runner. The visible runner opens a console per
  // job and leaves each finished one on screen at a close prompt, which a Flow
  // chain turns into a pile of windows to dismiss. Opt in per run from the
  // panel, or set this to true to make it the default again.
  visiblePowerShell: false,
  /**
   * Which shell a command gets when nobody names one.
   *
   * `null` means "whatever this machine prefers" — PowerShell on Windows, bash
   * everywhere else — decided by `preferredShellOrder` against what is actually
   * installed. Set it to `powershell` or `bash` to pin one.
   *
   * A **request, not an override.** Naming a shell that is not on the machine
   * falls back to the platform order rather than leaving the agent with no
   * shell, because the alternative is a config typo silently disabling every
   * shell surface at once — and the symptom of that is a missing tool, which is
   * the hardest kind of failure to trace back to its cause.
   */
  defaultShell: null,
  // Hold the machine awake for the length of a Flow run.
  //
  // On. A Flow run is unattended work by definition, and a machine that sleeps
  // through it does not pause the run — it strands it mid-chain, which is the
  // failure this whole area has been spent removing. The side effect is real
  // but it is bounded three ways: only while a run is live, only `system` (the
  // screen may still sleep), and the browser drops the hold by itself if this
  // process dies without releasing it.
  flowKeepAwake: true,
  // Flow materializes each approved call here before executing the .ps1.
  flowScriptDirectory: join(REPOSITORY_ROOT, 'aida-temp-script'),
  // When a result is too long for the composer, hand it over as an attached
  // file instead of paging it through the conversation.
  //
  // On, and only ever reached *after* the site has actually refused the
  // message, so it costs nothing on a result that fits — which is nearly all of
  // them. Sites that cannot take a file ignore this and keep the part chain;
  // the adapter answers that question, not this setting.
  //
  // The alternative it replaces is the reason it exists: at
  // `flowResultMaxChars` a 256KB output is 33 parts, so 33 messages from AIDA
  // and 32 replies asking for the next one, all inside the conversation the
  // actual task is trying to use.
  flowResultAsFile: true,
  // Characters of output per aida_result message, once a result has to be
  // parted at all.
  //
  // No longer a pre-emptive split: a result is offered to the composer whole
  // first, because the composer's real limit is unknown and far larger than
  // this, and pre-splitting is what manufactured the long chains. This is the
  // size used only after the site refuses the whole thing and a file is either
  // unavailable or refused too. Well under every site's limit on purpose: a
  // part too small costs one extra round trip, one too large costs a refusal.
  flowResultMaxChars: 8_000,
  // Minutes after startup during which /pair will accept a code.
  pairingWindowMinutes: 10,
  defaultProvider: null,
  providers: {},
  /**
   * Which skills are enabled, per surface.
   *
   * Naming a skill here cannot widen what the skill itself declares — the same
   * way the Flow UI can make a run stricter than `webShellMode` and never
   * looser.
   *
   * Being absent no longer means "off" in every case: a skill may declare
   * `auto` requirements and enable itself for any provider that meets them,
   * which is what lets one skill cover a capability rather than a list of
   * model names. `disabled` is the answer to that — an id listed there is
   * never enabled by either route.
   */
  skills: { chat: [], flow: [], relay: [], disabled: [] },
};

const SHELL_MODES = new Set(['off', 'approve', 'allowlist', 'auto']);
const LISTEN_HOSTS = new Set(['127.0.0.1', 'localhost', '0.0.0.0']);

export const CONFIG_FILE = 'config.json';

export function aidaHome() {
  // Keep state beside this checkout by default. The directory is gitignored,
  // so tokens and audit logs stay local without being scattered into the OS
  // profile. AIDA_HOME remains the explicit override for packaged/deployed
  // installations that need a different location.
  return process.env.AIDA_HOME || join(REPOSITORY_ROOT, '.aida');
}

/**
 * Where `config.json` lives — the repository root, not the state directory.
 *
 * It is a *project* file rather than runtime state. Provider keys are read from
 * the environment only and `GET /providers` is asserted never to return key
 * material, so nothing here is secret; it is meant to be read, diffed, reviewed
 * and committed. `.aida/` keeps what genuinely must not be committed — the
 * bearer token and the pinned pairing origins — and stays gitignored.
 */
export function configPath() {
  return process.env.AIDA_CONFIG || join(REPOSITORY_ROOT, CONFIG_FILE);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    if (err instanceof SyntaxError) {
      throw new Error(`${path} is not valid JSON: ${err.message}`);
    }
    throw err;
  }
}

/**
 * Validate the merged config. Fail at startup rather than at first use — a
 * bad shellMode should not surface as a surprise the first time a command runs.
 */
function validate(config) {
  const problems = [];

  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    problems.push(`port must be an integer 1-65535, got ${JSON.stringify(config.port)}`);
  }
  if (!SHELL_MODES.has(config.shellMode)) {
    problems.push(`shellMode must be one of ${[...SHELL_MODES].join(' | ')}, got ${JSON.stringify(config.shellMode)}`);
  }
  if (!SHELL_MODES.has(config.mcpShellMode)) {
    problems.push(`mcpShellMode must be one of ${[...SHELL_MODES].join(' | ')}, got ${JSON.stringify(config.mcpShellMode)}`);
  }
  if (!SHELL_MODES.has(config.hostedShellMode)) {
    problems.push(`hostedShellMode must be one of ${[...SHELL_MODES].join(' | ')}, got ${JSON.stringify(config.hostedShellMode)}`);
  }
  if (!SHELL_MODES.has(config.webShellMode)) {
    problems.push(`webShellMode must be one of ${[...SHELL_MODES].join(' | ')}, got ${JSON.stringify(config.webShellMode)}`);
  }
  if (!Array.isArray(config.allowlist)) {
    problems.push('allowlist must be an array');
  }
  // Loopback, or every interface — nothing in between. A single LAN address
  // would look narrower than 0.0.0.0 and is not: the remote guard is what
  // limits a network caller, and it applies the same whichever address let the
  // connection in.
  if (!LISTEN_HOSTS.has(config.host)) {
    problems.push(`host must be one of ${[...LISTEN_HOSTS].join(' | ')}, got ${JSON.stringify(config.host)} — see PLAN.md §6.1`);
  }
  if (typeof config.providers !== 'object' || config.providers === null) {
    problems.push('providers must be an object');
  }
  if (typeof config.skills !== 'object' || config.skills === null || Array.isArray(config.skills)) {
    problems.push('skills must be an object keyed by surface, e.g. { "chat": ["my-skill"] }');
  } else {
    for (const [surface, list] of Object.entries(config.skills)) {
      // `disabled` is a key beside the surfaces rather than one of them, but
      // it has the same shape, so the check is the same.
      if (!Array.isArray(list) || list.some((id) => typeof id !== 'string')) {
        problems.push(`skills.${surface} must be an array of skill ids`);
      }
    }
  }
  // The scheduler's limits (chat/scheduler.js). Optional, and each key on its
  // own: a typo here is refused at startup rather than read as "no limit".
  if (config.scheduler !== undefined) {
    if (typeof config.scheduler !== 'object' || config.scheduler === null || Array.isArray(config.scheduler)) {
      problems.push('scheduler must be an object, e.g. { "maxPerConversation": 20, "maxTasks": 200, "graceSeconds": 60 }');
    } else {
      for (const key of ['maxPerConversation', 'maxTasks', 'graceSeconds']) {
        const value = config.scheduler[key];
        if (value !== undefined && !(Number.isInteger(value) && value > 0)) {
          problems.push(`scheduler.${key} must be a whole number above 0, got ${JSON.stringify(value)}`);
        }
      }
    }
  }
  if (typeof config.flowKeepAwake !== 'boolean') {
    problems.push(`flowKeepAwake must be true or false, got ${JSON.stringify(config.flowKeepAwake)}`);
  }
  if (typeof config.flowResultAsFile !== 'boolean') {
    problems.push(`flowResultAsFile must be true or false, got ${JSON.stringify(config.flowResultAsFile)}`);
  }
  if (typeof config.visiblePowerShell !== 'boolean') {
    problems.push(`visiblePowerShell must be true or false, got ${JSON.stringify(config.visiblePowerShell)}`);
  }
  // Refused at startup rather than at the first command. An unknown value here
  // resolves to the platform default and would work — which is exactly why it
  // has to be rejected: a typo that behaves correctly is one nobody finds until
  // they wonder why the shell they pinned is not the one running.
  if (config.defaultShell !== null && !SHELL_IDS.includes(config.defaultShell)) {
    problems.push(`defaultShell must be null or one of ${SHELL_IDS.join(', ')}, got ${JSON.stringify(config.defaultShell)}`);
  }
  // Validated because it is a knob people reach for, and the failure is silent
  // and total: a string or a float reaches `setTimeout` as NaN, which fires on
  // the next tick — so every command would be killed the instant it started,
  // looking like a broken PowerShell rather than a mistyped config.
  if (!Number.isInteger(config.commandTimeoutMs) || config.commandTimeoutMs < 1_000) {
    problems.push(
      `commandTimeoutMs must be a whole number of milliseconds, at least 1000, got ${JSON.stringify(config.commandTimeoutMs)}`,
    );
  }
  if (typeof config.flowScriptDirectory !== 'string' || !config.flowScriptDirectory.trim()) {
    problems.push('flowScriptDirectory must be a non-empty path');
  }
  if (!Number.isInteger(config.flowResultMaxChars) || config.flowResultMaxChars < 500) {
    problems.push(
      `flowResultMaxChars must be a whole number of at least 500, got ${JSON.stringify(config.flowResultMaxChars)}`,
    );
  }

  if (problems.length) {
    throw new Error(`Invalid AIDA config:\n  - ${problems.join('\n  - ')}`);
  }
  return config;
}

/**
 * Write one site's browser back to `config.json`.
 *
 * Config is read at startup only, so a panel change that lived in memory alone
 * would quietly revert on the next restart — a setting that forgets is worse
 * than one that cannot be changed. The file is re-read rather than serialized
 * from the in-memory config, so unrelated keys and any hand-edits made since
 * startup survive.
 */
export function persistSiteInstance({ site, instance, configFile = configPath() }) {
  const current = readJson(configFile) ?? {};
  const relay = { ...(current.relay ?? {}) };
  const sites = { ...(relay.sites ?? {}) };
  sites[site] = { ...(sites[site] ?? {}), via: sites[site]?.via ?? 'extension', instance };
  relay.sites = sites;
  writeFileSync(configFile, `${JSON.stringify({ ...current, relay }, null, 2)}\n`, 'utf8');
  return sites[site];
}

/**
 * Write one provider's device back to `config.json`.
 *
 * Same reasoning as `persistSiteInstance`, and the same care: the file is
 * re-read rather than serialized from memory, so hand-edits and unrelated keys
 * survive. A machine where Vulkan keeps dying should not need the switch
 * flipped again after every restart.
 *
 * The zero-config path invents providers that are not in the file at all, so
 * this creates the entry when it is missing rather than dropping the setting.
 */
/**
 * Remember which model a hosted provider should use.
 *
 * Same shape as `persistProviderDevice` and for the same reason: a choice made
 * in the panel that does not survive a restart is a setting the user has to
 * make again every morning.
 */
export function persistProviderModel({ provider, model, catalog, configFile = configPath() }) {
  return persistProviderFields({ provider, fields: { model }, catalog, configFile });
}

/**
 * Write a shell mode back to `config.json`.
 *
 * `shellMode` and `hostedShellMode` are the two the Tools panel can set, and
 * they are top-level rather than per provider — a ceiling is a property of the
 * machine, not of one model. Same care as every other persister here: the file
 * is re-read rather than serialised from memory, so hand-edits survive.
 */
export function persistShellMode({ field, mode, configFile = configPath() }) {
  const current = readJson(configFile) ?? {};
  writeFileSync(configFile, `${JSON.stringify({ ...current, [field]: mode }, null, 2)}\n`, 'utf8');
  return mode;
}

/**
 * Write the debug ports `/electron/<port>` may reach (D503). Same care as the
 * others: the file is re-read, so hand-edits and unrelated keys survive.
 */
export function persistElectronPorts({ ports, configFile = configPath() }) {
  const current = readJson(configFile) ?? {};
  writeFileSync(configFile, `${JSON.stringify({ ...current, electronPorts: ports }, null, 2)}\n`, 'utf8');
  return ports;
}

/**
 * Write settings onto one provider's config entry, leaving the rest alone.
 *
 * Shared by the model, effort and thinking controls, because each of them is
 * the same operation: merge a field into one entry and keep every other entry
 * exactly as it was.
 */
export function persistProviderFields({ provider, fields, catalog, configFile = configPath() }) {
  const current = readJson(configFile) ?? {};
  const providers = { ...(current.providers ?? {}) };
  const existing = providers[provider] ?? { type: 'openai-compat', ...(catalog ? { catalog } : {}) };
  providers[provider] = { ...existing, ...fields };
  writeFileSync(configFile, `${JSON.stringify({ ...current, providers }, null, 2)}\n`, 'utf8');
  return providers[provider];
}

export function persistProviderDevice({ provider, device, catalog, configFile = configPath() }) {
  const current = readJson(configFile) ?? {};

  // Materialise the whole default set when the file has none.
  //
  // With no `providers` block, `loadConfig` invents one entry per catalogued
  // model. Writing a single entry here would end that — the block is no longer
  // empty, so the next start would offer *only* the model whose device was
  // changed. Measured: switching LFM to CPU made MiniCPM and Qwen disappear
  // from the picker. Persisting a preference must not delete two models.
  const existingProviders = current.providers ?? {};
  const providers = Object.keys(existingProviders).length > 0
    ? { ...existingProviders }
    : {
      ...Object.fromEntries(
        Object.keys(MODEL_CATALOG).map((id) => [id, { type: 'local', catalog: id }]),
      ),
      // The hosted presets are part of the invented set too, so leaving them
      // out here would delete them the first time someone switched a device —
      // the same deletion this whole branch exists to prevent.
      ...Object.fromEntries(
        Object.entries(API_CATALOG).map(([id, preset]) => [id, { type: preset.type, catalog: id }]),
      ),
    };

  const existing = providers[provider] ?? { type: 'local', ...(catalog ? { catalog } : {}) };
  providers[provider] = { ...existing, device };
  writeFileSync(configFile, `${JSON.stringify({ ...current, providers }, null, 2)}\n`, 'utf8');
  return providers[provider];
}

export function loadConfig({ home = aidaHome(), configFile = configPath() } = {}) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  /**
   * The store, locked to its owner — here because this is the one thing that
   * runs before anything reads or writes it.
   *
   * Every sensitive write below this passes `mode: 0o600` and every directory
   * `0o700`, and **NTFS ignores every one of them**: measured on a real
   * install, `.aida/token` and both subscription credential files sat at `644`,
   * readable by any account on the machine. One grant on the directory covers
   * the whole store through inheritance, and the children already there are
   * repaired in the same pass ([D191](../SUMMARIZE.md#d191)).
   *
   * Best effort by design — `restrictToOwner` logs and returns rather than
   * throwing. An agent that will not start because a permission could not be
   * tightened has turned a hardening step into an outage.
   */
  restrictToOwner(home);

  const fromFile = readJson(configFile) ?? {};

  // A config left behind in the state directory is no longer read. Say so
  // rather than falling back to it: two files that both look like the config
  // is a worse failure than one that is plainly ignored, and silently reverting
  // someone to defaults is worse than both.
  const legacy = join(home, CONFIG_FILE);
  if (legacy !== configFile && existsSync(legacy)) {
    console.warn(`[aida] ${legacy} is no longer read — move its contents to ${configFile}`);
  }
  const fromEnv = {};
  if (process.env.AIDA_PORT) fromEnv.port = Number.parseInt(process.env.AIDA_PORT, 10);
  if (process.env.AIDA_SHELL_MODE) fromEnv.shellMode = process.env.AIDA_SHELL_MODE;
  if (process.env.AIDA_DEFAULT_SHELL) fromEnv.defaultShell = process.env.AIDA_DEFAULT_SHELL;
  if (process.env.AIDA_VISIBLE_POWERSHELL) {
    fromEnv.visiblePowerShell = /^(1|true|yes)$/i.test(process.env.AIDA_VISIBLE_POWERSHELL);
  }
  if (process.env.AIDA_FLOW_SCRIPT_DIRECTORY) {
    fromEnv.flowScriptDirectory = process.env.AIDA_FLOW_SCRIPT_DIRECTORY;
  }
  if (process.env.AIDA_RELAY_ENABLED) {
    fromEnv.relay = {
      ...(fromFile.relay ?? {}),
      enabled: /^(1|true|yes)$/i.test(process.env.AIDA_RELAY_ENABLED),
    };
  }

  // The file this config came from, carried on the config itself.
  //
  // Every persister here defaults to `configPath()` — the repository's own
  // config.json — which is right in production and wrong everywhere else. A
  // route that persists without being told where would write the developer's
  // real config from a test: measured, and it set `shellMode` to `off` in a
  // working checkout. Routes pass `ctx.config.configFile`, so a test agent
  // built on a temp file writes to the temp file.
  const merged = { ...DEFAULTS, ...fromFile, ...fromEnv, home, configFile };
  if (typeof merged.flowScriptDirectory === 'string' && !isAbsolute(merged.flowScriptDirectory)) {
    merged.flowScriptDirectory = resolve(REPOSITORY_ROOT, merged.flowScriptDirectory);
  }
  const config = validate(merged);

  // Zero-config path: a key in the environment and no config file is the
  // common first run, and it should just work rather than require JSON.
  // Provider keys are only ever read from the environment — config.json stays
  // safe to read, diff, and paste into a bug report.
  if (Object.keys(config.providers).length === 0 && process.env.ANTHROPIC_API_KEY) {
    config.providers = { anthropic: { type: 'anthropic' } };
    config.defaultProvider ??= 'anthropic';
  }

  // The other zero-config path: no key anywhere. Offer the catalogued local
  // models rather than nothing, so Chat has something to be. All three cost
  // nothing until used — each loads lazily, only one is ever resident, and an
  // undownloaded one reports itself unusable, which is a state the Chat tab
  // knows how to fix. Listing them all is what makes the choice visible;
  // a single entry would hide two models behind a config edit.
  if (Object.keys(config.providers).length === 0) {
    config.providers = {
      ...Object.fromEntries(
        Object.keys(MODEL_CATALOG).map((id) => [id, { type: 'local', catalog: id }]),
      ),
      // Listed too, and each will report itself unusable until its key is in
      // the environment. That refusal is the point: an empty API tab says
      // "nothing is possible here", where a provider named beside the variable
      // it wants says exactly what to do next. Nothing is sent anywhere and no
      // key is stored by listing one.
      ...Object.fromEntries(
        Object.entries(API_CATALOG).map(([id, preset]) => [id, { type: preset.type, catalog: id }]),
      ),
    };
    config.defaultProvider ??= DEFAULT_MODEL_ID;
  }

  // A written `providers` block with no `defaultProvider` used to fall through
  // to "whichever the registry constructed first" — an order dependency, and
  // one that reported `undefined` to the panel. The fallback is the small
  // local model whenever it is configured: it costs nothing, needs no key, and
  // is the one choice that cannot fail for a reason outside this machine.
  if (!config.defaultProvider && config.providers[DEFAULT_MODEL_ID]) {
    config.defaultProvider = DEFAULT_MODEL_ID;
  }

  // Endpoints added from Models → API (D251). Last, so they are added *to* the
  // zero-config set rather than counting as a written `providers` block and
  // suppressing it, and read from `.aida/` because their URLs do not belong in
  // a file that is committed.
  mergeEndpoints(config.providers, home);

  return config;
}

export { DEFAULTS, SHELL_MODES, LISTEN_HOSTS };
