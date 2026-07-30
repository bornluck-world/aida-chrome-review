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

el('save-instance').addEventListener('click', async () => {
  const instance = el('instance').value.trim() || '19222c';
  await setSettings({ instance });
  // The name is sent when the bridge stream opens, so it only takes effect on
  // a fresh connection — and the keepalive alarm won't force one, because
  // startBridge() no-ops while a stream is already running.
  await send(MSG.RESTART_BRIDGE);
  say(`This browser is now "${instance}".`, 'ok');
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

/* ---------- web relay site permissions ---------- */

/**
 * Site access is an *optional* permission, requested here on an explicit
 * click. `chrome.permissions.request` needs a user gesture, so this is the
 * only place it can happen — which is the right shape anyway: driving
 * someone's logged-in ChatGPT or Claude session should be a deliberate act,
 * not something an MCP peer can turn on remotely.
 */
const RELAY_SITES = [
  { id: 'chatgpt', label: 'ChatGPT', origin: 'https://chatgpt.com/*' },
  { id: 'claude', label: 'Claude', origin: 'https://claude.ai/*' },
  { id: 'gemini', label: 'Gemini', origin: 'https://gemini.google.com/*' },
  { id: 'deepseek', label: 'DeepSeek', origin: 'https://chat.deepseek.com/*' },
  { id: 'kimi', label: 'Kimi', origin: 'https://www.kimi.com/*' },
  { id: 'grok', label: 'Grok', origin: 'https://grok.com/*' },
  { id: 'perplexity', label: 'Perplexity', origin: 'https://www.perplexity.ai/*' },
];

async function renderSites() {
  const host = el('site-rows');
  host.innerHTML = '';

  for (const site of RELAY_SITES) {
    const granted = await chrome.permissions.contains({ origins: [site.origin] });

    const wrap = document.createElement('div');
    // Each site is its own line now, so the wrap must not stretch: `flex:1`
    // here would make it grow along the column's main axis, not the row's.
    wrap.style.cssText = 'display:flex;align-items:center;gap:8px';

    const dot = document.createElement('span');
    dot.className = `dot ${granted ? 'ok' : ''}`;

    const name = document.createElement('span');
    name.style.cssText = 'flex:1;font-size:13px';
    name.textContent = site.label;

    const btn = document.createElement('button');
    btn.className = 'secondary';
    btn.textContent = granted ? 'Revoke' : 'Grant';
    btn.addEventListener('click', async () => {
      try {
        if (granted) await chrome.permissions.remove({ origins: [site.origin] });
        else await chrome.permissions.request({ origins: [site.origin] });
      } catch (err) {
        el('site-msg').textContent = err?.message ?? String(err);
        el('site-msg').className = 'msg bad';
      }
      renderSites();
    });

    wrap.append(dot, name, btn);
    host.append(wrap);
  }
}

getSettings().then(({ port, instance }) => {
  el('port').value = port;
  el('instance').value = instance;
  refresh();
  renderSites();
});
