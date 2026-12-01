import { subLimits } from '../subs/store.js';
import { agyError, runAgy, saysSignedOut } from './cli.js';

/**
 * `agy`'s models, as `agy models` lists them (D512).
 *
 * One line a model, `<id>\t<label>`, after a "Fetching available models..."
 * line; measured on 1.5.21:
 *
 *   gemini-4-neon-high	Gemini 4 Neon (High)
 *   claude-opus-5-5-low	Claude Opus 5.5 (Low)
 *
 * The id carries the effort, as the Antigravity subscription's own ids do, so
 * each is a model of its own in the picker and nothing else names a rung.
 */

const MODEL_LINE = /^([a-z0-9][a-z0-9._-]{1,80})\t+(.+?)\s*$/i;

/** `[{ id, label }]` from `agy models`' output. */
export function parseModels(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = MODEL_LINE.exec(line);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ id: m[1], label: m[2] });
  }
  return out;
}

/**
 * Each model's window and output ceiling, from what AIDA already holds (Q3):
 * the `limits` the Antigravity subscriptions stored when they were signed in
 * (`contextTokens`, `maxOutputTokens`), which name every `agy` model. Read
 * from the files only — those subscriptions stay locked (D511), and nothing
 * is asked of Google. The IDE's record first, the CLI's where it lacks one; a
 * model neither names has no entry, and so no meter.
 */
export function storedLimits(ids, { home } = {}) {
  const opts = home ? { home } : {};
  const sources = [subLimits('antigravity', null, opts) ?? {}, subLimits('antigravity-cli', null, opts) ?? {}];
  const limits = {};
  for (const id of ids) {
    const hit = sources.map((s) => s[id]).find((e) => e && typeof e === 'object');
    if (!hit) continue;
    const entry = {};
    if (Number.isFinite(hit.contextTokens)) entry.contextTokens = hit.contextTokens;
    if (Number.isFinite(hit.maxOutputTokens)) entry.maxOutputTokens = hit.maxOutputTokens;
    limits[id] = entry;
  }
  return limits;
}

/**
 * Ask `agy` for its models. Answers `{ models: [ids], labels, limits }`;
 * throws `not_connected` when `agy` says nobody is signed in, and
 * `agy_failed` on any other refusal, with its words.
 */
export async function fetchAgyModels({ config = {}, home, run = runAgy } = {}) {
  const res = await run(['models'], { config, timeoutMs: 60_000 });
  const said = `${res.stdout}\n${res.stderr}`;
  if (saysSignedOut(said)) throw agyError('not_connected', 'agy is not signed in.');
  const listed = parseModels(res.stdout);
  if (res.code !== 0 || !listed.length) {
    const why = res.stderr.trim().split(/\r?\n/).pop() || `exit ${res.code}`;
    throw agyError('agy_failed', `agy models failed: ${why}`);
  }
  const models = listed.map((m) => m.id);
  return {
    models,
    labels: Object.fromEntries(listed.map((m) => [m.id, m.label])),
    limits: storedLimits(models, { home }),
  };
}
