import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { SEE_MAX, SHOW_TOOL, canSee, showFiles, showTool } from '../src/chat/show.js';
import { pictureLimits } from '../src/chat/picture-limits.js';
import { createHouseCalls, houseTools } from '../src/chat/house-tools.js';
import { anthropicToolResult, seenPicturesText } from '../src/providers/content.js';
import { toContents } from '../src/providers/antigravity.js';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { encodePng } from '../src/chat/cutout.js';
import { saveSub } from '../src/subs/store.js';

/**
 * The model looks at a picture when it decides to (D418): `show_files` with
 * `see: true` shows the pictures and sends them to the model with the result,
 * so it sees them in the same turn. Each provider takes them its own way.
 */

const png = (w, h, fill = 200) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, fill) });

function pictures(t, count = 1) {
  const root = mkdtempSync(join(tmpdir(), 'aida-see-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const dir = join(root, 'work');
  mkdirSync(home, { recursive: true });
  mkdirSync(dir, { recursive: true });
  const paths = Array.from({ length: count }, (_, i) => {
    const p = join(dir, `p${i + 1}.png`);
    writeFileSync(p, png(4 + i, 3));
    return p;
  });
  writeFileSync(join(dir, 'notes.md'), 'SECRET-CONTENT');
  return { home, dir, paths };
}

const IMAGE = { path: '/w/p1.png', mediaType: 'image/png', data: 'AAAA' };

/* ---------- who may see, and the tool ---------- */

test('see is offered where the chat\'s model reads pictures: the hosted vendors, or a model that says so (D418)', () => {
  for (const type of ['claude', 'anthropic', 'codex', 'codex-key', 'antigravity', 'antigravity-cli', 'gemini-key']) {
    assert.equal(canSee({ type }), true, type);
  }
  assert.equal(canSee({ type: 'local' }), false);
  assert.equal(canSee({ type: 'openai-compat', takesImages: false }), false);
  assert.equal(canSee({ type: 'openrouter-key', takesImages: true }), true);
  assert.equal(canSee(null), false);
  const shown = createOpenAICompatProvider({ name: 'e', config: { baseUrl: 'http://x', models: [{ id: 'v', images: true }, { id: 't' }], model: 'v' } });
  assert.equal(shown.takesImages, true);
  shown.setModel('t');
  assert.equal(shown.takesImages, false, 'per model');
});

test('the tool offers `see` and lists the chat\'s pictures only where the model can see; else it says it cannot (D418)', () => {
  const seeing = showTool({ see: true, pictures: [{ path: '/d/a.png', name: 'a.png', from: 'made' }] });
  assert.equal(seeing.input_schema.properties.see.type, 'boolean');
  assert.match(seeing.description, /Set `see` to true to look at the pictures yourself, in this turn: up to 4, 3\.75 MB each/, 'the strictest, with no model said');
  assert.match(showTool({ see: true, limits: pictureLimits({ type: 'codex' }) }).description, /up to 4, 20 MB each/, 'the chat\'s model\'s own (D429)');
  assert.match(seeing.description, /Decide from what the user asks/);
  assert.match(seeing.description, /\n- \/d\/a\.png \(a\.png\) — made by generate_image/);
  const blind = showTool();
  assert.equal('see' in blind.input_schema.properties, false);
  assert.match(blind.description, /never its contents/);

  const on = { home: '/h', shellMode: 'auto', hostedShellMode: 'auto' };
  const offered = (provider) => houseTools({ config: on }, { id: 's1' }, { provider }).find((x) => x.name === SHOW_TOOL);
  assert.ok('see' in offered({ name: 'c', type: 'claude', supportsTools: true }).input_schema.properties);
  assert.ok(!('see' in offered({ name: 'l', type: 'local', supportsTools: true }).input_schema.properties));
});

/* ---------- the call ---------- */

test('with see, the pictures among the files are read whole and returned for the model; other files never (D418)', async (t) => {
  const { home, dir, paths } = pictures(t, 2);
  const r = await showFiles({ input: { paths: [...paths, join(dir, 'notes.md')], see: true }, home, canSee: true });
  assert.deepEqual(r.images.map((i) => [i.path, i.mediaType]), [[paths[0], 'image/png'], [paths[1], 'image/png']]);
  assert.equal(Buffer.from(r.images[0].data, 'base64').equals(png(4, 3)), true);
  assert.deepEqual(r.payload.seen, paths);
  assert.match(r.payload.detail, /You can see the pictures in `seen`: they come with this result, for this turn only/);
  assert.deepEqual(r.shown.files.map((f) => f.seen ?? false), [true, true, false]);
  assert.ok(!JSON.stringify(r.payload).includes('SECRET-CONTENT'));
  assert.ok(!JSON.stringify(r.payload).includes(r.images[0].data), 'the bytes are not in the text');
  assert.equal(r.note, 'Showed 3 files · saw 2');
});

test('see is said when it cannot be done: the model cannot read pictures, past four, or past its model\'s size (D418, D429)', async (t) => {
  const { home, dir, paths } = pictures(t, SEE_MAX + 1);
  const many = await showFiles({ input: { paths, see: true }, home, canSee: true });
  assert.equal(many.images.length, SEE_MAX);
  assert.deepEqual(many.payload.notSeen, [{ path: paths[SEE_MAX], reason: 'at most 4 pictures are sent at once' }]);

  // 4 MB of file: past Claude's 5 MB once encoded, which D418's 5 MB of file let through.
  const big = join(dir, 'big.png');
  writeFileSync(big, Buffer.concat([png(2, 2), Buffer.alloc(4 * 1024 * 1024)]));
  const claude = pictureLimits({ type: 'claude' });
  const large = await showFiles({ input: { paths: [big], see: true }, home, canSee: true, limits: claude });
  assert.equal(large.images, undefined);
  assert.equal(large.payload.notSeen.length, 1);
  assert.match(large.payload.notSeen[0].reason, /^4 MB, over the 3\.75 MB a picture may be for this chat's model; it is sent as it is, never made smaller$/);
  const codex = await showFiles({ input: { paths: [big], see: true }, home, canSee: true, limits: pictureLimits({ type: 'codex' }) });
  assert.equal(codex.images.length, 1, 'within what OpenAI takes');
  assert.match(large.payload.detail, /You have not seen their contents/);

  const blind = await showFiles({ input: { paths: [paths[0]], see: true }, home, canSee: false });
  assert.equal(blind.images, undefined);
  assert.equal(blind.payload.notSeen[0].reason, 'this chat\'s model does not read pictures');

  const asked = await showFiles({ input: { paths: [paths[0]] }, home, canSee: true });
  assert.equal(asked.images, undefined, 'only when asked');
  assert.equal(asked.payload.seen, undefined);
});

test('a house call returns the pictures on its result, never on an event (D418)', async (t) => {
  const { home, paths } = pictures(t, 1);
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const ctx = { config: { home, shellMode: 'auto', hostedShellMode: 'auto' }, sessions: { get: () => ({ id: 's-1', messages: [] }) } };
  const house = createHouseCalls(ctx, { turn, sessionId: 's-1', provider: { name: 'c', type: 'claude', supportsTools: true } });
  const result = await house.run(SHOW_TOOL, { paths, see: true });
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].path, paths[0]);
  assert.equal(JSON.parse(result.content).seen[0], paths[0]);
  assert.ok(!JSON.stringify(events).includes(result.images[0].data), 'no bytes on any event');
  assert.equal(events.find((e) => e.type === 'tool_finished').shown.files[0].seen, true);
  const local = createHouseCalls(ctx, { turn, sessionId: 's-1', provider: { name: 'l', type: 'local', supportsTools: true } });
  assert.equal((await local.run(SHOW_TOOL, { paths, see: true })).images, undefined, 'a local model is not sent pictures');
});

test('a house call holds see to the chat\'s own model\'s limits, and its tool says them (D429)', async (t) => {
  const { home, dir } = pictures(t, 1);
  const big = join(dir, 'big.png');
  writeFileSync(big, Buffer.concat([png(2, 2), Buffer.alloc(4 * 1024 * 1024)]));
  const turn = { id: 'n-1', emit: () => {}, signal: new AbortController().signal };
  const ctx = { config: { home, shellMode: 'auto', hostedShellMode: 'auto' }, sessions: { get: () => ({ id: 's-1', messages: [] }) } };
  const run = (type) => createHouseCalls(ctx, { turn, sessionId: 's-1', provider: { name: type, type, supportsTools: true } }).run(SHOW_TOOL, { paths: [big], see: true });
  assert.equal((await run('codex')).images.length, 1, 'OpenAI takes 4 MB');
  assert.equal((await run('claude')).images, undefined, 'Claude does not, once encoded');
  const described = (type) => houseTools({ config: ctx.config }, { id: 's1' }, { provider: { name: type, type, supportsTools: true } }).find((x) => x.name === SHOW_TOOL).description;
  assert.match(described('codex'), /up to 4, 20 MB each/);
  assert.match(described('claude'), /up to 4, 3\.75 MB each/);
});

/* ---------- each provider ---------- */

test('Anthropic\'s shape: the text, then each picture, inside the tool_result (D418)', () => {
  assert.deepEqual(anthropicToolResult({ type: 'tool_result', tool_use_id: 't1', content: '{"status":"shown"}', images: [IMAGE] }), {
    type: 'tool_result',
    tool_use_id: 't1',
    content: [
      { type: 'text', text: '{"status":"shown"}' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ],
  });
  assert.deepEqual(anthropicToolResult({ type: 'tool_result', tool_use_id: 't1', content: 'x', images: [] }), { type: 'tool_result', tool_use_id: 't1', content: 'x' });
  assert.equal(seenPicturesText([IMAGE, { ...IMAGE, path: '/w/p2.png' }]), 'The pictures your tool call sent you to look at, in order: /w/p1.png, /w/p2.png');
});

test('Claude: a seen picture goes inside its tool_result on the wire (D418)', async (t) => {
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-see-claude-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  saveSub('claude', { refreshToken: 'r', accessToken: 'a', expiresAt: Date.now() + 3_600_000, models: ['claude-opus-5'] }, { home });
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const bodies = [];
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/v1/messages')) bodies.push(JSON.parse(opts.body));
    return new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const claude = createClaudeSubProvider({ config: { home } });
  for await (const e of claude.stream({
    messages: [
      { role: 'user', content: 'look at it' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'show_files', input: { paths: ['/w/p1.png'], see: true } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"status":"shown"}', images: [IMAGE] }] },
    ],
  })) { void e; }
  const sent = bodies.at(-1).messages[2].content[0];
  assert.equal(sent.type, 'tool_result');
  assert.equal('images' in sent, false);
  assert.deepEqual(sent.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
});

test('Gemini: the function responses first, then the pictures as parts of the same turn (D418)', () => {
  const contents = toContents([
    { role: 'user', content: 'look' },
    { role: 'assistant', content: [{ functionCall: { id: 'f1', name: 'show_files', args: {} } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'f1', content: '{"status":"shown"}', images: [IMAGE] }] },
  ]);
  const parts = contents.at(-1).parts;
  assert.equal(parts[0].functionResponse.name, 'show_files');
  assert.deepEqual(parts.slice(1), [{ text: seenPicturesText([IMAGE]) }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }]);
  const plain = toContents([
    { role: 'assistant', content: [{ functionCall: { id: 'f1', name: 'show_files', args: {} } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'f1', content: 'x' }] },
  ]);
  assert.equal(plain.at(-1).parts.length, 1, 'nothing added without pictures');
});

test('Codex: a message of pictures after the round\'s outputs, as its own client sends one (D418)', async (t) => {
  const { createCodexProvider } = await import('../src/providers/codex.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-see-codex-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  saveSub('codex', { refreshToken: 'r', accessToken: 'a', accountId: 'acct' }, { home });
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const bodies = [];
  globalThis.fetch = async (url, opts) => {
    bodies.push(JSON.parse(opts.body));
    const first = bodies.length === 1;
    const lines = first
      ? ['added', 'done'].map((kind) => `data: {"type":"response.output_item.${kind}","output_item":{"type":"function_call","call_id":"c1","name":"show_files","arguments":"{}"}}`)
      : ['data: {"type":"response.output_text.delta","delta":"It is a box."}'];
    return new Response(`${[...lines, 'data: [DONE]', ''].join('\n\n')}`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const codex = createCodexProvider({ config: { home } });
  for await (const e of codex.stream({
    messages: [{ role: 'user', content: 'what is in p1.png?' }],
    tools: [{ name: 'show_files', description: 'show', input_schema: {} }],
    executeTool: async () => ({ content: '{"status":"shown"}', images: [IMAGE] }),
  })) { void e; }
  const input = bodies[1].input;
  const output = input.findIndex((i) => i.type === 'function_call_output');
  assert.ok(output >= 0);
  assert.deepEqual(input[output + 1], {
    role: 'user',
    content: [
      { type: 'input_text', text: seenPicturesText([IMAGE]) },
      { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
    ],
  });
});

test('an OpenAI-compatible model that reads pictures gets them as a message after the tool messages; one that does not, none (D418)', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  for (const images of [true, false]) {
    const bodies = [];
    globalThis.fetch = async (url, opts) => {
      bodies.push(JSON.parse(opts.body));
      const chunks = bodies.length === 1
        ? [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'show_files', arguments: '{"paths":["/w/p1.png"],"see":true}' } }] }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]
        : [{ choices: [{ delta: { content: 'A box.' }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
      return new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const provider = createOpenAICompatProvider({ name: 'e', config: { baseUrl: 'http://x', models: [{ id: 'm', images }], model: 'm' } });
    for await (const e of provider.stream({
      messages: [{ role: 'user', content: 'look' }],
      tools: [{ name: 'show_files', description: 'show', input_schema: {} }],
      executeTool: async () => ({ content: '{"status":"shown"}', images: [IMAGE] }),
    })) { void e; }
    const second = bodies[1].messages;
    const tool = second.findIndex((m) => m.role === 'tool');
    if (images) {
      assert.deepEqual(second[tool + 1], {
        role: 'user',
        content: [{ type: 'text', text: seenPicturesText([IMAGE]) }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }],
      });
    } else {
      assert.equal(second.length, tool + 1, 'nothing after the tool message');
    }
  }
});

test('in a turn, the route puts the pictures on the tool_result the model reads next (D418)', async (t) => {
  const { paths } = pictures(t, 1);
  const agent = await startTestAgent({ shellMode: 'auto', hostedShellMode: 'auto' });
  t.after(() => agent.close());
  const rounds = [];
  const provider = {
    name: 'seer', type: 'stub', model: 'v-1', supportsTools: true, takesImages: true,
    async *stream({ messages }) {
      rounds.push(messages);
      if (rounds.length === 1) {
        yield { type: 'tool_use', id: 't1', name: SHOW_TOOL, input: { paths, see: true } };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      yield { type: 'text', text: 'A grey box.' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: provider,
    resolve: (name) => { if (!name || name === 'seer') return provider; throw new ProviderError('unknown_provider', name); },
    list: () => [{ name: 'seer', type: 'stub', model: 'v-1', ok: true, isDefault: true }],
  };
  const chat = agent.ctx.sessions.create({ title: 'Look' });
  agent.ctx.sessions.update(chat.id, { provider: 'seer', model: 'v-1' });
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: chat.id, messageId: 'm-1', question: { id: 'q-1', content: 'what is p1?' }, messages: [{ role: 'user', content: 'what is p1?' }] }),
  });
  assert.equal(res.status, 200);
  await res.text();
  assert.equal(rounds.length, 2);
  const result = rounds[1].at(-1).content.find((b) => b.type === 'tool_result');
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].path, paths[0]);
  assert.equal(JSON.parse(result.content).seen[0], paths[0]);
});
