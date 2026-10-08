import { MSG, send } from '../lib/messages.js';
import { getSettings, setSettings } from '../lib/storage.js';
import { keepDisplayOn, setKeepDisplayOn } from '../lib/power.js';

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
  // Asked again on every refresh: pairing, or pointing this page at another
  // port, changes which agent answers — and the first answer, from before,
  // said "pair first" or described a different agent entirely.
  renderWebAccess();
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

el('save-transport').addEventListener('click', async () => {
  const chatTransport = el('chat-transport').value === 'ws' ? 'ws' : 'sse';
  await setSettings({ chatTransport });
  // The panel reads this when it next starts a turn, and the worker holds the
  // socket — so an open panel keeps whatever it already had until then.
  say(chatTransport === 'ws'
    ? 'Chat will use a WebSocket. Reopen the side panel to switch now.'
    : 'Chat will use streaming HTTP.', 'ok');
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

/**
 * Jump to chrome://inspect, where the remote-debugging targets are listed.
 *
 * `chrome.tabs.create` rather than a link: Chrome will not navigate to a
 * chrome:// URL from page content, so an anchor would look clickable and do
 * nothing at all. The extension API is allowed to, and this page has `tabs`.
 *
 * If it is ever refused anyway, show the URL to copy rather than failing
 * silently — the whole point of the button is to save someone typing it.
 */
el('open-inspect').addEventListener('click', async () => {
  const url = 'chrome://inspect/#remote-debugging';
  try {
    await chrome.tabs.create({ url });
  } catch {
    el('inspect-fallback').hidden = false;
    say(`Could not open ${url} — copy it into the address bar.`, 'bad');
  }
});

/**
 * The side panel, opened as an ordinary tab.
 *
 * `chrome.runtime.getURL` rather than a written-out address: the id in
 * `chrome-extension://<id>/…` belongs to this install and changes with the
 * extension's key, so the only correct spelling of it is the one the runtime
 * hands over.
 *
 * A tab already showing it is focused rather than joined by a second. Two
 * copies are two live ports to the agent and two views of one conversation,
 * and the one you would then be typing into is the new one — which is not the
 * one your work is in.
 */
const panelUrl = chrome.runtime.getURL('sidepanel/index.html');
el('panel-url').textContent = panelUrl;

el('open-panel').addEventListener('click', async () => {
  try {
    const [open] = await chrome.tabs.query({ url: panelUrl });
    if (open) {
      await chrome.tabs.update(open.id, { active: true });
      // The tab can be in another window, where making it active moves
      // nothing you can see.
      await chrome.windows.update(open.windowId, { focused: true });
      say('Brought the open panel to the front.', 'ok');
      return;
    }
    await chrome.tabs.create({ url: panelUrl });
  } catch (err) {
    // The address is on screen either way, so this stays a message rather
    // than a dead end.
    say(`Could not open the panel: ${err?.message ?? err}. Copy the address below.`, 'bad');
  }
});

el('unpair').addEventListener('click', async () => {
  await send(MSG.UNPAIR);
  say('Token forgotten. Restart the agent to pair again.', 'ok');
  await refresh();
});

function explain(code) {
  switch (code) {
    case 'invalid_code': return 'That code was not accepted. Check the agent terminal.';
    case 'code_required': return 'This agent has not seen this extension before — enter the code from its terminal.';
    case 'pairing_expired': return 'The pairing window has closed — restart the agent for a new code.';
    case 'pairing_used': return 'That code was already used. Restart the agent for a new one.';
    case 'origin_not_allowed': return 'The agent refused this extension’s origin.';
    case 'agent_unreachable': return 'Could not reach the agent on that port.';
    default: return code;
  }
}

/* ---------- web access password ---------- */

/** Whether the last status read said the login was locked (D248). */
let webLocked = false;

function sayWeb(text, kind = '') {
  el('web-msg').textContent = text;
  el('web-msg').className = `msg ${kind}`;
}

async function renderWebAccess() {
  const res = await send(MSG.WEB_PASSWORD_STATUS);
  if (!res.ok) {
    el('web-state').textContent = res.error === 'not_found'
      ? 'This agent is older than web access. Restart it.'
      : 'Pair with the agent first.';
    el('web-clear').hidden = true;
    return;
  }
  const { set, setAt, locked, failures } = res.data;
  // A locked login says so here and nowhere else — this page is the only way
  // out of it, so it is the one page that has to explain the way out.
  el('web-state').textContent = locked
    ? `Locked: ${failures ?? 5} wrong passwords. Set a new password below to unlock the login, or remove it.`
    : set
      ? `Password set ${setAt ? new Date(setAt).toLocaleString() : ''}. Open http://127.0.0.1:${el('port').value}/ or this computer's Tailscale address.`
      : 'No password: the web panel is locked.';
  el('web-state').classList.toggle('bad', Boolean(locked));
  webLocked = Boolean(locked);
  el('web-set').textContent = set ? 'Change password' : 'Set password';
  el('web-clear').hidden = !set;
}

el('web-set').addEventListener('click', async () => {
  const password = el('web-password').value;
  if (password.length < 8) return sayWeb('At least 8 characters.', 'bad');
  if (password !== el('web-confirm').value) return sayWeb('The two passwords are different.', 'bad');

  const wasLocked = webLocked;
  el('web-set').disabled = true;
  const res = await send(MSG.WEB_PASSWORD_SET, { password });
  el('web-set').disabled = false;
  el('web-password').value = '';
  el('web-confirm').value = '';
  if (res.ok) {
    sayWeb(res.data?.locked === false && wasLocked
      ? 'Saved, and the login is unlocked. Anyone signed in to the web panel has to sign in again.'
      : 'Saved. Anyone signed in to the web panel has to sign in again.', 'ok');
  }
  else sayWeb(res.detail ?? res.error, 'bad');
  await renderWebAccess();
});

el('web-clear').addEventListener('click', async () => {
  const res = await send(MSG.WEB_PASSWORD_CLEAR);
  if (res.ok) sayWeb('Removed. The web panel is locked, and everyone signed in was signed out.', 'ok');
  else sayWeb(res.error, 'bad');
  await renderWebAccess();
});

/* ---------- web relay site permissions ---------- */

/**
 * Site access is granted at install, so this list reports rather than asks.
 *
 * The Grant/Revoke buttons are gone because neither call works on a required
 * host permission: `permissions.request` only handles optional ones, and
 * `permissions.remove` refuses required ones outright. Chrome's own Site access
 * control in `chrome://extensions` is the real switch now, and a button that
 * silently no-ops would be worse than no button.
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

    const state = document.createElement('span');
    state.style.cssText = 'font-size:12px;opacity:0.7';
    state.textContent = granted ? 'granted' : 'withheld';

    wrap.append(dot, name, state);
    host.append(wrap);
  }

  el('site-msg').textContent = 'Granted at install. To withhold one, use Site access in chrome://extensions.';
  el('site-msg').className = 'msg';
}

getSettings().then(({ port, instance, chatTransport }) => {
  el('port').value = port;
  el('instance').value = instance;
  el('chat-transport').value = chatTransport === 'ws' ? 'ws' : 'sse';
  refresh();
  renderSites();
});

/*
 * Always keep the display on (D302). Applied from here, not through the
 * worker: this page has `chrome.power` too, and the setting is stored where
 * the worker's restore reads it, so a restarted worker asks again.
 */
const displayBox = el('keep-display-on');
const displayMsg = el('display-msg');
keepDisplayOn().then((on) => { displayBox.checked = on; }).catch(() => {});
displayBox.addEventListener('change', async () => {
  try {
    await setKeepDisplayOn(displayBox.checked);
    displayMsg.textContent = displayBox.checked ? 'The display stays on.' : 'The display follows the panel and running work again.';
    displayMsg.className = 'msg ok';
  } catch (err) {
    displayBox.checked = !displayBox.checked;
    displayMsg.textContent = err?.message ?? 'Could not change it.';
    displayMsg.className = 'msg bad';
  }
});
