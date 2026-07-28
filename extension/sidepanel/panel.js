import { MSG, send } from '../lib/messages.js';

const el = (id) => document.getElementById(id);

const STATES = {
  ready: { dot: 'ok', text: 'Connected', sub: 'Paired with the local agent.', action: false },
  unpaired: { dot: 'warn', text: 'Not paired', sub: 'Agent is running but not paired yet.', action: true },
  token_rejected: { dot: 'bad', text: 'Token rejected', sub: 'Pair again to continue.', action: true },
  agent_unreachable: { dot: 'bad', text: 'Agent not running', sub: 'Start it with npm start.', action: true },
};

async function refresh() {
  const res = await send(MSG.STATUS);
  if (!res.ok) {
    el('dot').className = 'dot bad';
    el('state').textContent = 'Extension error';
    el('detail').textContent = res.error;
    return;
  }

  const { state, agent, port } = res.data;
  const view = STATES[state] ?? { dot: '', text: state, sub: '', action: true };

  el('dot').className = `dot ${view.dot}`;
  el('state').textContent = view.text;
  el('sub').textContent = view.sub;
  el('actions').hidden = !view.action;
  el('detail').innerHTML = agent
    ? `v${agent.version} · shell <code>${agent.shellMode}</code>`
    : `No response on <code>127.0.0.1:${port}</code>`;
}

el('setup').addEventListener('click', () => chrome.runtime.openOptionsPage());

refresh();
// The worker may have been asleep; re-check when the panel regains focus.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
