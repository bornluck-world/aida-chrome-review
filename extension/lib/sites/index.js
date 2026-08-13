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
    // Whether a signed-in session is needed to get a reply at all.
    // Usable signed out, though the free quota runs out mid-session and then
    // stalls (PLAN traps). Signed out there is also no conversation id.
    login: 'optional',
    /**
     * Whether this site keeps generating when its tab is not the active one.
     *
     * Opt-in per site, and only after measuring, because the two proven sites
     * disagree. Same harness, same decoy tab, one prompt each: ChatGPT
     * completed its reply in 18s from a background tab; Gemini sat at
     * `generating: true` with empty text for 120 seconds and never finished,
     * then completed the moment its tab came forward.
     *
     * This is not Chrome throttling — the Gemini measurement was in a headless
     * browser launched with `--disable-background-timer-throttling` and
     * `--disable-renderer-backgrounding`. It is the site's own response to
     * being backgrounded, which no launch flag reaches.
     *
     * Absent means "unproven", and unproven means AIDA keeps the tab in front.
     * Getting this wrong costs a run that hangs forever with no error.
     */
    repliesInBackground: true,
    // Signed in, a conversation is /c/<uuid>. **Signed out there is no id at
    // all** — the URL stays on the root and every turn is a fresh context, so
    // resume is unavailable rather than broken. Verified live.
    //
    // A conversation inside a project or a custom GPT carries that container in
    // front of it: /g/g-p-<project>-<slug>/c/<uuid>. Same conversation id, one
    // extra segment — so a pattern anchored on `/c/` right after the host
    // silently finds nothing there, and Flow refuses a tab that plainly shows a
    // conversation. The prefix is optional, never captured, and `/c/<id>` on
    // its own still reopens the conversation in its container.
    conversation: {
      pattern: '^https://chatgpt\\.com/(?:g/[^/]+/)?c/([0-9a-zA-Z-]+)',
      urlTemplate: 'https://chatgpt.com/c/{id}',
    },
    // Both established signed-in and current signed-out mobile-web shapes are
    // retained below. The mobile-web composer, send, stop, message, and answer
    // extraction were verified together in a real turn.
    selectors: {
      // ChatGPT now serves signed-out sessions a separate mobile-web
      // composer (`#mobile-composer-prompt`) even at desktop widths. Keep the
      // earlier textarea/contenteditable shapes for signed-in conversations.
      composer:
        '#prompt-textarea, #mobile-composer-prompt, textarea[data-mobile-composer-prompt], div[contenteditable="true"]',
      // NOTE: the send control does not exist until the composer has text.
      // Probing an empty composer reports a false failure — pageSubmit types
      // first, which is why it finds it.
      send:
        'button[data-testid="send-button"], button[data-composer-submit], button[aria-label*="Send" i]',
      stop: 'button[data-testid="stop-button"], button[aria-label*="Stop" i]',
      // Signed-out mobile web now uses `data-message-role`; the established
      // signed-in app uses `data-message-author-role`.
      message:
        '[data-message-author-role="assistant"], [data-message-role="assistant"]',
      // The new message row includes the accessibility attribution
      // "ChatGPT said:" in its innerText. Read only the answer body. `.markdown`
      // retains support for the established signed-in transcript.
      text: '[data-assistant-markdown], .markdown',
      // The only site here that can be handed a file instead of a wall of
      // pasted text. Inside `selectors`, because that object is what every page
      // function is given — a sibling of it would be invisible to `pageAttach`.
      //
      // `#upload-files` is the general input: `multiple`, and with **no
      // `accept` restriction**. The other two file inputs on the page are
      // `image/*` only and would silently reject a .txt.
      //
      // `tile` is how an attachment is recognised once it lands. Matched on
      // ChatGPT's own Tailwind group name rather than the presentational
      // classes inside it — `truncate font-semibold` describes how the filename
      // looks, `group/file-tile` describes what the thing is.
      attach: {
        input: 'input#upload-files',
        tile: '[class*="group/file-tile"]',
        remove: 'button[aria-label^="Remove file"]',
      },
    },
  },

  claude: {
    id: 'claude',
    label: 'Claude',
    origin: 'https://claude.ai',
    urlPattern: '^https://claude\\.ai/',
    newChatUrl: 'https://claude.ai/new',
    permission: 'https://claude.ai/*',
    // Whether a signed-in session is needed to get a reply at all.
    // No signed-out usage.
    login: 'required',
    // Verified live: a new chat starts at /new and the SPA navigates to
    // /chat/<uuid> the moment the first message is sent.
    conversation: {
      pattern: '^https://claude\\.ai/chat/([0-9a-fA-F-]+)',
      urlTemplate: 'https://claude.ai/chat/{id}',
    },
    // All four verified live against a signed-in claude.ai conversation.
    selectors: {
      composer: 'div[contenteditable="true"].ProseMirror, div[contenteditable="true"]',
      send: 'button[aria-label*="Send" i]', // aria-label="Send message"
      stop: 'button[aria-label*="Stop" i]', // aria-label="Stop response"
      // The stop control is NOT a generation signal here: claude.ai keeps
      // "Stop response" mounted, visible and enabled while idle, alongside a
      // disabled "Send message". Deriving `generating` from it pinned it true
      // forever, so no turn could ever settle and every Claude turn died at
      // the turn timeout with a complete reply sitting on screen.
      //
      // `data-is-streaming` is the site's own answer to the same question and
      // flips to "false" on completion — verified live against a finished
      // reply. Using it *here* does not contradict the warning above: that one
      // is about the message selector, where this node's innerText carries a
      // "Claude responded:" label plus a duplicate of the reply. As a boolean
      // it is exactly right; as text it is not.
      generating: '[data-is-streaming="true"]',
      // Extended thinking does NOT produce a separate message node, which is
      // what this comment used to claim. The summary and the answer are two
      // rows of one grid inside a single `.font-claude-response`, so no choice
      // of 'which match' could ever have fixed it — innerText concatenates the
      // summary (twice; the collapsed control repeats its own label) ahead of
      // the reply. That is why turns relayed as 'Acknowledged repetition and
      // opted for straightforward response'. `text` below is the actual fix.
      //
      // `.font-claude-response` is the reply text itself. Do NOT fall back to
      // `[data-is-streaming]`: it is an ancestor, so it matches too, and its
      // innerText carries a "Claude responded:" screen-reader label plus a
      // duplicate of the reply — which is then what gets relayed to the peer.
      //
      // The class is NOT confined to the transcript: the sidebar's recent-chat
      // cards render their conversation title with it too
      // (`font-claude-response text-text-200 leading-tight`, wrapped in an
      // `<a>`). Those cards come last in document order, so pagePoll's
      // 'last match' returned a chat *title* instead of the reply — and since
      // the title is usually the opening message, the relay quietly handed the
      // peer back its own prompt and both sides carried on. Observed live: a
      // turn relayed as 'Development Test'.
      //
      // So the match is scoped to a transcript row and excludes anything
      // inside a link. If Claude renames the row wrapper this matches nothing
      // and the turn times out — loud, and preferable to relaying sidebar text
      // as if a model had said it.
      message: '.group\\/message-row .font-claude-response:not(a .font-claude-response)',
      // The answer body, excluding the extended-thinking summary that shares
      // the message node. Verified live against a reply that had both: this
      // returns the answer alone, where innerText returned summary+summary+
      // answer.
      text: '.standard-markdown',
    },
  },

  gemini: {
    id: 'gemini',
    label: 'Gemini',
    origin: 'https://gemini.google.com',
    urlPattern: '^https://gemini\\.google\\.com/',
    newChatUrl: 'https://gemini.google.com/app',
    permission: 'https://gemini.google.com/*',
    // Whether a signed-in session is needed to get a reply at all.
    // Usable signed out, and unlike ChatGPT it still gets a conversation id.
    // Same quota caveat.
    login: 'optional',
    // Verified live, signed out: the SPA navigates from /app to
    // /app/<hex> on the first send, so resume works here even without an
    // account — unlike ChatGPT, which stays on the root when signed out.
    conversation: {
      pattern: '^https://gemini\\.google\\.com/app/([0-9a-zA-Z]+)',
      urlTemplate: 'https://gemini.google.com/app/{id}',
    },
    // All four verified live against gemini.google.com (signed out, 3.5
    // Flash-Lite): typed a prompt, clicked send, read the reply back.
    selectors: {
      // The real composer is `rich-textarea > .ql-editor` (Quill).
      composer: 'rich-textarea div[contenteditable="true"], .ql-editor[contenteditable="true"], div[contenteditable="true"]',
      // Like ChatGPT's, this does not exist until the composer has text —
      // an empty-composer probe reports a false negative. Verified to appear
      // as aria-label="Send message" once something is typed.
      send: 'button[aria-label*="Send" i], button.send-button',
      // aria-label="Stop response", and unlike Claude's it really is mounted
      // only while generating — present mid-reply, gone once it settles. So
      // no separate `generating` selector is needed here.
      stop: 'button[aria-label*="Stop" i], button.stop-icon',
      // Was `model-response, .model-response-text, message-content` — a union
      // of three **nested** elements, so a single reply matched three times
      // and the message count grew by three per turn. Worse, the outermost
      // (`model-response`) carries a screen-reader label: its innerText reads
      // "Gemini said\n\n<reply>", which is what would have been relayed to the
      // peer. The same shape as Claude's "Claude responded:" trap.
      //
      // Scoped to the model response instead: one match per reply, no a11y
      // label, and user turns (`user-query`, labelled "You said") cannot match
      // even if `message-content` is later reused for them.
      message: 'model-response message-content',
    },
  },

  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    origin: 'https://chat.deepseek.com',
    urlPattern: '^https://chat\\.deepseek\\.com/',
    newChatUrl: 'https://chat.deepseek.com/',
    permission: 'https://chat.deepseek.com/*',
    // Whether a signed-in session is needed to get a reply at all.
    // Signed out it redirects to /sign_in.
    login: 'required',
    // Verified live (signed in): the SPA navigates to /a/chat/s/<uuid> on the
    // first send. The guessed pattern was right.
    conversation: {
      pattern: '^https://chat\\.deepseek\\.com/a/chat/s/([0-9a-zA-Z-]+)',
      urlTemplate: 'https://chat.deepseek.com/a/chat/s/{id}',
    },
    selectors: {
      composer: 'textarea#chat-input, textarea',
      // DeepSeek renders its controls as divs rather than buttons, so the
      // usual `button[...]` shapes find nothing here.
      //
      // Was `div[role="button"][aria-disabled="false"]`, which never matched:
      // these controls carry no `aria-disabled` attribute at all, so requiring
      // the value "false" excludes every one of them. Verified live — this is
      // the round filled button at the composer's right edge.
      send: 'div[role="button"].ds-button--primary.ds-button--filled, button[type="submit"]',
      // CONFIRMED ABSENT, not merely unverified. Fingerprinted every button,
      // role=button and any stop/loading/streaming-ish class every 400ms
      // across a 2,536-character streaming reply (23 samples while the text
      // was still growing) and diffed against idle: **nothing appears while
      // DeepSeek generates**. There is no stop control and no busy marker.
      //
      // So `generating` is permanently false here and the settle rule's first
      // clause is vacuous. That is handled in the relay rather than faked with
      // a selector: a turn that never observes `generating` gets a longer
      // quiet window, because text-stability is then the only signal it has.
      // The selector is kept in case DeepSeek adds one.
      stop: 'div[role="button"][aria-label*="Stop" i], button[aria-label*="Stop" i]',
      // Was `.ds-markdown, [class*="ds-markdown"], [class*="markdown"]` — the
      // same union-of-nested-elements mistake as Gemini's ([D25]): a single
      // reply matched `.ds-markdown` *and* its own `.ds-markdown-paragraph`
      // children, so one reply counted as two. Scoped to a message instead:
      // one match per reply, and user turns (plain hashed divs, no markdown
      // class) cannot match.
      //
      // NOTE: DeepSeek virtualizes the transcript (`ds-virtual-list`), so the
      // message count is a count of *rendered* nodes, not of the conversation.
      // The `{count, text}` baseline ([D19](SUMMARIZE.md#d19)) is what makes
      // that survivable.
      message: '.ds-message .ds-markdown',
    },
  },

  kimi: {
    id: 'kimi',
    label: 'Kimi',
    origin: 'https://www.kimi.com',
    urlPattern: '^https://(www\\.)?kimi\\.com/',
    newChatUrl: 'https://www.kimi.com/',
    permission: 'https://www.kimi.com/*',
    // Whether a signed-in session is needed to get a reply at all.
    // Kimi renders a composer while signed out, but Send opens its login
    // modal and no chat turn begins. An account is required.
    login: 'required',
    // Conversation URLs were verified on the signed-in path.
    conversation: {
      pattern: '^https://(?:www\\.)?kimi\\.com/chat/([0-9a-zA-Z-]+)',
      urlTemplate: 'https://www.kimi.com/chat/{id}',
    },
    selectors: {
      // A Lexical editor (`data-lexical-editor="true"`, role="textbox"), same
      // family as ChatGPT's.
      composer: 'div.chat-input-editor[contenteditable="true"], div[contenteditable="true"]',
      loggedOut: '.next-sidebar-history-list__login, .not-login-icon',
      // Kimi gives it no aria-label, no role and no testid — it is a bare div
      // wrapping an SVG named "Send" — so the usual `button[aria-label*="Send"]`
      // shape finds nothing.
      send: '.send-button-container, button[aria-label*="Send" i]',
      // UNVERIFIED — no control matching "stop" has been observed yet.
      stop: '[class*="stop"], button[aria-label*="Stop" i]',
      message: '.segment-assistant',
      // Kimi renders its reasoning inside the reply segment, exactly like
      // Claude does: `.segment-assistant` innerText begins "Think\n<reasoning>"
      // and only then the answer. The reasoning is a `.markdown` inside
      // `.toolcall-content-text`; the answer is the `.markdown` that is not.
      // Verified live: raw innerText started with the reasoning, this returns
      // "Hello! How can I help you today?" alone.
      text: '.markdown:not(.toolcall-content-text .markdown)',
    },
  },

  grok: {
    id: 'grok',
    label: 'Grok',
    origin: 'https://grok.com',
    urlPattern: '^https://grok\\.com/',
    newChatUrl: 'https://grok.com/',
    permission: 'https://grok.com/*',
    // Whether a signed-in session is needed to get a reply at all.
    // No signed-out usage.
    login: 'required',
    // Verified live (signed in): conversations are /c/<uuid>.
    conversation: {
      pattern: '^https://grok\\.com/c/([0-9a-fA-F-]+)',
      urlTemplate: 'https://grok.com/c/{id}',
    },
    selectors: {
      // TipTap/ProseMirror, placeholder "Ask Grok anything".
      composer: 'div.tiptap.ProseMirror, div[contenteditable="true"]',
      // **"Submit", not "Send".** Verified live after typing: the control is
      // `data-testid="chat-submit"` with aria-label="Submit". A generic
      // `aria-label*="Send"` guess would have matched nothing here — as it
      // also would not on Perplexity.
      send: 'button[data-testid="chat-submit"], button[aria-label="Submit" i]',
      // UNVERIFIED — not yet observed mid-generation.
      stop: 'button[data-testid="chat-stop"], button[aria-label*="Stop" i]',
      // Grok is the only adapter here that labels its turns outright.
      // Verified live: one match per reply, and user turns carry
      // `data-testid="user-message"` so they cannot collide.
      message: '[data-testid="assistant-message"]',
    },
  },

  perplexity: {
    id: 'perplexity',
    label: 'Perplexity',
    origin: 'https://www.perplexity.ai',
    urlPattern: '^https://(www\\.)?perplexity\\.ai/',
    newChatUrl: 'https://www.perplexity.ai/',
    permission: 'https://www.perplexity.ai/*',
    // Whether a signed-in session is needed to get a reply at all.
    // No signed-out usage.
    login: 'required',
    // Verified live (signed in): a thread is /search/<id>.
    conversation: {
      pattern: '^https://(?:www\\.)?perplexity\\.ai/search/([0-9a-zA-Z-]+)',
      urlTemplate: 'https://www.perplexity.ai/search/{id}',
    },
    selectors: {
      composer: 'div[contenteditable="true"][data-lexical-editor="true"], div[contenteditable="true"], textarea',
      // "Submit" again, not "Send" — see Grok above.
      send: 'button[aria-label="Submit" i]',
      // UNVERIFIED — not yet observed mid-generation.
      stop: 'button[aria-label*="Stop" i]',
      // Verified live: one `.prose` per answer, and none of them sit inside a
      // user turn. Perplexity renders the answer body and its citations
      // separately, so this is the prose only.
      message: '.prose',
    },
  },
};

export const siteIds = () => Object.keys(SITES);
export const getSite = (id) => SITES[id] ?? null;

/**
 * The site's own conversation id, read out of the tab URL.
 *
 * Relay turns must land in the *same* conversation, not a fresh one each time,
 * or the peer loses the thread it is supposed to be continuing. Both transports
 * already know the tab's URL, so this is derived there rather than in an
 * injected page function.
 *
 * Returns null when there is no id to have — a logged-out ChatGPT stays on
 * `https://chatgpt.com/` and never gets one. That is a real state, not a
 * failure, and `resumeUrl` returning null is what tells the caller resume is
 * not available rather than silently starting a new chat.
 */
export function conversationIdFrom(siteId, url) {
  const site = SITES[siteId];
  if (!site?.conversation || typeof url !== 'string') return null;
  return new RegExp(site.conversation.pattern).exec(url)?.[1] ?? null;
}

/** URL that reopens a known conversation, or null if the site has no such concept. */
export function resumeUrl(siteId, conversationId) {
  const site = SITES[siteId];
  if (!site?.conversation || !conversationId) return null;
  return site.conversation.urlTemplate.replace('{id}', encodeURIComponent(conversationId));
}

/* ---------- page context (shared across sites) ---------- */

/**
 * Verify the page still looks the way the adapter expects.
 * A failed probe must be loud — a silently-wrong selector produces a relay
 * that stalls forever rather than reporting a broken adapter.
 */
export function pageProbe(sel) {
  const composer = document.querySelector(sel.composer);
  const loggedOut = Boolean(sel.loggedOut && document.querySelector(sel.loggedOut));
  return {
    ok: Boolean(composer) && !loggedOut,
    composer: Boolean(composer),
    send: Boolean(document.querySelector(sel.send)),
    loggedOut,
    generating: Boolean(document.querySelector(sel.generating ?? sel.stop)),
    messages: document.querySelectorAll(sel.message).length,
  };
}

/** Stable assistant-message baseline used when a Flow binds without sending. */
export function pageSnapshot(sel) {
  const messages = document.querySelectorAll(sel.message);
  const latest = messages[messages.length - 1] ?? null;
  const readReply = (el) => {
    if (!el) return '';
    if (!sel.text) return (el.innerText ?? '').trim();
    return [...el.querySelectorAll(sel.text)]
      .map((part) => (part.innerText ?? '').trim())
      .filter(Boolean)
      .join('\n\n');
  };
  return {
    count: messages.length,
    text: readReply(latest),
  };
}

/**
 * Hand the composer a file, and do not return until the site has really taken it.
 *
 * An `<input type=file>` cannot be filled by assigning to `.value`, but its
 * `.files` accepts a `FileList`, and `DataTransfer` is the only way to build
 * one. The input being hidden does not matter — React's `onChange` fires on a
 * dispatched `change` either way.
 *
 * **The wait is the whole point of this function.** Measured live at 28,491
 * characters: the file tile appears after **195ms** while the upload is still in
 * flight, and the send control stays disabled until **4,504ms**. So the tile
 * alone is not readiness — keying on it would fire the send at 200ms, into a
 * disabled button, and the message would arrive with no file attached while the
 * caller reported success. That is the failure this codebase keeps re-learning:
 * an action confirmed by dispatching it rather than by observing its effect.
 *
 * Both signals are required: the tile naming *this* file exists, and the send
 * control is enabled again. Matching the name matters — a tile left over from
 * an earlier attachment would otherwise pass for this one.
 */
export async function pageAttach(sel, file) {
  if (!sel.attach) return { ok: false, error: 'attach_unsupported' };
  const input = document.querySelector(sel.attach.input);
  if (!input) return { ok: false, error: 'attach_input_not_found' };

  // Clear anything already staged. A leftover tile would satisfy the name check
  // below on a retry, and would ride along on the message either way.
  for (const button of document.querySelectorAll(sel.attach.remove)) button.click();

  const staged = new File([file.text], file.name, { type: file.mime || 'text/plain' });
  const transfer = new DataTransfer();
  transfer.items.add(staged);
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));

  // Generous, and wall-clock rather than a count of polls: the upload is
  // server-side, it scales with the file, and Chrome clamps setTimeout in a
  // backgrounded tab to roughly one tick a second — which is the normal case
  // for a long unattended run, not the exception.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const tile = [...document.querySelectorAll(sel.attach.tile)]
      .some((el) => (el.textContent || '').includes(file.name));
    const send = document.querySelector(sel.send);
    const ready = send && !send.disabled && send.getAttribute('aria-disabled') !== 'true';
    if (tile && ready) return { ok: true, name: file.name, chars: file.text.length };
    await new Promise((r) => setTimeout(r, 250));
  }

  // Leave nothing staged. A half-uploaded file still rides along on whatever is
  // sent next, and the caller is about to fall back to sending the output as
  // text — which would then arrive twice.
  for (const button of document.querySelectorAll(sel.attach.remove)) button.click();
  return { ok: false, error: 'attach_timeout' };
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

  const messages = document.querySelectorAll(sel.message);
  // Count alone is not a stable baseline on virtualized chat UIs. ChatGPT can
  // reuse its final assistant node while replacing its text, leaving the
  // count unchanged even though a new response was generated. Preserve the
  // last reply's text as a second completion signal.
  //
  // Read it the same way pagePoll does — via `sel.text` when the site sets one
  // — or the baseline and the poll measure different strings for the same
  // message and every turn looks like it already changed.
  const readReply = (el) => {
    if (!el) return '';
    if (!sel.text) return (el.innerText ?? '').trim();
    return [...el.querySelectorAll(sel.text)]
      .map((part) => (part.innerText ?? '').trim())
      .filter(Boolean)
      .join('\n\n');
  };
  const before = {
    count: messages.length,
    text: readReply(messages[messages.length - 1]),
  };
  composer.focus();

  if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
    const proto =
      composer.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(composer, prompt);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    // Rich-text / contenteditable composer (ChatGPT Lexical & Claude ProseMirror)
    const range = document.createRange();
    range.selectNodeContents(composer);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);

    // Deprecated, but still the only call that emits the input events a
    // rich-text editor actually listens for.
    document.execCommand('insertText', false, prompt);

    // Only announce the input if execCommand did not already do it.
    //
    // execCommand emits its own input event, and an editor that acts on the
    // synthetic one too inserts the prompt **twice**. Kimi's Lexical build
    // does exactly that, and because the selection-replace above does not
    // clear its model either, every turn appended to the last — observed live
    // with the same prompt sitting in the composer three times over, never
    // sent. Firing this unconditionally was the cause.
    const afterExec = composer.innerText || composer.textContent || '';
    if (!afterExec.includes(prompt.slice(0, 10))) {
      composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
    }

    // execCommand is not reliable on Claude's ProseMirror — verified: it
    // silently leaves the composer empty, so the send control never renders
    // and the turn hangs until the timeout. A fallback is required.
    //
    // Build it with `textContent`, never `innerHTML`. `prompt` is the *other
    // peer's* output — untrusted model text — and parsing it as markup inside
    // a signed-in page is an injection path: a peer emitting
    // `<img src=x onerror=...>` would get live markup in an authenticated
    // session. `textContent` cannot be parsed as markup, and the resulting DOM
    // is identical for the text case.
    const currentText = composer.innerText || composer.textContent || '';
    if (!currentText.includes(prompt.slice(0, 10))) {
      const line = document.createElement('p');
      line.textContent = prompt;
      composer.replaceChildren(line);
      composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
    }
  }

  // The send control is rendered *in response to* the composer having text,
  // so it does not exist on the tick we finish typing — measured at roughly
  // 300ms on Claude. Querying immediately finds nothing and silently falls
  // through to the Enter fallback, which ProseMirror ignores because a
  // synthetic KeyboardEvent is not trusted. Net effect: nothing is ever sent.
  // So wait for the control to appear and become enabled.
  const deadline = Date.now() + 5000;
  // Wait for the editor to actually hold the prompt before going near send.
  //
  // On most sites this is implicit: the send control does not exist until the
  // composer has text, so polling for it waits for the editor by accident.
  // **Kimi's send button is always mounted**, so the poll below finds it on
  // the first tick and clicks it before Lexical has processed the insertion —
  // Kimi then submits its own (empty) model and nothing is sent, with no
  // error and no warning. Observed live: the prompt sat in the composer, the
  // click reported success, and the turn died on the timeout.
  const composerHas = () => {
    const text = composer.value ?? composer.innerText ?? composer.textContent ?? '';
    return text.includes(prompt.slice(0, 20));
  };
  while (Date.now() < deadline && !composerHas()) {
    await new Promise((r) => setTimeout(r, 50));
  }
  // The DOM having the text is not the same as the editor having it. Lexical
  // and friends keep their own model and reconcile asynchronously, and it is
  // the *model* that submit reads — which is why this cannot be waited on
  // precisely from here. A short settle is the honest fix; the alternative is
  // clicking into a race we cannot observe.
  await new Promise((r) => setTimeout(r, 300));

  let send = null;
  while (Date.now() < deadline) {
    send = document.querySelector(sel.send);
    if (send && !send.disabled && send.getAttribute('aria-disabled') !== 'true') break;
    send = null;
    await new Promise((r) => setTimeout(r, 100));
  }

  if (send) {
    // `send.click()` is not enough. Verified live on claude.ai: the button is
    // present, visible and enabled, `.click()` returns without error — and
    // nothing is sent. The composer keeps its text, the URL stays on /new, and
    // the relay reports a turn timeout minutes later with no clue why.
    //
    // Its handler is bound to pointer/mouse events, which `.click()` never
    // emits. Dispatching the full sequence works, and it works from *both*
    // transports — the extension cannot produce trusted input at all (that
    // needs chrome.debugger), so leaning on CDP's Input domain here would fix
    // the CDP leg and leave the extension leg silently broken.
    const r = send.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: r.x + r.width / 2,
      clientY: r.y + r.height / 2,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    };
    send.dispatchEvent(new PointerEvent('pointerover', { ...init, buttons: 0 }));
    send.dispatchEvent(new PointerEvent('pointerenter', { ...init, buttons: 0 }));
    send.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }));
    send.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }));
    send.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
    send.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    send.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));

    // Clicking send is not the same as the message being accepted.
    //
    // A site refuses an over-long message by leaving it in the composer and
    // showing its own error. Nothing about that is visible from here — the
    // click reported success, so the caller marks the turn sent and waits for a
    // reply that will never come. Flow has no turn timeout, so that is a silent
    // hang forever.
    //
    // Two independent signals, either of which proves the send landed:
    //   1. the composer no longer holds the prompt — every one of these sites
    //      clears it on a successful send;
    //   2. the transcript changed — a new message node, or the last one's text
    //      differing from the baseline captured above.
    //
    // Requiring *both* to be absent before declaring failure is what keeps a
    // site that someday stops clearing its composer from turning every good
    // turn into a false failure.
    //
    // **15 seconds, not 3.** Three was sized against ChatGPT and Claude, and it
    // reported a false `send_rejected` the first time Flow sent a setup prompt
    // to Gemini — the 5,011-character message had *already landed*, verified in
    // the transcript, while the caller was told it was refused. That is the
    // expensive direction: `send_rejected` makes Flow re-split and resend, so
    // the conversation gets the message twice and the run reports a failure
    // that did not happen.
    //
    // Two measurements set the number. On a live Gemini turn the composer
    // cleared 266ms after the click but the transcript did not change until
    // 6,780ms — already past the old window on its own. And every timer in
    // here is clamped: Chrome throttles `setTimeout` in a backgrounded tab to
    // roughly one tick a second, measured at 4 ticks in 3s against a requested
    // 50ms interval, so the old window bought about three samples rather than
    // thirty. A backgrounded tab is the normal case for a long unattended run,
    // not the exception.
    //
    // The cost of the larger window falls only on a genuine refusal, which is
    // rare, already an error path, and measured against turns that take
    // minutes.
    const sendDeadline = Date.now() + 15_000;
    const head = prompt.slice(0, 20);
    let landed = false;
    while (Date.now() < sendDeadline) {
      const composerText = composer.value ?? composer.innerText ?? composer.textContent ?? '';
      if (!composerText.includes(head)) { landed = true; break; }
      const now = document.querySelectorAll(sel.message);
      if (now.length !== before.count || readReply(now[now.length - 1]) !== before.text) {
        landed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!landed) {
      // Leave the tab clean. A refused message sitting in the composer would be
      // prepended to whatever is typed next — including AIDA's own retry, which
      // would then be the two messages concatenated.
      if (composer.value !== undefined) {
        const proto = composer.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(composer, '');
      } else {
        composer.replaceChildren();
      }
      composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      return { ok: false, error: 'send_rejected', before };
    }

    return { ok: true, before };
  }

  // Last resort. Untrusted key events are ignored by rich-text editors, so
  // treat reaching here as a probable failure rather than a success — the
  // `warning` below is the only signal that a turn may never have been sent.
  composer.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }),
  );
  return { ok: true, before, viaEnter: true, warning: 'send control never appeared' };
}

/**
 * Read progress.
 *
 * "Done" is the site no longer generating **and** the text having settled —
 * never text-stability alone, which fires during any mid-stream pause and
 * would hand back a truncated answer as if it were final.
 *
 * The generating signal is separate from `stop` because the two are not the
 * same claim. `stop` answers "what do I click to interrupt this"; generating
 * answers "is a reply still arriving". Sites are free to keep the stop control
 * mounted while idle — Claude does — and reading existence of the button as
 * generation then pins it true forever and every turn hits the turn timeout.
 * Sites that do this set `generating` explicitly; the rest fall back to `stop`,
 * which is right whenever the control is mounted only during generation.
 */
export function pagePoll(sel, before) {
  const messages = document.querySelectorAll(sel.message);
  const baseline = typeof before === 'number'
    ? { count: before, text: '' }
    : { count: before?.count ?? 0, text: before?.text ?? '' };
  const latest = messages[messages.length - 1] ?? null;
  // A message node is not always just the reply. With extended thinking on,
  // Claude renders the reasoning summary and the answer as two rows of one
  // grid inside the same `.font-claude-response`, so innerText returns the
  // summary (twice — the collapsed control repeats it) and only then the
  // answer. Relaying that hands the partner Claude's reasoning as if it were
  // the response.
  //
  // `sel.text` names the element holding the answer itself. When a site sets
  // one it is used exclusively: falling back to innerText here would quietly
  // reintroduce the summary the moment the selector stopped matching, and a
  // turn that times out is easier to diagnose than one that relays the wrong
  // half of the message.
  const readReply = (el) => {
    if (!el) return '';
    if (!sel.text) return (el.innerText ?? '').trim();
    return [...el.querySelectorAll(sel.text)]
      .map((part) => (part.innerText ?? '').trim())
      .filter(Boolean)
      .join('\n\n');
  };
  const text = readReply(latest);
  const started = messages.length > baseline.count || (Boolean(text) && text !== baseline.text);
  return {
    generating: Boolean(document.querySelector(sel.generating ?? sel.stop)),
    started,
    text: started ? text : '',
    // The caller promotes this to its next baseline only after the assistant
    // message has settled and been consumed.
    before: { count: messages.length, text },
  };
}

/**
 * Click the site's own stop control — a real hard stop, not a soft signal.
 *
 * Uses the same pointer sequence as `pageSubmit` rather than `.click()`, for
 * the same reason: these buttons bind pointer handlers, and `.click()` returns
 * successfully without doing anything. That failure mode matters more here —
 * a stop that silently does nothing while reporting `stopped: true` is worse
 * than one that errors, because stop is the control the safety model leans on.
 */
export function pageStop(sel) {
  const stop = document.querySelector(sel.stop);
  if (!stop) return { stopped: false };

  const r = stop.getBoundingClientRect();
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: r.x + r.width / 2,
    clientY: r.y + r.height / 2,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
  };
  stop.dispatchEvent(new PointerEvent('pointerover', { ...init, buttons: 0 }));
  stop.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }));
  stop.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }));
  stop.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
  stop.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
  stop.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));

  // The control going away is the only confirmation available; report whether
  // it actually did rather than assuming the click landed.
  return { stopped: true, controlGone: !document.querySelector(sel.stop) };
}
