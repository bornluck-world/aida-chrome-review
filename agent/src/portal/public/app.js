/**
 * Portal UI. Same conversation surface as the side panel, minus page context —
 * the portal is not running inside a browser it controls.
 *
 * Rendered by Vue 2 with the template in index.html. That is available here and
 * *not* in the extension: MV3 blocks the runtime template compiler, so the same
 * approach there renders nothing at all. The panel stays hand-rolled DOM.
 *
 * The session cookie is HttpOnly, so this script never sees it. What it does
 * hold is the CSRF token, which must ride on every state-changing request.
 */

/* ---------- transport ---------- */

let csrf = null;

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

function explain(code) {
  return {
    no_provider_configured: 'No AI provider is configured. Set ANTHROPIC_API_KEY and restart the agent.',
    missing_api_key: 'The provider has no API key.',
    csrf_failed: 'Session expired — sign in again.',
  }[code];
}

let nextId = 0;

/* ---------- app ---------- */

// eslint-disable-next-line no-undef
new Vue({
  el: '#app',

  data: {
    signedIn: false,
    healthy: false,
    meta: '',
    token: '',
    gateMsg: '',
    gateKind: '',
    loginBusy: false,
    // One ordered list of turns and approval cards, because they interleave in
    // the transcript and their order is part of the record.
    entries: [],
    messages: [],
    draft: '',
    busy: false,
  },

  created() {
    this.controller = null;   // non-reactive on purpose: never rendered
    this.cards = new Map();   // jobId → entry
    this.refreshHeader();
  },

  methods: {
    who(role) {
      return role === 'user' ? 'You' : role === 'error' ? 'Error' : 'AIDA';
    },

    /**
     * Every field an entry will ever use is declared here. Vue 2 makes
     * properties reactive when the object is observed, so one added later
     * — `entry.output` on the first chunk of tool output, say — renders once
     * and then never updates again.
     */
    pushTurn(role, text = '', live = false) {
      const entry = { id: ++nextId, kind: 'turn', role, text, thinking: '', live };
      this.entries.push(entry);
      this.scroll();
      return entry;
    },

    pushCard({ jobId, command, purpose, mode }) {
      const entry = {
        id: ++nextId,
        kind: 'card',
        jobId,
        command,
        purpose: purpose ?? '',
        mode: mode ?? '',
        output: '',
        status: '',
        statusKind: '',
        decided: false,
      };
      this.entries.push(entry);
      this.cards.set(jobId, entry);
      this.scroll();
      return entry;
    },

    scroll() {
      this.$nextTick(() => {
        const log = this.$refs.log;
        if (!log) return;
        if (log.scrollHeight - log.scrollTop - log.clientHeight < 200) {
          log.scrollTop = log.scrollHeight;
        }
      });
    },

    autosize(e) {
      e.target.style.height = 'auto';
      e.target.style.height = `${Math.min(e.target.scrollHeight, 170)}px`;
    },

    async decide(entry, approved) {
      entry.decided = true;
      try {
        await api(`/exec/${encodeURIComponent(entry.jobId)}/decision`, {
          method: 'POST',
          body: { approved },
        });
      } catch (err) {
        entry.status = `Could not send decision: ${err.code ?? err.message}`;
        entry.statusKind = 'bad';
      }
    },

    /* ---------- session ---------- */

    async refreshHeader() {
      try {
        const h = await api('/health');
        this.healthy = true;
        this.meta = `v${h.version} · shell ${h.shellMode} · ${h.defaultProvider ?? 'no provider'}`;
      } catch {
        this.healthy = false;
      }
    },

    async login() {
      if (!this.token || this.loginBusy) return;
      this.loginBusy = true;
      try {
        const res = await api('/portal/login', { method: 'POST', body: { token: this.token } });
        csrf = res.csrf;
        this.token = '';
        this.gateMsg = '';
        this.gateKind = '';
        this.signedIn = true;
        await this.refreshHeader();
        this.$nextTick(() => this.$refs.input?.focus());
      } catch (err) {
        this.gateMsg = err.code === 'invalid_token'
          ? 'That token was not accepted.'
          : (err.code ?? err.message);
        this.gateKind = 'bad';
      } finally {
        this.loginBusy = false;
      }
    },

    async logout() {
      await api('/portal/logout', { method: 'POST' }).catch(() => {});
      location.reload();
    },

    stop() {
      this.controller?.abort();
    },

    /* ---------- chat ---------- */

    send() {
      const text = this.draft.trim();
      if (!text || this.busy) return;
      this.draft = '';
      this.$nextTick(() => {
        if (this.$refs.input) this.$refs.input.style.height = 'auto';
      });
      this.ask(text);
    },

    async ask(text) {
      this.messages.push({ role: 'user', content: text });
      this.pushTurn('user', text);

      let live = this.pushTurn('assistant', '', true);
      let answer = '';
      this.controller = new AbortController();
      this.busy = true;

      // A tool result ends the current bubble and opens the next one, so the
      // transcript reads as separate turns rather than one growing blob.
      const nextTurn = () => {
        live.live = false;
        live = this.pushTurn('assistant', '', true);
        answer = '';
      };

      try {
        const res = await fetch('/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-aida-csrf': csrf },
          credentials: 'same-origin',
          body: JSON.stringify({ messages: [...this.messages] }),
          signal: this.controller.signal,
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
                  live.text = answer;
                  this.scroll();
                  break;
                case 'thinking':
                  live.thinking += event.text;
                  this.scroll();
                  break;
                case 'approval_required':
                  live.live = false;
                  this.pushCard(event);
                  break;
                case 'tool_denied': {
                  const card = this.cards.get(event.jobId);
                  if (card) {
                    card.decided = true;
                    card.status = 'Denied.';
                    card.statusKind = 'bad';
                  }
                  nextTurn();
                  break;
                }
                case 'tool_started': {
                  const card = this.cards.get(event.jobId) ?? this.pushCard(event);
                  card.decided = true;
                  card.status = 'Running…';
                  card.statusKind = '';
                  break;
                }
                case 'tool_output': {
                  const card = this.cards.get(event.jobId);
                  if (card) {
                    card.output += event.text;
                    this.scroll();
                  }
                  break;
                }
                case 'tool_finished': {
                  const card = this.cards.get(event.jobId);
                  if (card) {
                    card.status = `Exit ${event.exitCode ?? 'none'}${event.truncated ? ' · truncated' : ''}`;
                    card.statusKind = event.exitCode === 0 ? 'ok' : 'bad';
                  }
                  nextTurn();
                  break;
                }
                case 'done':
                  if (answer) this.messages.push({ role: 'assistant', content: answer });
                  else this.removeEntry(live);
                  break;
                case 'error':
                  if (!answer) this.removeEntry(live);
                  this.pushTurn('error', event.message ?? event.code ?? 'Something went wrong.');
                  break;
              }
            }
          }
        }
      } catch (err) {
        if (err.name !== 'AbortError') {
          this.removeEntry(live);
          this.pushTurn('error', explain(err.code) ?? err.message);
        }
      } finally {
        live.live = false;
        this.controller = null;
        this.busy = false;
        this.$nextTick(() => this.$refs.input?.focus());
      }
    },

    removeEntry(entry) {
      const i = this.entries.indexOf(entry);
      if (i !== -1) this.entries.splice(i, 1);
    },
  },
});
