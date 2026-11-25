/**
 * A turn's tool rounds on the OpenAI dialects (D477), both ways.
 *
 * Codex and the OpenAI-compatible adapter run their own tool loops, so the
 * route never saw their rounds and kept none (D463 kept Claude's and
 * Antigravity's): the next turn sent such a reply as its words and a record
 * of its runs, which matched nothing that had been sent, and the cache was
 * written again from there on every turn that ran a command.
 *
 * Now each hands its rounds back on `done`, in the house blocks a reply's
 * kept rounds are stored as — `tool_use` and `tool_result` — with what the
 * dialect needs to send them again exactly: the model's own `arguments`
 * string (not `input` stringified again, whose spacing would differ) and, for
 * Responses, the call's item id. On the next turn, to the same model only,
 * they go back as the messages or items they were sent as.
 */

const isRoundBlock = (b) => b?.type === 'tool_use' || b?.type === 'tool_result';

/** A kept line that holds a call or a result, which the dialect sends its own way. */
export function isRoundLine(m) {
  return Array.isArray(m?.content) && m.content.some(isRoundBlock);
}

function parsed(args) {
  try {
    const value = args ? JSON.parse(args) : {};
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

const argumentsOf = (b) => (typeof b.arguments === 'string' ? b.arguments : JSON.stringify(b.input ?? {}));
const textOf = (blocks) => blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
/** A result as the text it was sent as; one the picture note was added to (D463) included. */
function resultText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? textOf(content) : String(content ?? '');
}

/** A result line, joined onto the user line before it when that one holds results too. */
function addResult(out, block) {
  const last = out[out.length - 1];
  if (last?.role === 'user' && Array.isArray(last.content) && last.content.length && last.content.every((b) => b?.type === 'tool_result')) {
    last.content.push(block);
  } else {
    out.push({ role: 'user', content: [block] });
  }
}

function resultBlock(id, content, pictures) {
  const images = pictures?.get(id);
  return { type: 'tool_result', tool_use_id: id, content, ...(Array.isArray(images) && images.length ? { images } : {}) };
}

/* ---------- Chat Completions ---------- */

/**
 * The messages a turn added on Chat Completions, as kept rounds: an assistant
 * message with `tool_calls` and the `tool` messages answering it; a reply cut
 * at the output cap and the ask to carry on (strings, as they were sent).
 * `pictures` maps a call's id to the pictures its result showed, and `skip`
 * holds the messages that carried them, which the kept result says instead.
 */
export function roundsFromChat(added, { pictures = new Map(), skip = new Set() } = {}) {
  const out = [];
  for (const m of added ?? []) {
    if (!m || skip.has(m)) continue;
    if (m.role === 'tool') {
      addResult(out, resultBlock(m.tool_call_id, resultText(m.content), pictures));
      continue;
    }
    const calls = m.role === 'assistant' && Array.isArray(m.tool_calls) ? m.tool_calls : [];
    if (calls.length) {
      out.push({
        role: 'assistant',
        content: [
          ...(typeof m.content === 'string' && m.content ? [{ type: 'text', text: m.content }] : []),
          ...calls.map((c) => ({
            type: 'tool_use',
            id: c.id,
            name: c.function?.name ?? '',
            input: parsed(c.function?.arguments),
            arguments: c.function?.arguments ?? '',
          })),
        ],
      });
      continue;
    }
    if ((m.role === 'assistant' || m.role === 'user') && (typeof m.content === 'string' ? m.content : m.content?.length)) {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

/** One kept line with calls or results, as the Chat Completions messages it was sent as. */
export function chatMessagesOf(line) {
  const blocks = line.content;
  if (line.role === 'assistant') {
    const calls = blocks.filter((b) => b?.type === 'tool_use').map((b) => ({
      id: b.id,
      type: 'function',
      function: { name: b.name, arguments: argumentsOf(b) },
    }));
    return [{ role: 'assistant', content: textOf(blocks) || null, ...(calls.length ? { tool_calls: calls } : {}) }];
  }
  return blocks.filter((b) => b?.type === 'tool_result').map((b) => ({
    role: 'tool',
    tool_call_id: b.tool_use_id,
    content: resultText(b.content),
  }));
}

/* ---------- Responses ---------- */

/**
 * The items a turn added on Responses, as kept rounds: each `function_call`
 * an assistant line, each `function_call_output` a user line, in the order
 * they went. `pictures` and `skip` as for Chat Completions.
 */
export function roundsFromResponses(added, { pictures = new Map(), skip = new Set() } = {}) {
  const out = [];
  for (const item of added ?? []) {
    if (!item || skip.has(item)) continue;
    if (item.type === 'function_call') {
      const block = {
        type: 'tool_use',
        id: item.call_id,
        name: item.name ?? '',
        input: parsed(item.arguments),
        arguments: item.arguments ?? '',
        ...(item.id ? { itemId: item.id } : {}),
      };
      // Each call is followed by its output, so each is a line of its own.
      out.push({ role: 'assistant', content: [block] });
      continue;
    }
    if (item.type === 'function_call_output') {
      addResult(out, resultBlock(item.call_id, resultText(item.output), pictures));
      continue;
    }
    if ((item.role === 'assistant' || item.role === 'user') && (typeof item.content === 'string' ? item.content : item.content?.length)) {
      out.push({ role: item.role, content: item.content });
    }
  }
  return out;
}

/** One kept line with calls or results, as the Responses items it was sent as. */
export function responsesItemsOf(line) {
  const blocks = line.content;
  if (line.role === 'assistant') {
    const text = textOf(blocks);
    return [
      ...(text ? [{ role: 'assistant', content: text }] : []),
      ...blocks.filter((b) => b?.type === 'tool_use').map((b) => ({
        ...(b.itemId ? { id: b.itemId } : {}),
        type: 'function_call',
        call_id: b.id,
        name: b.name,
        arguments: argumentsOf(b),
      })),
    ];
  }
  return blocks.filter((b) => b?.type === 'tool_result').map((b) => ({
    type: 'function_call_output',
    call_id: b.tool_use_id,
    output: resultText(b.content),
  }));
}

/** An assistant line of text blocks only, as the string a dialect takes for one. */
export function assistantText(m) {
  return m?.role === 'assistant' && Array.isArray(m.content) && m.content.length && m.content.every((b) => b?.type === 'text')
    ? textOf(m.content)
    : null;
}

/**
 * What an adapter adds to its final `done` when the turn ran rounds of its
 * own: the rounds, and the last request's words as the reply's final blocks,
 * so the kept reply ends with what the model said last, not the whole turn.
 */
export function withRounds(event, rounds, lastText) {
  if (!Array.isArray(rounds) || !rounds.length) return event;
  return { ...event, rounds, content: lastText ? [{ type: 'text', text: lastText }] : [] };
}
