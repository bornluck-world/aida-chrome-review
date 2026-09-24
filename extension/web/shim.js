import { MSG } from '../lib/messages.js';
import { createHandlers, dispatch, servePort } from '../lib/worker-handlers.js';

/**
 * The side panel, served by the agent to a browser with no extension (D210).
 *
 * `panel.js` is the extension's own file, unmodified, and it talks to a service
 * worker through `chrome.runtime`. There is no worker here and no `chrome`, so
 * this stands in for the part of both the panel uses: messages and ports are
 * answered in this page by the worker's own handler table, and storage is this
 * browser's `localStorage`.
 *
 * Loaded by a `<script type="module">` the agent injects ahead of `panel.js`.
 * Module scripts run in document order, so this has finished before `panel.js`
 * starts. **The extension never loads this file.**
 *
 * The agent is reached at this page's own origin, on the session cookie the
 * login set — HttpOnly, so no script here can read it — plus the CSRF token
 * the page was served with. The bearer token is never in this page.
 */

const csrf = document.querySelector('meta[name="aida-csrf"]')?.content ?? '';
document.documentElement.dataset.web = '1';

/*
 * Whether this page is being read from somewhere other than the agent's own
 * machine — which decides whether signing a subscription in can work at all.
 *
 * Every provider redirects its OAuth callback to loopback: Claude to
 * `http://localhost:<port>/callback`, the rest to
 * `http://127.0.0.1:<port>/subs/<id>/callback`. Opened in a browser on the
 * agent's machine those resolve to the agent and sign-in completes. Opened on
 * a phone they resolve to **the phone**, which is running nothing, so the
 * consent is given and the callback lands nowhere.
 *
 * The answer comes from the agent, in a meta tag beside the CSRF token,
 * because the agent decides it the way it decides every other remoteness
 * question: on the socket's address, which is not the caller's to write. This
 * page could ask its own `location.hostname` instead and would be wrong in one
 * real case — somebody at the machine itself typing its LAN address, where
 * loopback still reaches the agent and a sign-in would have worked.
 */
if (document.querySelector('meta[name="aida-remote"]')) {
  document.documentElement.dataset.remote = '1';
}

/*
 * The height that is actually visible, for the page to fit into (D215).
 *
 * iOS Safari does not shrink the page for the on-screen keyboard; it slides
 * the page up under it, so a panel sized to `100dvh` has its composer covered
 * by the keys it is being typed with. The visual viewport does shrink, so its
 * height becomes `--aida-vh` and the panel is sized to that. Android already
 * resizes for the keyboard (`interactive-widget=resizes-content`), and there
 * this simply agrees with `dvh`.
 */
const viewport = globalThis.visualViewport;
if (viewport) {
  const fit = () => {
    document.documentElement.style.setProperty('--aida-vh', `${Math.round(viewport.height)}px`);
    // Undo the scroll iOS applies to bring a focused field into view: the page
    // is now exactly the visible height, so any offset is the keyboard's push.
    if (window.scrollY !== 0) window.scrollTo(0, 0);
  };
  viewport.addEventListener('resize', fit);
  viewport.addEventListener('scroll', fit);
  fit();
}

// The agent serves the login page to a request with no session, so a reload is
// the whole of "go to sign-in". Once: several requests in flight all fail
// together, and one reload is the answer to all of them.
let leaving = false;
function toSignIn() {
  if (leaving) return;
  leaving = true;
  location.reload();
}
globalThis.__AIDA_WEB__ = { csrf, signedOut: toSignIn };

async function signOut() {
  try {
    await fetch('/web/logout', { method: 'POST', headers: { 'x-aida-csrf': csrf }, credentials: 'same-origin' });
  } finally {
    toSignIn();
  }
}

/* ---------- secure-context APIs ---------- */

/*
 * Opened at a Tailscale or LAN address, this page is plain http on a host that
 * is not loopback, and so **not a secure context** — `http://127.0.0.1` is one,
 * `http://100.x.y.z` is not. Browsers withhold some APIs outside one, and the
 * panel uses two of them:
 *
 *   - `crypto.randomUUID`, for every message id. Missing, the first Send threw
 *     before anything reached the agent, and the composer simply emptied.
 *     Measured live over the LAN address before this existed.
 *   - `navigator.clipboard`, for Copy. That one was caught and said "Blocked".
 *
 * Filled in only where absent, so loopback and the extension keep the real
 * ones. `getRandomValues` is available in every context, and a v4 UUID is
 * nothing more than 122 random bits in a fixed layout.
 */
if (typeof crypto.randomUUID !== 'function') {
  crypto.randomUUID = () => {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
}
if (!navigator.clipboard) {
  // The pre-Clipboard-API route: select a detached textarea and copy. Still
  // honoured from a click, which is the only place the panel copies from.
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      async writeText(text) {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
        document.body.append(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (!ok) throw new Error('copy_refused');
      },
    },
  });
}

/* ---------- storage ---------- */

const PREFIX = 'aida:';
// Refused rather than stored: the web panel has no token and must never be
// given one to keep. A write carrying it is dropped, not an error, because the
// only writer is the extension's own pairing code, which cannot run here.
const NEVER_STORED = new Set(['token']);

function readKey(key) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

const storageLocal = {
  async get(keys) {
    const list = keys == null ? [] : Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
    const out = {};
    for (const key of list) {
      const value = readKey(key);
      if (value !== undefined) out[key] = value;
    }
    return out;
  },
  async set(items) {
    for (const [key, value] of Object.entries(items ?? {})) {
      if (NEVER_STORED.has(key)) continue;
      try {
        localStorage.setItem(PREFIX + key, JSON.stringify(value));
      } catch {
        // Private windows and full quotas: a preference that does not stick is
        // not worth failing the action that set it.
      }
    }
  },
  async remove(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      try {
        localStorage.removeItem(PREFIX + key);
      } catch {
        /* see set */
      }
    }
  },
};

/* ---------- messages and ports ---------- */

const handlers = createHandlers({
  // Pairing is the extension's. The web panel is signed in or it is not served.
  [MSG.PAIR]: async () => { throw Object.assign(new Error('not_in_web_panel'), { code: 'not_in_web_panel' }); },
  [MSG.UNPAIR]: async () => { await signOut(); return { unpaired: true }; },
  [MSG.OPEN_SIDE_PANEL]: async () => ({ opened: false, error: 'not_in_web_panel' }),
  [MSG.RESTART_BRIDGE]: async () => ({ restarted: false }),
});

function event() {
  const listeners = new Set();
  return {
    listeners,
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    hasListener: (fn) => listeners.has(fn),
  };
}

/**
 * Two ends of one port, the way `chrome.runtime.connect` hands them out: a
 * message posted on one arrives at the other, and disconnecting one tells the
 * other. Delivery is deferred and cloned, as it is between extension contexts,
 * so the panel cannot come to depend on a synchronous or shared-object
 * behaviour the real port does not have.
 */
function portPair(name) {
  let open = true;
  const make = () => ({ name, onMessage: event(), onDisconnect: event() });
  const a = make();
  const b = make();
  const wire = (self, other) => {
    self.postMessage = (message) => {
      if (!open) throw new Error('Attempting to use a disconnected port object');
      const copy = structuredClone(message);
      queueMicrotask(() => { if (open) for (const fn of other.onMessage.listeners) fn(copy, other); });
    };
    self.disconnect = () => {
      if (!open) return;
      open = false;
      queueMicrotask(() => { for (const fn of other.onDisconnect.listeners) fn(other); });
    };
  };
  wire(a, b);
  wire(b, a);
  return [a, b];
}

const notHere = () => Promise.reject(Object.assign(new Error('not_in_web_panel'), { code: 'not_in_web_panel' }));
const quietEvent = () => ({ addListener() {}, removeListener() {}, hasListener: () => false });

globalThis.chrome = {
  storage: { local: storageLocal },
  runtime: {
    id: undefined,
    lastError: undefined,
    sendMessage: (message) => dispatch(handlers, message),
    connect({ name } = {}) {
      const [panelEnd, workerEnd] = portPair(name);
      servePort(workerEnd);
      return panelEnd;
    },
    // Setup is the extension's Options page, which is not here. What the
    // served panel's Setup button can usefully do is end this session.
    openOptionsPage: () => { signOut(); },
    getPlatformInfo: (cb) => cb?.({}),
    onMessage: quietEvent(),
    onConnect: quietEvent(),
  },
  tabs: {
    // The Subs tab opens a provider's sign-in page this way.
    create: async ({ url } = {}) => { window.open(url, '_blank', 'noopener'); return {}; },
    query: notHere,
    get: notHere,
    update: notHere,
    reload: notHere,
    captureVisibleTab: notHere,
    onUpdated: quietEvent(),
    onActivated: quietEvent(),
    onRemoved: quietEvent(),
  },
  windows: { getLastFocused: notHere, update: notHere },
  scripting: { executeScript: notHere },
  permissions: { contains: async () => false },
};

// Module scripts run after the document is parsed, so the toolbar is there.
// In the served panel that button ends the session (see `openOptionsPage`),
// and it should say so.
const setup = document.getElementById('setup');
if (setup) {
  setup.textContent = 'Sign out';
  setup.setAttribute('aria-label', 'Sign out of the web panel');
}
