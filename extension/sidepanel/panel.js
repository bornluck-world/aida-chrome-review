import { MSG, PORT_CHAT, send } from '../lib/messages.js';

const el = (id) => document.getElementById(id);
const log = el('log');

/** Conversation history sent to the agent — the API is stateless. */
const messages = [];
let port = null;

/* ---------- rendering ---------- */

function turn(role, text = '') {
  el('empty')?.remove();
  const wrap = document.createElement('div');
  wrap.className = `turn ${role}`;

  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = role === 'user' ? 'You' : role === 'error' ? 'Error' : 'AIDA';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;

  wrap.append(who, bubble);
  log.append(wrap);
  scroll();
  return { wrap, bubble };
}

/** Reasoning goes in a collapsed block so it never buries the answer. */
function thinkingBlock(wrap) {
  const details = document.createElement('details');
  details.className = 'thinking';
  const summary = document.createElement('summary');
  summary.textContent = 'Thinking…';
  const body = document.createElement('div');
  details.append(summary, body);
  wrap.querySelector('.bubble').before(details);
  return { details, summary, body };
}

/**
 * The approval gate. The command is shown **verbatim** in a monospace block —
 * never summarized, never paraphrased. What the user reads is exactly what
 * will run, because this prompt is the only thing standing between page
 * content and the machine.
 */
function approvalCard({ jobId, command, purpose, mode }) {
  el('empty')?.remove();
  const card = document.createElement('div');
  card.className = 'tool';
  card.dataset.jobId = jobId;

  const head = document.createElement('div');
  head.className = 'tool-head';
  head.textContent = mode === 'allowlist' ? 'Run command (not on allowlist)' : 'Run command?';

  const pre = document.createElement('pre');
  pre.className = 'tool-cmd';
  pre.textContent = command;

  card.append(head, pre);

  if (purpose) {
    const why = document.createElement('div');
    why.className = 'tool-why';
    why.textContent = purpose;
    card.append(why);
  }

  const actions = document.createElement('div');
  actions.className = 'tool-actions';
  const run = document.createElement('button');
  run.textContent = 'Run';
  const deny = document.createElement('button');
  deny.className = 'secondary';
  deny.textContent = 'Deny';
  actions.append(run, deny);
  card.append(actions);

  const decide = async (approved) => {
    run.disabled = true;
    deny.disabled = true;
    actions.remove();
    const res = await send(MSG.EXEC_DECISION, { jobId, approved });
    if (!res.ok) setToolStatus(card, `Could not send decision: ${res.error}`);
  };
  run.addEventListener('click', () => decide(true));
  deny.addEventListener('click', () => decide(false));

  log.append(card);
  scroll();
  return card;
}

function toolOutputEl(card) {
  let pre = card.querySelector('.tool-out');
  if (!pre) {
    pre = document.createElement('pre');
    pre.className = 'tool-out';
    card.append(pre);
  }
  return pre;
}

function setToolStatus(card, text, kind = '') {
  let node = card.querySelector('.tool-status');
  if (!node) {
    node = document.createElement('div');
    node.className = 'tool-status';
    card.append(node);
  }
  node.textContent = text;
  node.dataset.kind = kind;
}

function scroll() {
  // Only auto-scroll when already near the bottom; yanking the view away
  // while someone is reading earlier output is worse than not following.
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  if (nearBottom) log.scrollTop = log.scrollHeight;
}

function notice(text, action) {
  const box = el('notice');
  box.textContent = text;
  box.hidden = false;
  if (action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    btn.addEventListener('click', action.onClick);
    box.append(btn);
  }
}

function clearNotice() {
  el('notice').hidden = true;
  el('notice').textContent = '';
}

/* ---------- streaming ---------- */

function setBusy(busy) {
  el('send').hidden = busy;
  el('stop').hidden = !busy;
  el('input').disabled = busy;
  if (!busy) el('input').focus();
}

function ask(text) {
  messages.push({ role: 'user', content: text });
  turn('user', text);

  const { wrap, bubble } = turn('assistant');
  bubble.classList.add('cursor');

  let answer = '';
  let think = null;
  let live = null; // the turn currently being written into
  const cards = new Map(); // jobId → approval/output card
  setBusy(true);

  port = chrome.runtime.connect({ name: PORT_CHAT });

  const finish = () => {
    bubble.classList.remove('cursor');
    live?.bubble.classList.remove('cursor');
    if (think) think.summary.textContent = 'Thinking';
    setBusy(false);
    port = null;
  };

  /** After a tool runs the model keeps talking, so start a fresh bubble. */
  const continueTurn = () => {
    live = turn('assistant');
    live.bubble.classList.add('cursor');
    answer = '';
    return live;
  };

  const target = () => live ?? { wrap, bubble };

  port.onMessage.addListener((event) => {
    switch (event.type) {
      case 'text': {
        const t = target();
        answer += event.text;
        t.bubble.textContent = answer;
        scroll();
        break;
      }

      case 'thinking':
        think ??= thinkingBlock(target().wrap);
        think.body.textContent += event.text;
        scroll();
        break;

      case 'approval_required':
        target().bubble.classList.remove('cursor');
        cards.set(event.jobId, approvalCard(event));
        break;

      case 'tool_denied': {
        const card = cards.get(event.jobId) ?? approvalCard({ ...event, mode: 'approve' });
        card.querySelector('.tool-actions')?.remove();
        setToolStatus(card, event.reason === 'execution_disabled'
          ? 'Not run — execution is disabled.'
          : 'Denied.', 'bad');
        continueTurn();
        break;
      }

      case 'tool_started':
        setToolStatus(cards.get(event.jobId) ?? approvalCard(event), 'Running…');
        break;

      case 'tool_output': {
        const card = cards.get(event.jobId);
        if (card) {
          toolOutputEl(card).textContent += event.text;
          scroll();
        }
        break;
      }

      case 'tool_finished': {
        const card = cards.get(event.jobId);
        if (card) {
          setToolStatus(
            card,
            `Exit ${event.exitCode ?? 'none'}${event.truncated ? ' · output truncated' : ''}`,
            event.exitCode === 0 ? 'ok' : 'bad',
          );
        }
        continueTurn();
        break;
      }

      case 'done': {
        const t = target();
        if (answer) messages.push({ role: 'assistant', content: answer });
        else if (cards.size === 0) t.bubble.textContent = '(no content returned)';
        else t.wrap.remove();
        finish();
        break;
      }

      case 'error': {
        // Drop the empty assistant turn and show why, so the transcript
        // doesn't keep a blank bubble that looks like a successful reply.
        const t = target();
        if (!answer) t.wrap.remove();
        turn('error', explain(event));
        finish();
        break;
      }

      case 'closed':
        finish();
        break;
    }
  });

  port.onDisconnect.addListener(finish);
  port.postMessage({ type: 'start', payload: { messages: [...messages] } });
}

function explain(event) {
  const map = {
    not_paired: 'Not paired with the agent. Open Setup.',
    agent_unreachable: 'The agent is not running. Start it with npm start.',
    no_provider_configured: 'No AI provider is configured. Set ANTHROPIC_API_KEY and restart the agent.',
    missing_api_key: 'The provider has no API key. Set ANTHROPIC_API_KEY and restart the agent.',
    unauthorized: 'The provider rejected the API key.',
    rate_limited: 'Rate limited by the provider — try again shortly.',
    refusal: event.message ?? 'The model declined this request.',
    connection_failed: 'Could not reach the provider.',
  };
  return map[event.code] ?? event.message ?? event.code ?? 'Something went wrong.';
}

/* ---------- composer ---------- */

const input = el('input');

input.addEventListener('input', () => {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    el('composer').requestSubmit();
  }
});

el('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || port) return;
  input.value = '';
  input.style.height = 'auto';
  ask(text);
});

el('stop').addEventListener('click', () => {
  // Disconnecting aborts the fetch in the worker, which closes the socket,
  // which stops the provider stream at the agent.
  port?.disconnect();
  port = null;
  setBusy(false);
});

/**
 * Attach the active page as context. Explicit and visible — page text is
 * untrusted input that flows into a context which can propose shell commands,
 * so it is never pulled in silently.
 */
/**
 * Attach the active page as context.
 *
 * Deliberately explicit and visible: page text is untrusted input that flows
 * into a context which can propose shell commands, so it is never pulled in
 * silently. The user sees exactly what gets attached, in the composer, and can
 * edit or delete it before sending.
 */
el('page').addEventListener('click', async () => {
  const btn = el('page');
  btn.disabled = true;
  const res = await send(MSG.PAGE_CONTEXT);
  btn.disabled = false;

  if (!res.ok) {
    const why = {
      restricted_page: 'That page cannot be read by extensions.',
      no_active_tab: 'No active tab.',
      not_paired: 'Not paired with the agent.',
    };
    return notice(why[res.error] ?? `Could not read the page: ${res.error}`);
  }

  const page = res.data;
  const excerpt = page.selection || page.text;
  const header = page.selection
    ? 'Selected text:'
    : `Page text${page.truncated ? ' (truncated)' : ''}:`;

  input.value = [
    'Context from the current page:',
    `URL: ${page.url}`,
    `Title: ${page.title}`,
    header,
    excerpt.slice(0, 8000),
    '',
    input.value,
  ].join('\n');

  input.dispatchEvent(new Event('input'));
  input.focus();
});

el('setup').addEventListener('click', () => chrome.runtime.openOptionsPage());

/* ---------- connection state ---------- */

async function refresh() {
  const res = await send(MSG.STATUS);
  const dot = el('dot');

  if (!res.ok) {
    dot.className = 'dot bad';
    return notice(`Extension error: ${res.error}`);
  }

  const { state, agent } = res.data;
  clearNotice();

  if (state === 'ready') {
    dot.className = 'dot ok';
    el('model').textContent = agent.defaultProvider ?? '';
    if (!agent.providers) {
      notice('No AI provider configured. Set ANTHROPIC_API_KEY and restart the agent.');
    }
    return;
  }

  dot.className = 'dot bad';
  const messagesByState = {
    unpaired: 'Not paired with the agent yet.',
    token_rejected: 'The stored token was rejected — pair again.',
    agent_unreachable: 'The agent is not running.',
  };
  notice(messagesByState[state] ?? state, {
    label: 'Setup',
    onClick: () => chrome.runtime.openOptionsPage(),
  });
}

refresh();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
