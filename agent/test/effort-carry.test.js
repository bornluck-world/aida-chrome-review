import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Changing the model keeps the effort on show when the new model offers it
 * (D369), lifted out of panel.js (D139): `shownEffort` and `renderChatEffort`
 * with `effortOptionsFor`, run against a small stand-in for the two selects.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};

/** A `<select>`: its value is the selected option's, as the browser has it. */
function select(value = '') {
  const s = {
    options: [], disabled: false, title: '', fixed: value,
    set innerHTML(_) { s.options = []; },
    append(...opts) { s.options.push(...opts); },
    get value() { return s.fixed ?? (s.options.find((o) => o.selected) ?? s.options[0])?.value ?? ''; },
  };
  return s;
}

const providers = [
  { name: 'codex', type: 'codex', options: { efforts: ['none', 'low', 'medium', 'high', 'max'], effort: 'max' } },
  { name: 'claude', type: 'claude', options: { efforts: ['low', 'medium', 'high'], effort: 'high' } },
  { name: 'antigravity', type: 'antigravity', options: { efforts: ['none'], effort: 'none' } },
];

function picker({ choice, session }) {
  const model = select(choice);
  const effort = select();
  effort.fixed = null;
  const scope = {
    el: (id) => ({ chatModel: model, chatModelEffort: effort }[id] ?? null),
    Option: function Option(text, value) { return { text, value, selected: false }; },
    SUB_TYPES: new Set(['codex', 'claude', 'antigravity']),
    renderChatFast: () => {},
    renderChatCache: () => {},
    session,
  };
  const api = new Function(...Object.keys(scope), `
    let appliedEffort = null;
    // The run the preview last said (D469): none here, so the session's own.
    let previewRun = { id: null, run: null };
    ${source('heldRun')}
    ${source('effortOptionsFor')}
    ${source('shownEffort')}
    ${source('renderChatEffort')}
    return { renderChatEffort, shownEffort, get applied() { return appliedEffort; } };
  `)(...Object.values(scope));
  return { model, effort, api };
}

test('switching model keeps the rung on show when the new model offers it', () => {
  const session = { provider: 'codex', model: 'gpt-x', effort: 'low' };
  const p = picker({ choice: 'codex::gpt-x', session });
  p.api.renderChatEffort(providers);
  assert.equal(p.effort.value, 'low', 'the conversation\'s own rung');
  assert.equal(p.api.applied, 'low');

  // Picked medium, not yet applied, then another model.
  for (const o of p.effort.options) o.selected = o.value === 'medium';
  p.model.fixed = 'claude::opus';
  p.api.renderChatEffort(providers, { carry: p.api.shownEffort() });
  assert.equal(p.effort.value, 'medium', 'not reset to Claude\'s default, high');
  assert.equal(p.api.applied, 'low', 'what is in force is untouched until Apply');
});

test('a rung the new model lacks falls back to its default; a greyed-out one is not carried', () => {
  const session = { provider: 'codex', model: 'gpt-x', effort: 'max' };
  const p = picker({ choice: 'codex::gpt-x', session });
  p.api.renderChatEffort(providers);
  p.model.fixed = 'claude::opus';
  p.api.renderChatEffort(providers, { carry: p.api.shownEffort() });
  assert.equal(p.effort.value, 'high', 'Claude has no max: its default');

  // Antigravity has no rung: its control is greyed, and "none" is no choice.
  const q = picker({ choice: 'antigravity::gemini', session: { provider: 'antigravity', model: 'gemini', effort: null } });
  q.api.renderChatEffort(providers);
  assert.equal(q.effort.disabled, true);
  assert.equal(q.api.shownEffort(), null);
  q.model.fixed = 'codex::gpt-x';
  q.api.renderChatEffort(providers, { carry: q.api.shownEffort() });
  assert.equal(q.effort.value, 'max', 'Codex\'s default, not a carried "none"');
});

test('Cancel draws the rung in force again', () => {
  const session = { provider: 'codex', model: 'gpt-x', effort: 'medium' };
  const p = picker({ choice: 'claude::opus', session });
  p.api.renderChatEffort(providers, { carry: 'low' });
  p.model.fixed = 'codex::gpt-x';
  p.api.renderChatEffort(providers);
  assert.equal(p.effort.value, 'medium');
  assert.equal(p.api.applied, 'medium');
});

test('a subscription model with a rung of its own takes it over the one carried, and shows it when none was chosen (D533)', () => {
  const own = [
    { name: 'codex', type: 'codex', options: { efforts: ['none', 'low', 'medium', 'high', 'max'], effort: 'max', byModel: { 'gpt-6.1-sol': { efforts: ['none', 'low', 'medium', 'high', 'max'], effort: 'high' } } } },
  ];
  const session = { provider: 'codex', model: 'gpt-x', effort: 'low' };
  const p = picker({ choice: 'codex::gpt-x', session });
  p.api.renderChatEffort(own);
  assert.equal(p.effort.value, 'low');
  p.model.fixed = 'codex::gpt-6.1-sol';
  p.api.renderChatEffort(own, { carry: p.api.shownEffort() });
  assert.equal(p.effort.value, 'high', 'the model\'s own, not the low carried');
  p.model.fixed = 'codex::gpt-y';
  p.api.renderChatEffort(own, { carry: p.api.shownEffort() });
  assert.equal(p.effort.value, 'high', 'a model without one keeps the carry, as D369');

  // A conversation that chose none on it is shown the model's own; one that chose is shown its own.
  const fresh = picker({ choice: 'codex::gpt-6.1-sol', session: { provider: 'codex', model: 'gpt-6.1-sol', effort: null } });
  fresh.api.renderChatEffort(own);
  assert.equal(fresh.effort.value, 'high');
  const chose = picker({ choice: 'codex::gpt-6.1-sol', session: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'medium' } });
  chose.api.renderChatEffort(own);
  assert.equal(chose.effort.value, 'medium');
});
