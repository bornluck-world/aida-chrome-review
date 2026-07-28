/**
 * Portal UI. Same conversation surface as the side panel, minus page context —
 * the portal is not running inside a browser it controls.
 *
 * The session cookie is HttpOnly, so this script never sees it. What it does
 * hold is the CSRF token, which must ride on every state-changing request.
 */

const el = (id) => document.getElementById(id);
const log = el('log');
const messages = [];
let csrf = null;
let controller = null;

/* ---------- transport ---------- */

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (csrf && method !== 'GET') headers['x-aida-csrf'] = csrf;

  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `http_${res.status}`), { code: data?.error });
  return data;
}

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

function scroll() {
  if (log.scrollHeight - log.scrollTop - log.clientHeight < 120) log.scrollTop = log.scrollHeight;
}

/** The command is shown verbatim. This prompt is the gate — never summarize. */
function approvalCard({ jobId, command, purpose, mode }) {
  el('empty')?.remove();
  const card = document.createElement('div');
  card.className = 'tool';

  const head = document.createElement('div');
  head.className = 'tool-head';
  head.textContent = mode === 'allowlist' ? 'Run command (not on allowlist)' : 'Run command?';

  const pre = document.createElement('pre');
  pre.className = 'tool-cmd';
  pre.textContent = command;
  card.append(head, pre);

  if (purpose) {
    const why = document.createElement('div');
    why.className = 'muted';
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
    actions.remove();
    try {
      await api(`/exec/${encodeURIComponent(jobId)}/decision`, { method: 'POST', body: { approved } });
    } catch (err) {
      status(card, `Could not send decision: ${err.code ?? err.message}`, 'bad');
    }
  };
  run.addEventListener('click', () => decide(true));
  deny.addEventListener('click', () => decide(false));

  log.append(card);
  scroll();
  return card;
}

function outEl(card) {
  let pre = card.querySelector('.tool-out');
  if (!pre) {
    pre = document.createElement('pre');
    pre.className = 'tool-out';
    card.append(pre);
  }
  return pre;
}

function status(card, text, kind = '') {
  let node = card.querySelector('.tool-status');
  if (!node) {
    node = document.createElement('div');
    node.className = 'tool-status';
    card.append(node);
  }
  node.textContent = text;
  node.dataset.kind = kind;
}

/* ---------- chat ---------- */

function setBusy(busy) {
  el('send').hidden = busy;
  el('stop').hidden = !busy;
  el('input').disabled = busy;
  if (!busy) el('input').focus();
}

async function ask(text) {
  messages.push({ role: 'user', content: text });
  turn('user', text);

  let live = turn('assistant');
  live.bubble.classList.add('cursor');
  let answer = '';
  let think = null;
  const cards = new Map();

  controller = new AbortController();
  setBusy(true);

  const nextTurn = () => {
    live.bubble.classList.remove('cursor');
    live = turn('assistant');
    live.bubble.classList.add('cursor');
    answer = '';
  };

  try {
    const res = await fetch('/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-aida-csrf': csrf },
      credentials: 'same-origin',
      body: JSON.stringify({ messages: [...messages] }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw Object.assign(new Error('chat failed'), { code: data?.error });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          const event = JSON.parse(payload);

          switch (event.type) {
            case 'text':
              answer += event.text;
              live.bubble.textContent = answer;
              scroll();
              break;
            case 'thinking':
              if (!think) {
                think = document.createElement('details');
                think.className = 'thinking';
                think.innerHTML = '<summary>Thinking…</summary><div></div>';
                live.wrap.querySelector('.bubble').before(think);
              }
              think.lastElementChild.textContent += event.text;
              scroll();
              break;
            case 'approval_required':
              live.bubble.classList.remove('cursor');
              cards.set(event.jobId, approvalCard(event));
              break;
            case 'tool_denied': {
              const card = cards.get(event.jobId);
              if (card) {
                card.querySelector('.tool-actions')?.remove();
                status(card, 'Denied.', 'bad');
              }
              nextTurn();
              break;
            }
            case 'tool_started':
              status(cards.get(event.jobId) ?? approvalCard(event), 'Running…');
              break;
            case 'tool_output': {
              const card = cards.get(event.jobId);
              if (card) { outEl(card).textContent += event.text; scroll(); }
              break;
            }
            case 'tool_finished': {
              const card = cards.get(event.jobId);
              if (card) {
                status(card, `Exit ${event.exitCode ?? 'none'}${event.truncated ? ' · truncated' : ''}`,
                  event.exitCode === 0 ? 'ok' : 'bad');
              }
              nextTurn();
              break;
            }
            case 'done':
              if (answer) messages.push({ role: 'assistant', content: answer });
              else live.wrap.remove();
              break;
            case 'error':
              if (!answer) live.wrap.remove();
              turn('error', event.message ?? event.code ?? 'Something went wrong.');
              break;
          }
        }
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      live.wrap.remove();
      turn('error', explain(err.code) ?? err.message);
    }
  } finally {
    live.bubble.classList.remove('cursor');
    if (think) think.querySelector('summary').textContent = 'Thinking';
    controller = null;
    setBusy(false);
  }
}

function explain(code) {
  return {
    no_provider_configured: 'No AI provider is configured. Set ANTHROPIC_API_KEY and restart the agent.',
    missing_api_key: 'The provider has no API key.',
    csrf_failed: 'Session expired — sign in again.',
  }[code];
}

/* ---------- session ---------- */

async function refreshHeader() {
  try {
    const h = await api('/health');
    el('dot').className = 'dot ok';
    el('meta').textContent = `v${h.version} · shell ${h.shellMode} · ${h.defaultProvider ?? 'no provider'}`;
    el('tokenpath').textContent = '~/.aida/token';
  } catch {
    el('dot').className = 'dot bad';
  }
}

async function showApp() {
  el('gate').hidden = true;
  el('app').hidden = false;
  el('logout').hidden = false;
  await refreshHeader();
  el('input').focus();
}

el('login').addEventListener('click', async () => {
  const token = el('token').value.trim();
  if (!token) return;
  el('login').disabled = true;
  try {
    const res = await api('/portal/login', { method: 'POST', body: { token } });
    csrf = res.csrf;
    el('token').value = '';
    await showApp();
  } catch (err) {
    el('gate-msg').textContent =
      err.code === 'invalid_token' ? 'That token was not accepted.' : (err.code ?? err.message);
    el('gate-msg').className = 'msg bad';
  } finally {
    el('login').disabled = false;
  }
});

el('token').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el('login').click();
});

el('logout').addEventListener('click', async () => {
  await api('/portal/logout', { method: 'POST' }).catch(() => {});
  location.reload();
});

el('input').addEventListener('input', (e) => {
  e.target.style.height = 'auto';
  e.target.style.height = `${Math.min(e.target.scrollHeight, 170)}px`;
});

el('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    el('composer').requestSubmit();
  }
});

el('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = el('input').value.trim();
  if (!text || controller) return;
  el('input').value = '';
  el('input').style.height = 'auto';
  ask(text);
});

el('stop').addEventListener('click', () => controller?.abort());

refreshHeader();
