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
      //
      // The current signed-in app uses neither. A reply is a unit holding a
      // screen-reader heading, `<h4 data-conversation-role="assistant">` -
      // "ChatGPT said:" - beside the answer, so the unit is the element with
      // that heading as a direct child. Measured 2026-10-05 on a live
      // conversation: both older selectors matched 0, this one matched every
      // reply. The unit's other handle was not taken: its
      // `data-content-search-unit-key` reads `fallback-turn-1:1:assistant`,
      // and a key ChatGPT calls a fallback is not one to build on.
      message:
        '[data-message-author-role="assistant"], [data-message-role="assistant"], div:has(> [data-conversation-role="assistant"])',
      // The new message row includes the accessibility attribution
      // "ChatGPT said:" in its innerText. Read only the answer body. `.markdown`
      // retains support for the established signed-in transcript, and
      // `data-markdown-text-style` is the answer body in the current one.
      text: '[data-assistant-markdown], .markdown, [data-markdown-text-style="assistant-message"]',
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
      /**
       * How ChatGPT refuses a message that is too long, and what to do about it.
       *
       * The limit is **server-side and contextual** - measured: 300,000
       * characters went through in a fresh conversation and 360,000 was refused
       * in a long one, and nothing on the page hints at it beforehand. The send
       * control stays enabled at 80,000 characters. So this cannot be predicted
       * by counting; it can only be reacted to.
       *
       * The refusal is not a toast. ChatGPT inserts a turn into the transcript
       * carrying this sentence - with `data-message-author-role="user"`, as
       * though you had said it - **and clears the composer**. Clearing is what
       * made it dangerous: `pageSubmit` reads an empty composer as "it went",
       * so a refused turn was reported as sent and the run waited for a reply
       * that was never coming.
       *
       * `retryAsPaste` is the way out, and it is ChatGPT's own: a large *paste*
       * becomes a file card, and a file is not subject to the message limit.
       * So the same text is offered again as a paste and goes as an attachment.
       */
      refusal: {
        phrase: 'too long, please submit something shorter',
        retryAsPaste: true,
        /**
         * Above this, go straight to a file and do not try the composer.
         *
         * **UTF-8 bytes, not characters.** It is what the site receives, and a
         * result is not always ASCII - a stack trace with box-drawing, a path
         * with CJK in it, a log with emoji all weigh more on the wire than
         * they measure in `length`.
         *
         * Measured on chatgpt.com: 153,600 and 204,800 characters were both
         * accepted as ordinary messages, and 286,914 was refused in the
         * browser with the send control disabled before any request went out.
         * The exact ceiling is not observable from here and is contextual
         * anyway - what is full is sometimes the conversation - so this is a
         * line drawn under the smallest refusal seen, not a discovered limit.
         * Being wrong low costs a file card; being wrong high costs the round
         * trip below.
         */
        pasteOverBytes: 256 * 1024,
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
  /**
   * The first match that is on screen, not the first one in the page.
   *
   * ChatGPT now keeps two composers mounted inside a conversation: the new-chat
   * one, under a `display: none` parent and **first** in the document, and the
   * one you see. `querySelector` took the hidden one, so Flow typed its prompt
   * where nobody could see it and found no Send button to press. The parent
   * carries no attribute to exclude it by, so no selector can tell the two
   * apart; only layout can. An element under `display: none` has no client
   * rects, and anything rendered has at least one, even at zero size.
   *
   * Declared in every page function that needs it, never shared: only a page
   * function's own source is injected.
   */
  const shown = (query) => [...document.querySelectorAll(query)].find((el) => el.getClientRects().length > 0) ?? null;
  const composer = shown(sel.composer);
  const loggedOut = Boolean(sel.loggedOut && document.querySelector(sel.loggedOut));
  return {
    ok: Boolean(composer) && !loggedOut,
    composer: Boolean(composer),
    send: Boolean(shown(sel.send)),
    loggedOut,
    generating: Boolean(sel.generating ? document.querySelector(sel.generating) : shown(sel.stop)),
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
  // The control on screen, not the first in the page - see pageProbe.
  const shown = (query) => [...document.querySelectorAll(query)].find((el) => el.getClientRects().length > 0) ?? null;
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
    const send = shown(sel.send);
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
  // The control on screen, not the first in the page - see pageProbe.
  const shown = (query) => [...document.querySelectorAll(query)].find((el) => el.getClientRects().length > 0) ?? null;
  /**
   * Send it as a file instead, which is how the site gets around its own limit.
   *
   * The three ways of arriving here are the same answer to the same question -
   * the message is more than this conversation will take as a message. Ahead of
   * time, because it is over the site's declared ceiling; at the composer,
   * because the send control renders disabled and stays that way; or after the
   * fact, because the site wrote its refusal into the transcript.
   *
   * A refusal is not always about *this* message: a 2,333-character result was
   * refused in a conversation with two turns in it, because what is full is the
   * conversation. ChatGPT only converts a paste above roughly ten thousand
   * characters, so for a small message there is no file card to be had this way
   * - hand it back as a plain refusal and let the caller attach a real file,
   * which it already knows how to do.
   */
  async function sendAsFile() {
    if (!sel.refusal?.retryAsPaste) {
      clearComposer();
      return { ok: false, error: 'send_rejected', before, refused: true };
    }
    const asFile = await pasteAsFile(sel, prompt);
    if (asFile.ok) return { ok: true, before, viaPaste: true };
    clearComposer();
    return { ok: false, error: 'send_rejected', before, refused: true, detail: asFile.error };
  }
  /** Turns the transcript attributes to the user - where a refusal is written. */
  const userTurns = () =>
    [...document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"], [data-user-message-bubble]')];
  /**
   * Press the send control the way a mouse does.
   *
   * `send.click()` is not enough. Verified live on claude.ai: the button is
   * present, visible and enabled, `.click()` returns without error - and
   * nothing is sent. The composer keeps its text, the URL stays on /new, and
   * the relay reports a turn timeout minutes later with no clue why. Verified
   * again on chatgpt.com, where a pasted file card sat staged beside an
   * enabled send button that `.click()` had already been called on.
   *
   * Its handler is bound to pointer/mouse events, which `.click()` never
   * emits. Dispatching the full sequence works, and it works from *both*
   * transports - the extension cannot produce trusted input at all (that needs
   * chrome.debugger), so leaning on CDP's Input domain here would fix the CDP
   * leg and leave the extension leg silently broken.
   */
  function pressSend(send) {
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
  }

  /**
   * Leave the tab clean.
   *
   * A refused message left in the composer is prepended to whatever is typed
   * next - including AIDA's own retry, which then arrives as the two messages
   * concatenated.
   */
  function clearComposer() {
    if (composer.value !== undefined) {
      const proto = composer.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(composer, '');
    } else {
      composer.replaceChildren();
    }
    composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  }


  /**
   * Did the site refuse the message rather than send it?
   *
   * Only asked where a site says how it refuses. The phrase is matched inside a
   * turn attributed to the *user*, because that is where ChatGPT puts it, and
   * only among turns that appeared after this submit - an older message quoting
   * the same sentence is somebody talking about the limit, not hitting it.
   *
   * Given a moment first: the turn is rendered after the request comes back, so
   * checking immediately finds nothing on a slow connection.
   */
  async function refusalTurn(sel, before) {
    const phrase = sel.refusal?.phrase;
    if (!phrase) return null;
    const said = userTurns;
    const deadline = Date.now() + 6000;
    for (;;) {
      const turns = said();
      if (turns.length > before.said) {
        const fresh = turns.slice(before.said);
        const hit = fresh.find((t) => (t.innerText || '').toLowerCase().includes(phrase.toLowerCase()));
        if (hit) return (hit.innerText || '').trim().slice(0, 200);
      }
      if (Date.now() > deadline) return null;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /**
   * Put the text in as a paste, so the site turns it into a file, and send that.
   *
   * The attribute is how AIDA's own content script knows to keep its hands off:
   * it cancels plain-text pastes to stop them becoming files, which is the exact
   * opposite of what is wanted here.
   *
   * `execCommand` is not usable for this. The conversion is bound to the paste
   * event, not to how much text the editor ends up holding - inserting the same
   * content produces no file at all, which is the whole reason this works.
   */
  async function pasteAsFile(sel, prompt) {
    const composer = shown(sel.composer);
    if (!composer) return { ok: false, error: 'composer_not_found' };
    /**
     * Is a card sitting in the composer, waiting to be sent?
     *
     * The remove button, not the card. A sent attachment renders as a card in
     * its own message, so `attach.tile` matches it in the transcript too -
     * waiting for that count to reach zero waits for something that never
     * happens, and reported a message that had gone through as
     * `paste_not_sent`. Only a staged card can be removed. Measured on
     * chatgpt.com: two sent cards and one staged gave three tiles and exactly
     * one remove button.
     */
    const staged = () => (sel.attach?.remove ? document.querySelectorAll(sel.attach.remove).length : 0);

    /**
     * Give up without leaving a card staged.
     *
     * A half-sent attachment rides along with whatever is sent next - and
     * what is sent next is the caller's fallback, which would then arrive
     * carrying the same content twice.
     */
    const unstage = (error) => {
      for (const button of document.querySelectorAll(sel.attach.remove)) button.click();
      clearComposer();
      return { ok: false, error };
    };

    composer.focus();
    const range = document.createRange();
    range.selectNodeContents(composer);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('delete');

    const data = new DataTransfer();
    data.setData('text/plain', prompt);
    document.documentElement.setAttribute('data-aida-paste', '1');
    try {
      composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    } finally {
      document.documentElement.removeAttribute('data-aida-paste');
    }

    // The upload is server-side, so the card takes a moment. Without the wait the
    // send below goes with an empty composer and no attachment.
    const deadline = Date.now() + 30000;
    while (staged() === 0) {
      if (Date.now() > deadline) {
        // Below the site's conversion threshold the paste is just text, and
        // leaving it in the composer would put it in front of whatever the
        // caller tries next.
        clearComposer();
        return { ok: false, error: 'paste_not_converted' };
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    // The card appearing is not the upload finishing.
    //
    // The tile renders as soon as the paste is accepted, while the bytes are
    // still going up, and the site keeps send disabled until they land.
    // Measured on chatgpt.com with the 286,914-character sample: the press
    // went out against a disabled button, `pasteAsFile` reported ok, and the
    // card sat staged in the composer with nothing sent - the same silent hang
    // this whole path exists to avoid, one step further along.
    let send = null;
    while (Date.now() < deadline) {
      const found = shown(sel.send);
      if (found && !found.disabled && found.getAttribute('aria-disabled') !== 'true') {
        send = found;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!send) return unstage('send_never_enabled_after_paste');

    pressSend(send);

    // And confirm it left, for the same reason the caller confirms a message
    // left: pressing send is not the site accepting it.
    //
    // The card leaving the composer, not a turn appearing. ChatGPT virtualizes
    // its transcript: sending this one unmounted the oldest turn in the same
    // frame, so the user-turn count went 3 -> 3 while the message was landing,
    // and a message that had gone through was reported as `paste_not_sent`.
    // Counting turns is the mistake this file already warns about further up.
    const gone = Date.now() + 15000;
    while (Date.now() < gone) {
      if (staged() === 0) return { ok: true };
      await new Promise((r) => setTimeout(r, 200));
    }
    return unstage('paste_not_sent');
  }

  /**
   * Does the editor hold this text?
   *
   * **Compared with the whitespace taken out of both sides**, because what a
   * rich-text editor reports is not the string that was put into it. Lexical
   * wraps every line in its own paragraph, and `innerText` puts a blank line
   * between block elements - so `1
  2
  3` goes in and `1

  2

  3` comes
   * back. Two differences at once: the line endings and the doubling.
   *
   * Comparing raw text therefore failed for **every multi-line prompt**, which is
   * nearly every result AIDA sends. Measured on a 2,333-character result: the
   * text was in the composer, `includes` said it was not. What followed was
   * silent - the wait for the editor burned the whole five-second budget, the
   * send control was declared missing, the untrusted-Enter fallback did nothing
   * because Lexical ignores synthetic key events, and `pageSubmit` returned
   * `ok: true` with a warning nobody reads. Nothing was sent and the run waited
   * for a reply forever.
   *
   * It also silently disabled the refusal check below: an editor that never
   * "holds" the prompt reads as an editor that has already cleared it, so a
   * message was reported as landed the instant it was typed.
   */
  const SIGNATURE_CHARS = 20;
  const squash = (text) => String(text ?? '').replace(/\s+/g, '');
  const signatureOf = (text) => squash(text).slice(0, SIGNATURE_CHARS);
  const holds = (text, signature) => (signature ? squash(text).includes(signature) : true);

  const composer = shown(sel.composer);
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
    // Only for spotting a refusal turn, which ChatGPT writes as though
    // *you* had said it. Counted before the submit so an older message
    // that happens to contain the same sentence is not mistaken for one.
    said: document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"], [data-user-message-bubble]').length,
  };

  /*
   * Past the site's ceiling, do not try the composer at all.
   *
   * Everything below can recover from a refusal, and did - but it costs a full
   * round trip to find out: type a quarter of a megabyte, wait five seconds for
   * a send control that is never going to enable, and only then paste. A size
   * that is known to be refused is known before any of that.
   *
   * **Bytes, not characters.** It is what the site receives, and a result is
   * not always ASCII.
   *
   * A shortcut, not a verdict: the checks below stay exactly as they were, for
   * everything under the line. The line cannot be exact, because the real limit
   * is contextual - a 2,333-character result was refused in a conversation that
   * was full - so being under it is not a promise that a message will be taken.
   */
  const ceiling = sel.refusal?.pasteOverBytes;
  if (ceiling && new TextEncoder().encode(prompt).length > ceiling) return sendAsFile();

  composer.focus();
  // Whitespace-insensitive, for the reason `holds` gives.
  const signature = signatureOf(prompt);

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
    if (!holds(afterExec, signature)) {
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
    if (!holds(currentText, signature)) {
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
    return holds(text, signature);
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

  /*
   * The control staying *disabled* is not the control being missing.
   *
   * ChatGPT refuses an over-long message in the browser, before any request:
   * the send button renders, and renders `aria-disabled="true"`, and stays
   * that way for as long as the text is in the composer. Measured with the
   * 286,914-character sample - the text was all there, the button was there,
   * and its aria-disabled never moved off true.
   *
   * The old loop could not tell that from a button that had not mounted yet,
   * so it fell through to the untrusted-Enter fallback - which Lexical
   * ignores - and returned `ok: true` with a warning nobody reads. Nothing was
   * sent and the run waited for a reply that was never coming. This is the
   * *client-side* refusal, and it is the one a large result actually hits; the
   * server-side refusal below is a different thing, about a conversation being
   * full rather than a message being big.
   */
  let send = null;
  let refusedInPage = false;
  while (Date.now() < deadline) {
    const found = shown(sel.send);
    if (found && !found.disabled && found.getAttribute('aria-disabled') !== 'true') {
      send = found;
      break;
    }
    // Only meaningful once the editor holds the prompt, which the wait above
    // has already established - an empty composer disables send too.
    if (found) refusedInPage = true;
    await new Promise((r) => setTimeout(r, 100));
  }

  if (!send && refusedInPage) return sendAsFile();

  if (send) {
    pressSend(send);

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
    //
    // **And it scales with the message.** The site holds the text in the
    // composer until the server accepts it, so the wait is an upload, and a
    // fixed number is a number that is right for one size. Measured on
    // chatgpt.com with a 204,800-character result: the composer kept every
    // character for **25.9 seconds** after the press, with the node still
    // mounted and the same one - then cleared, and the reply arrived. Fifteen
    // seconds reported that as `send_rejected`, twice, for a message that had
    // gone through and been answered.
    //
    // Worse than a false failure on its own: the branch below wipes the
    // composer on the way out, which means reaching in and clearing a message
    // the site is still uploading.
    //
    // A quarter of a millisecond per character is roughly four times slower
    // than what was measured, which is the direction to be wrong in - the cost
    // of waiting falls only on a genuine refusal, and a refusal at this size
    // is answered by the paste path anyway. Capped, because no message should
    // hold a turn for two minutes.
    const sendDeadline = Date.now() + Math.min(120_000, 15_000 + prompt.length / 4);
    const head = signature;
    let landed = false;
    while (Date.now() < sendDeadline) {
      const composerText = composer.value ?? composer.innerText ?? composer.textContent ?? '';
      if (!holds(composerText, head)) { landed = true; break; }
      const now = document.querySelectorAll(sel.message);
      if (now.length !== before.count || readReply(now[now.length - 1]) !== before.text) {
        landed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!landed) {
      clearComposer();
      return { ok: false, error: 'send_rejected', before };
    }

    /*
     * Landed is not the same as accepted.
     *
     * ChatGPT refuses an over-long message server-side, **clears the
     * composer**, and writes the refusal into the transcript as a turn
     * attributed to the user. Every signal above therefore says the message
     * went: the composer is empty and the transcript changed. It did not go,
     * and the run then waits for a reply that is never coming.
     */
    const refused = await refusalTurn(sel, before);
    if (refused) return sendAsFile();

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
  // The control on screen, not the first in the page - see pageProbe.
  const shown = (query) => [...document.querySelectorAll(query)].find((el) => el.getClientRects().length > 0) ?? null;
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
    generating: Boolean(sel.generating ? document.querySelector(sel.generating) : shown(sel.stop)),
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
  // The control on screen, not the first in the page - see pageProbe.
  const shown = (query) => [...document.querySelectorAll(query)].find((el) => el.getClientRects().length > 0) ?? null;
  const stop = shown(sel.stop);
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
  return { stopped: true, controlGone: !shown(sel.stop) };
}
