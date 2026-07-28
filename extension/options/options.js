import { MSG, send } from '../lib/messages.js';
import { getSettings, setSettings } from '../lib/storage.js';

const el = (id) => document.getElementById(id);
const dot = el('dot');
const stateText = el('state');
const detail = el('detail');
const msg = el('msg');

const STATES = {
  ready: { dot: 'ok', text: 'Connected and paired' },
  unpaired: { dot: 'warn', text: 'Agent found — not paired yet' },
  token_rejected: { dot: 'bad', text: 'Stored token was rejected' },
  agent_unreachable: { dot: 'bad', text: 'Agent not reachable' },
};

function say(text, kind = '') {
  msg.textContent = text;
  msg.className = `msg ${kind}`;
}

async function refresh() {
  const res = await send(MSG.STATUS);
  if (!res.ok) {
    dot.className = 'dot bad';
    stateText.textContent = 'Extension error';
    detail.textContent = res.error;
    return null;
  }

  const { state, agent, port } = res.data;
  const view = STATES[state] ?? { dot: '', text: state };
  dot.className = `dot ${view.dot}`;
  stateText.textContent = view.text;

  if (state === 'agent_unreachable') {
    detail.innerHTML = `Nothing listening on <code>127.0.0.1:${port}</code>. Run <code>npm start</code>.`;
  } else {
    detail.innerHTML = `v${agent.version} · shell <code>${agent.shellMode}</code> · pairing <code>${agent.pairing}</code>`;
  }

  const paired = state === 'ready';
  el('pair-row').hidden = paired;
  el('unpair-row').hidden = !paired;
  return res.data;
}

el('check').addEventListener('click', async () => {
  const port = Number.parseInt(el('port').value, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return say('Port must be 1–65535.', 'bad');
  await setSettings({ port });
  say('');
  await refresh();
});

el('pair').addEventListener('click', async () => {
  const code = el('code').value.trim().toUpperCase();
  const port = Number.parseInt(el('port').value, 10);
  if (code.length !== 8) return say('The code is 8 characters.', 'bad');

  el('pair').disabled = true;
  const res = await send(MSG.PAIR, { code, port });
  el('pair').disabled = false;

  if (res.ok) {
    el('code').value = '';
    say('Paired. The side panel is ready to use.', 'ok');
  } else {
    say(explain(res.error), 'bad');
  }
  await refresh();
});

el('unpair').addEventListener('click', async () => {
  await send(MSG.UNPAIR);
  say('Token forgotten. Restart the agent to pair again.', 'ok');
  await refresh();
});

function explain(code) {
  switch (code) {
    case 'invalid_code': return 'That code was not accepted. Check the agent terminal.';
    case 'pairing_expired': return 'The pairing window has closed — restart the agent for a new code.';
    case 'pairing_used': return 'That code was already used. Restart the agent for a new one.';
    case 'origin_not_allowed': return 'The agent refused this extension’s origin.';
    case 'agent_unreachable': return 'Could not reach the agent on that port.';
    default: return code;
  }
}

getSettings().then(({ port }) => {
  el('port').value = port;
  refresh();
});
