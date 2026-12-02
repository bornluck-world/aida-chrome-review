import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

/**
 * AIDA's tools, for one `agy` turn (D515).
 *
 * `agy` calls MCP tools; AIDA's tools run in the chat turn, through its
 * `executeTool` — the approval card, the shell's mode and ceiling, the
 * scribe, a steer riding on the result (D478), exactly as for any model. So
 * each `agy` turn gets a small server of its own on 127.0.0.1, which knows
 * that turn's tools and nothing else, answers only with that turn's token,
 * and is closed when the turn ends. The relay `agy` starts
 * (`mcp/agy-stdio.js`) reads the address and token from its environment,
 * which `agy` hands down from the run (measured, 2026-12-02): neither is in
 * any file.
 *
 *   POST /tools   → { tools: [{ name, description, inputSchema }] }
 *   POST /call    { name, arguments } → { content: [MCP blocks], isError }
 *
 * **Slow tools.** `agy` gives up on one MCP call after 3 minutes (measured:
 * "timed out after 3m0s"), and an AIDA tool can take longer — an approval
 * card nobody has answered, an `ask_agent` running a whole turn elsewhere, a
 * picture being drawn. So a call still running after `waitMs` (2.5 minutes)
 * answers "still running" with an id, and `check_tool`, listed beside the
 * turn's tools, waits for it again, as long again. The tool keeps running
 * in AIDA the whole time; only the answer is fetched in parts.
 */

const MAX_BODY = 8 * 1024 * 1024;
export const WAIT_MS = 150_000;
export const CHECK_TOOL = 'check_tool';

/** The tool that fetches a slow call's answer. */
export const checkTool = {
  name: CHECK_TOOL,
  description: 'Get the result of an AIDA tool call that answered "still running", by its id. '
    + 'It waits for the call to finish, up to about 2.5 minutes; call it again if it is still running.',
  inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The id the still-running answer gave.' } }, required: ['id'] },
};

const stillRunning = (id, name) => ({
  content: [{ type: 'text', text: `${name} is still running in AIDA (id ${id}). Call ${CHECK_TOOL} with this id to get its result.` }],
  isError: false,
});

/**
 * Its arguments in words, at the end of its description (D518): `agy`'s model
 * reaches MCP tools through one `call_mcp_tool` and, measured, guessed
 * `content` for `add_memory`'s `text` on its first call, was refused, and
 * called again. Named in the description, the first call is right.
 */
export function argumentsLine(schema) {
  const props = schema && typeof schema.properties === 'object' ? schema.properties : {};
  const names = Object.keys(props);
  if (!names.length) return 'Arguments: none.';
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const one = (name) => {
    const p = props[name] ?? {};
    const type = Array.isArray(p.enum) ? p.enum.map((v) => JSON.stringify(v)).join(' | ') : (p.type ?? 'any');
    return `${name} (${type}${required.has(name) ? ', required' : ''})`;
  };
  return `Arguments, by these exact names: ${names.map(one).join('; ')}.`;
}

/**
 * The turn's tools as the `aida` agent's prompt names them (D518): one line
 * each, its arguments by name. `agy`'s model sees MCP tools only through
 * `call_mcp_tool`; measured, a tool's own description did not stop it
 * guessing an argument name on the first call, and the prompt is what it
 * reads. Empty with no tools.
 */
export function toolsGuide(tools = []) {
  const listed = tools.filter((t) => t && typeof t.name === 'string');
  if (!listed.length) return '';
  const lines = listed.map((t) => `- ${t.name}: ${argumentsLine(t.input_schema ?? t.parameters ?? t.inputSchema ?? {})}`);
  // Measured live (D525): without this, `agy`'s model called ask_agent first,
  // was refused for want of a handover, and then wrote one.
  const handover = listed.some((t) => t.name === 'write_handover') && listed.some((t) => t.name === 'ask_agent')
    ? ['Before every ask_agent call, call write_handover for that agent first, and pass the id it returns as ask_agent\'s handover.']
    : [];
  return [
    "# AIDA's tools",
    'Call these through call_mcp_tool with ServerName "aida", the ToolName below, and Arguments named exactly as listed:',
    ...lines,
    `- ${CHECK_TOOL}: Arguments, by these exact names: id (string, required).`,
    ...handover,
  ].join('\n');
}

/** An AIDA tool as MCP lists it. */
export function mcpTool(tool) {
  const inputSchema = tool.input_schema ?? tool.parameters ?? tool.inputSchema ?? { type: 'object', properties: {} };
  return {
    name: tool.name,
    description: `${tool.description ?? ''}\n\n${argumentsLine(inputSchema)}`.trim(),
    inputSchema,
  };
}

/** What `executeTool` answered, as MCP content: its words, then any pictures it carries. */
export function mcpResult(result) {
  const content = [];
  const words = result?.content;
  if (typeof words === 'string') {
    content.push({ type: 'text', text: words });
  } else if (Array.isArray(words)) {
    for (const part of words) {
      if (typeof part === 'string') content.push({ type: 'text', text: part });
      else if (part?.type === 'text' && typeof part.text === 'string') content.push({ type: 'text', text: part.text });
      else if (part?.type === 'image' && typeof part.data === 'string') content.push({ type: 'image', data: part.data, mimeType: part.mediaType ?? part.mimeType ?? 'image/png' });
    }
  } else if (words != null) {
    content.push({ type: 'text', text: JSON.stringify(words) });
  }
  for (const picture of Array.isArray(result?.images) ? result.images : []) {
    if (typeof picture?.data === 'string') content.push({ type: 'image', data: picture.data, mimeType: picture.mediaType ?? 'image/png' });
  }
  if (!content.length) content.push({ type: 'text', text: '' });
  return { content, isError: Boolean(result?.isError) };
}

const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
};

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

/**
 * Serve `tools` for one turn, calls going to `executeTool`. Answers
 * `{ url, token, names, close }` once listening.
 */
export async function serveTurnTools({ tools = [], executeTool, waitMs = WAIT_MS }) {
  const own = tools.filter((t) => t && typeof t.name === 'string' && t.name !== CHECK_TOOL).map(mcpTool);
  const listed = own.length ? [...own, checkTool] : [];
  const names = new Set(own.map((t) => t.name));
  const token = randomBytes(24).toString('base64url');
  // Calls past `waitMs`, by id, until their answer is fetched.
  const pending = new Map();
  let next = 0;
  const settle = (promise) => promise.then(mcpResult, (err) => ({ content: [{ type: 'text', text: `The tool failed: ${err?.message ?? err}` }], isError: true }));
  const within = (entry) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), waitMs);
    entry.answer.then((a) => { clearTimeout(timer); resolve(a); });
  });
  const server = createServer(async (req, res) => {
    const answer = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || !same(req.headers['x-aida-agy-turn'], token)) return answer(403, { error: 'forbidden' });
    let body;
    try { body = await readJson(req); } catch { return answer(400, { error: 'bad_request' }); }
    if (req.url === '/tools') return answer(200, { tools: listed });
    if (req.url !== '/call') return answer(404, { error: 'not_found' });
    const name = body?.name;
    const input = body?.arguments && typeof body.arguments === 'object' ? body.arguments : {};
    if (name === CHECK_TOOL && listed.length) {
      const entry = pending.get(String(input.id ?? ''));
      if (!entry) return answer(200, { content: [{ type: 'text', text: `No running call with id ${input.id}: its result was already given, or the id is wrong.` }], isError: true });
      const done = await within(entry);
      if (!done) return answer(200, stillRunning(input.id, entry.name));
      pending.delete(String(input.id));
      return answer(200, done);
    }
    if (!names.has(name)) return answer(200, { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true });
    const entry = { name, answer: settle(Promise.resolve().then(() => executeTool({ name, input }))) };
    const done = await within(entry);
    if (done) return answer(200, done);
    next += 1;
    const id = `t${next}`;
    pending.set(id, entry);
    return answer(200, stillRunning(id, name));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    names: listed.map((t) => t.name),
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
