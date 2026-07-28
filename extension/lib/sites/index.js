/**
 * Web-chat site adapters — **experimental, quarantined** (PLAN.md §13.5, D4).
 *
 * All DOM coupling to third-party chat UIs lives in this directory. Each site
 * contributes only a selector set; the page-context functions below are
 * shared, so a UI change costs one selector edit rather than a rewrite.
 *
 * Functions marked "page context" are serialized and injected by
 * `chrome.scripting.executeScript`. They must be self-contained — no imports,
 * no closures, no module-scope references.
 */

export const SITES = {
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT',
    origin: 'https://chatgpt.com',
    urlPattern: '^https://chatgpt\\.com/',
    newChatUrl: 'https://chatgpt.com/',
    permission: 'https://chatgpt.com/*',
    // composer + send verified live on chatgpt.com (contenteditable div;
    // `data-testid="send-button"` / `aria-label="Send prompt"`), including
    // that execCommand('insertText') reaches it. stop/message unverified —
    // they require a signed-in conversation.
    selectors: {
      // ChatGPT has shipped both a textarea and a contenteditable composer.
      composer: '#prompt-textarea, div[contenteditable="true"]',
      // NOTE: the send control does not exist until the composer has text.
      // Probing an empty composer reports a false failure — pageSubmit types
      // first, which is why it finds it.
      send: 'button[data-testid="send-button"], button[aria-label*="Send" i]',
      stop: 'button[data-testid="stop-button"], button[aria-label*="Stop" i]',
      message: '[data-message-author-role="assistant"]',
    },
  },

  claude: {
    id: 'claude',
    label: 'Claude',
    origin: 'https://claude.ai',
    urlPattern: '^https://claude\\.ai/',
    newChatUrl: 'https://claude.ai/new',
    permission: 'https://claude.ai/*',
    // All four verified live against a signed-in claude.ai conversation.
    selectors: {
      composer: 'div[contenteditable="true"].ProseMirror, div[contenteditable="true"]',
      send: 'button[aria-label*="Send" i]', // aria-label="Send message"
      stop: 'button[aria-label*="Stop" i]', // observed mid-generation
      // KNOWN ISSUE: with extended thinking enabled, Claude renders the
      // thinking summary in a block that also carries .font-claude-response
      // and sits in an identical message-row wrapper — so pagePoll's
      // 'last match' can capture the summary instead of the answer. Observed
      // live: a turn relayed as 'Acknowledged repetition and opted for
      // straightforward response' (duplicated) rather than the reply.
      // The settle rule (stop gone + text stable) is not sufficient here.
      // `.font-claude-response` is the reply text itself. Do NOT fall back to
      // `[data-is-streaming]`: it is an ancestor, so it matches too, and its
      // innerText carries a "Claude responded:" screen-reader label plus a
      // duplicate of the reply — which is then what gets relayed to the peer.
      message: '.font-claude-response',
    },
  },

  gemini: {
    id: 'gemini',
    label: 'Gemini',
    origin: 'https://gemini.google.com',
    urlPattern: '^https://gemini\\.google\\.com/',
    newChatUrl: 'https://gemini.google.com/app',
    permission: 'https://gemini.google.com/*',
    selectors: {
      composer: 'rich-textarea div[contenteditable="true"], .ql-editor[contenteditable="true"], div[contenteditable="true"]',
      send: 'button[aria-label*="Send" i], button.send-button',
      stop: 'button[aria-label*="Stop" i], button.stop-icon',
      message: 'model-response, .model-response-text, message-content',
    },
  },

  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    origin: 'https://chat.deepseek.com',
    urlPattern: '^https://chat\\.deepseek\\.com/',
    newChatUrl: 'https://chat.deepseek.com/',
    permission: 'https://chat.deepseek.com/*',
    selectors: {
      composer: 'textarea#chat-input, textarea',
      // DeepSeek renders its controls as divs rather than buttons, so the
      // usual `button[...]` shapes find nothing here.
      send: 'div[role="button"][aria-disabled="false"], button[type="submit"]',
      stop: 'div[role="button"][aria-label*="Stop" i], button[aria-label*="Stop" i]',
      message: '.ds-markdown, [class*="ds-markdown"], [class*="markdown"]',
    },
  },
};

export const siteIds = () => Object.keys(SITES);
export const getSite = (id) => SITES[id] ?? null;

/* ---------- page context (shared across sites) ---------- */

/**
 * Verify the page still looks the way the adapter expects.
 * A failed probe must be loud — a silently-wrong selector produces a relay
 * that stalls forever rather than reporting a broken adapter.
 */
export function pageProbe(sel) {
  const composer = document.querySelector(sel.composer);
  return {
    ok: Boolean(composer),
    composer: Boolean(composer),
    send: Boolean(document.querySelector(sel.send)),
    generating: Boolean(document.querySelector(sel.stop)),
    messages: document.querySelectorAll(sel.message).length,
  };
}

/**
 * Type the prompt and submit.
 *
 * Setting `.value` on a React-controlled input does nothing — React's state
 * never sees it, so the app still believes the box is empty and sends
 * nothing. The native setter plus a dispatched `input` event is what actually
 * registers; contenteditable composers need `insertText` instead.
 */
export async function pageSubmit(sel, prompt) {
  const composer = document.querySelector(sel.composer);
  if (!composer) return { ok: false, error: 'composer_not_found' };

  const before = document.querySelectorAll(sel.message).length;
  composer.focus();

  if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
    const proto =
      composer.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(composer, prompt);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    const range = document.createRange();
    range.selectNodeContents(composer);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    // Deprecated, but still the only call that emits the input events a
    // rich-text editor actually listens for.
    document.execCommand('insertText', false, prompt);
    composer.dispatchEvent(new InputEvent('input', { bubbles: true, data: prompt }));
  }

  // The send control is rendered *in response to* the composer having text,
  // so it does not exist on the tick we finish typing — measured at roughly
  // 300ms on Claude. Querying immediately finds nothing and silently falls
  // through to the Enter fallback, which ProseMirror ignores because a
  // synthetic KeyboardEvent is not trusted. Net effect: nothing is ever sent.
  // So wait for the control to appear and become enabled.
  const deadline = Date.now() + 4000;
  let send = null;
  while (Date.now() < deadline) {
    send = document.querySelector(sel.send);
    if (send && !send.disabled && send.getAttribute('aria-disabled') !== 'true') break;
    send = null;
    await new Promise((r) => setTimeout(r, 100));
  }

  if (send) {
    send.click();
    return { ok: true, before };
  }

  // Last resort. Untrusted key events are ignored by rich-text editors, so
  // treat reaching here as a probable failure rather than a success.
  composer.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }),
  );
  return { ok: true, before, viaEnter: true, warning: 'send control never appeared' };
}

/**
 * Read progress.
 *
 * "Done" is the stop control being gone **and** the text having settled —
 * never text-stability alone, which fires during any mid-stream pause and
 * would hand back a truncated answer as if it were final.
 */
export function pagePoll(sel, before) {
  const messages = document.querySelectorAll(sel.message);
  const latest = messages.length > before ? messages[messages.length - 1] : null;
  return {
    generating: Boolean(document.querySelector(sel.stop)),
    started: messages.length > before,
    text: latest ? (latest.innerText ?? '').trim() : '',
  };
}

/** Click the site's own stop control — a real hard stop, not a soft signal. */
export function pageStop(sel) {
  const stop = document.querySelector(sel.stop);
  if (!stop) return { stopped: false };
  stop.click();
  return { stopped: true };
}
