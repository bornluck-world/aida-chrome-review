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
  setBusy(true);

  port = chrome.runtime.connect({ name: PORT_CHAT });

  const finish = () => {
    bubble.classList.remove('cursor');
    if (think) think.summary.textContent = 'Thinking';
    setBusy(false);
    port = null;
  };

  port.onMessage.addListener((event) => {
    switch (event.type) {
      case 'text':
        answer += event.text;
        bubble.textContent = answer;
        scroll();
        break;

      case 'thinking':
        think ??= thinkingBlock(wrap);
        think.body.textContent += event.text;
        scroll();
        break;

      case 'done':
        if (answer) messages.push({ role: 'assistant', content: answer });
        if (!answer) bubble.textContent = '(no content returned)';
        finish();
        break;

      case 'error':
        // Drop the empty assistant turn and show why, so the transcript
        // doesn't keep a blank bubble that looks like a successful reply.
        if (!answer) wrap.remove();
        turn('error', explain(event));
        finish();
        break;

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
