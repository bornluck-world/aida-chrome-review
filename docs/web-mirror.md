# Web Mirror: design, decisions and implementation prompt

Status: **designed, not built** (2026-10-08). This file holds the summary, the questions and answers that settled the design, and the full prompt for implementing it.

## Summary

Web Mirror shows a live copy of a browser tab running on **PC A** to a person on **PC B**, and carries out B's input on A.

| | Role |
|---|---|
| **PC A** | Chrome with AIDA's debug port. The agent injects a recorder into the selected tab **over CDP**. The recorder copies the DOM once the page has loaded, with scripts removed. It copies the CSS Chrome already has loaded, and after that sends only what changed, on a `requestAnimationFrame` tick gated to about 1 second. |
| **Agent :8787** | Relays snapshots and patches from A to B. Serves A's images and fonts from what A's Chrome already holds (`GET /web-mirror/tab-object`). Carries out B's input on A with Puppeteer-style CDP `Input` calls. Applies B's viewport size to A. |
| **PC B** | `/web-mirror`, behind the existing web-session login. Displays the copy in a sandboxed iframe where no scripts run, and forwards click, hover, scroll, keys, text and its viewport size. |

Live only: no recording, no replay timeline, and no LLM call per interaction. Video, audio, canvas and WebGL content are not copied.

### Settled decisions

1. **A is read over CDP, not by the extension.** The extension has host permissions for 8 chat sites only, by design. CDP needs no extra permissions and already uses the target ids the agent works with.
2. **DOM copy + CSS copy, no scripts.** Scripts, `on*` attributes and `javascript:` URLs are removed on A. B displays the copy in `<iframe sandbox="allow-same-origin">` without `allow-scripts`.
3. **Changes, not the whole page.** A `MutationObserver` marks what changed, and a 1-second `requestAnimationFrame` tick publishes a patch only when something changed. Node ids are stable. Every patch carries a generation and a sequence number. A full resync follows navigation, a missing patch or a reconnect.
4. **CSS is what Chrome already loaded.** Same-origin sheets and rules inserted at runtime are read from `cssRules`. Cross-origin sheets are read with CDP `CSS.getStyleSheetText`.
5. **Images and fonts come from A's Chrome.** `GET /web-mirror/tab-object` uses the tab's resource tree as an allowlist and `Page.getResourceContent` for the bytes. Every URL in the DOM and CSS is rewritten to this route. No nginx, and no blobs on B.
6. **B leads the viewport.** B's frame size in CSS pixels goes to A through `Emulation.setDeviceMetricsOverride`.
7. **Input works like Puppeteer.** B sends element id + offset within the element + generation, never its own x,y. The agent finds the element on A and calls CDP `Input`.
8. **Version 1 text input syncs on blur.** B types into its own copy of the field. The value goes to A when the field loses focus, or before any other action is forwarded. A **debounced per-keystroke sync** will be added later.

### Chosen without an explicit answer (change if wrong)

- `deviceScaleFactor: 1`. It's cheaper; images look blurrier on high-resolution screens.
- One viewer per tab. When a second viewer opens the same tab, the newest takes over.
- B leads scrolling. B scrolls itself and sends the position; A follows.
- Touch on B is turned into mouse input on A.

## Questions and answers

The design was settled in this order. Each answer is condensed.

### 1. Feedback on the first prompt (the extension reads A's DOM)

**Wrong facts:**
- The remote is `bornluck01/aida-chrome`, not `BL2ZteSolution`.
- The checkout is `<repo>`.
- There is no `AGENTS.md`; the conventions live in SUMMARIZE.md, PLAN.md and CHECKLIST.md.

The 18 integration files it named all exist, and its descriptions of them were accurate.

**Blockers:**
- The extension can't read arbitrary sites: `activeTab` access ends on navigation, and the project avoids `<all_urls>` on purpose.
- Nothing maps an extension tab id to a CDP target id.
- Input values would send password fields to B.

**Left open:** who leads the viewport, consent from A, scrolling from B, keyboard, frames and shadow DOM, and a person using A at the same time. The new WebSocket must reuse `admit()`, because upgrades bypass Express middleware. The prompt was too large for one pass.

### 2. "PC A CDP → mirror to PC B `/web-mirror`. Capture DOM, click, hover, scroll, touch. Inputs like Puppeteer. What's missing?"

Reading over CDP removes the permission and tab-mapping blockers. Two problems remain:
- **CSS:** a DOM without its styles shows unstyled.
- **Coordinates:** B's layout isn't pixel-identical, so input must be addressed by element id + offset.

Inputs missing from the list:
- right, middle, double and triple click; modifier+click;
- HTML5 drag-and-drop, which needs `setInterceptDrags` + `dispatchDragEvent`;
- the keyboard, including special keys and shortcuts;
- IME and paste (`insertText`);
- pinch and multi-touch;
- scrolling inside elements.

Not DOM at all: native `<select>` popups and pickers, file inputs, JS dialogs, new tabs, navigation, focus. rrweb was mentioned as an existing recorder that covers much of the capture side.

### 3. "`requestAnimationFrame` every 1 s; A detects changes → B; DOM copy; images copied; ignore video."

The approach works. Things to plan for:
- **rAF stops in hidden tabs.** This project measured 0 frames in 3 s. The anti-throttling flags are only set for headless launches. Fix: when `document.hidden`, the agent calls the in-page `tick()` once a second.
- **Security:** A's HTML on B's origin could run as B's AIDA session. Use a sandboxed iframe, strip scripts, rewrite URLs, and set a CSP.
- **CSS** must be copied, including rules from `insertRule`, adopted sheets and shadow styles.
- **What mutations miss:** input properties, scroll positions, `currentSrc`, shadow roots.
- **Images:** fetch through CDP (CORS blocks reading from the page); send each once; placeholder when missing.
- **Video, canvas and iframes:** placeholders of the same size.
- **Ordering:** sequence numbers, generations and resync.

### 4. "The stylesheet is loaded in Chrome — just pass the current stylesheet."

Agreed. Caveats:
- Cross-origin sheets throw on `cssRules`, so read them with CDP `CSS.getStyleSheetText`, and use the `styleSheetAdded`/`Removed`/`Changed` events to know when to resend.
- `url()` inside CSS still points at A's sites and needs rewriting, at least for icon fonts.
- Media queries depend on frame width, so B's frame must have A's viewport size.

### 5. "PC B will set the viewport for PC A. CSS is loaded; URLs mapped to blobs before passing through."

Viewport led by B:
- debounce resizes;
- clear the override on stop and on disconnect;
- choose a device scale factor;
- if B is a phone, set `mobile: true` and touch emulation;
- one leader per tab;
- the person at A sees the resize;
- still map input by element id.

Blobs:
- assets must arrive before the CSS that uses them;
- A should send ids, not URLs;
- rewriting CSS needs a parser, not a regex;
- the iframe needs `allow-same-origin`;
- the CSP must allow `blob:`;
- revoke blob URLs or memory grows.

### 6. "When B loads the page, images and fonts are in blob storage. Can DOM and CSS URLs be routed to them?"

A Service Worker on B could intercept requests and keep A's original URLs. But Service Workers need HTTPS, and the agent serves plain HTTP ([index.js:56](../agent/src/index.js#L56)), so that fails over Tailscale or the LAN. **Recommended instead: a route on the agent.** It works over HTTP, caches by URL, needs no blob cleanup, is protected by the existing session, and serves only captured content.

### 7. "Chrome on A already stores those objects. Can `GET /web-mirror/tab-object` route to them?"

Yes. `Page.getResourceTree` lists what the tab loaded and serves as the allowlist; `Page.getResourceContent` returns the bytes, with no new request and no cookies sent. Gaps:
- lazy images (placeholder until A loads them);
- only the `srcset` variant A chose is available (`currentSrc`);
- evicted bytes (fall back to `Network.loadNetworkResource`, only for URLs in the tree);
- `blob:` URLs (read them inside the page);
- `data:` URLs (pass through);
- cross-origin iframes (skip in version 1);
- navigation (the generation in the URL makes stale requests fail).

The URL rewrite is still required: absolute URLs ignore `<base>`.

### 8. "Need a proxy like nginx inside AIDA?"

No. It's one Express route on the existing agent, reading through the CDP connection it already holds, and `remoteGuard` already requires the session. Something in front (Caddy or `tailscale serve`) would only be needed for HTTPS, which only a Service Worker design needs.

### 9. "DOM + CSS only — with the current plan, what's still missing?"

**Version 1 must have:**
1. B's own default actions blocked and forwarded: links, checkboxes, `<details>`, typing, `<select>`.
2. Top-layer elements re-opened on B: modal `<dialog>`, popovers, fullscreen.
3. Shadow DOM rebuilt with `attachShadow()`; closed roots via CDP `pierce`.
4. Media features evaluated against B (dark mode, reduced motion, pointer) matched via `setEmulatedMedia`.
5. The doctype (quirks vs standards mode) and `<html>`/`<body>` attributes.
6. `FontFace`-API fonts and `element.animate()`.

**Survivable:**
- JS-driven motion at 1 fps.
- `url()` in less obvious places, with a CSP so misses fail instead of leaking.
- Placeholders for canvas, video, embeds and cross-origin iframes.
- Selection, caret and focus (focus sent as an attribute).
- Font differences.

**Not DOM:**
- browser UI (dialogs, pickers, file chooser, downloads);
- new tabs and navigation.

**Size:**
- compress the WebSocket and send the DOM before the CSS before the images;
- cap patch size, with a resync above the cap.

### 10. "Reconfirm: A copies the DOM (after load) and CSS without scripts, observes click/scroll/hover, updates on change. B only renders, and handles click, text input, hover, scroll and the viewport."

Confirmed, with one correction: A watches **changes**, not events. Input starts on B; A only reports what changed afterwards, and changes made by someone at A arrive the same way. Two gaps:
- **The delay:** a result shows on B up to 1 s later. Fix: an immediate tick after every action.
- **The input list:** hold and drag, right and double click, keys, `insertText`, `<select>`, and which side leads scrolling.

### 11. "These events act like CDP Puppeteer — still a gap?"

- **Gap 2 is mostly closed.** Puppeteer is a wrapper around CDP `Input`. What's left is what Puppeteer also handles separately: `<select>`, file inputs, dialogs, a key table, plus the network concerns (ordering, mouse-up never dropped, release on disconnect).
- **Gap 1 remains.** It comes from the way back: B only sees the result on A's next diff. Puppeteer has no viewer, so it never hits this. The after-action flush fixes it.

### 12. "Inputs are set after typing ends, on blur."

This works and removes the typing delay. Details:
- **How A gets the value:** focus, select all, then `Input.insertText`, so React and Vue see real input events.
- **Send before anything else:** the value goes before any other action, so Enter submits the typed text.
- **No overwriting:** B ignores incoming value patches for the field it has focused.
- **What waits until blur:** per-keystroke behaviour on A (suggestions, validation, counters).
- **Rich editors** are a known limit.

### 13. "Do this mode first; add a debounce delay later."

Settled: version 1 syncs on blur and before other actions. Debounced per-keystroke sync is future work.

## Open items

- Debounced per-keystroke text sync (after version 1).
- Rich editors (`contenteditable`) beyond plain text.
- Following new tabs and popups opened by a click.
- Cross-origin iframe contents (separate CDP targets).
- HTTPS (for example `tailscale serve`), only if a Service Worker design is wanted later.
- Whether someone sitting at A must consent to, or be locked out of, a mirror session.

## Implementation prompt

Implement **Web Mirror**: a live DOM copy of a tab on PC A, shown on PC B, with B's input executed on A.

Repository: `bornluck01/aida-chrome`, checkout at `<repo>`, branch `master`.
Read the current code and this file first. There is no AGENTS.md; the project's conventions are in
SUMMARIZE.md (decision entries; use the next free D-number), PLAN.md and CHECKLIST.md. Record the
feature there. Do not push or merge.

### Shape

- **PC A**: Chrome with AIDA's debug port (19222; see `agent/src/browser/tabs.js`, `cdp/cdp.mjs`).
  The agent injects a recorder into the selected tab **over CDP**. The extension is not involved:
  it has no host permissions beyond 8 chat sites, by design. Do not add any.
- **Agent :8787**: relays A → B, serves A's images and fonts, and executes B's input on A through CDP.
- **PC B**: `/web-mirror`, a page behind the existing web-session login. It only renders and
  forwards input. No page script from A ever runs on B.

Live only: no recording, no replay timeline, no LLM calls.

### A: capture (recorder injected via CDP)

- Inject with `Page.addScriptToEvaluateOnNewDocument` (future documents) and `Runtime.evaluate`
  (the current one), in an **isolated world**. Report through `Runtime.addBinding`.
- Take one full snapshot once the document has loaded. After that, a `MutationObserver` marks
  dirty nodes, and a `requestAnimationFrame` loop gated to about 1000 ms publishes a patch only
  when something changed. Do not serialize the whole page on every frame.
- While `document.hidden`, rAF does not run: this project measured 0 frames in 3 s. In that case
  the agent calls the same in-page `tick()` once a second via `Runtime.evaluate`.
- **After-action flush:** after the agent executes any input from B, it calls `tick()` immediately.
- Give nodes stable ids (`WeakMap` node → id) and send the id with every node. Every patch carries
  `generation` (a new document is a new generation) and `seq`. A missing patch, a navigation or a
  reconnect forces a full snapshot.
- Serialize: elements, text, attributes, the doctype, `<html>`/`<body>` attributes, and open shadow
  roots with their `adoptedStyleSheets`.
- Remove: `<script>`, `<noscript>`, `on*` attributes, `javascript:` URLs, `<iframe srcdoc>`.
- On every tick, also read what mutations miss:
  - `value`, `checked`, `selected`, `indeterminate`;
  - the scroll position of the window and of every scrolled element;
  - `img.currentSrc`;
  - the focused element, sent as a mirror-only attribute;
  - top-layer state: modal `<dialog>`, `:popover-open`.
- **Never serialize a password field's value.**
- Send same-size placeholders for `<canvas>`, `<video>` (with its `poster`), `<audio>`, `<embed>`,
  `<object>` and cross-origin `<iframe>`.

### CSS: what Chrome already has loaded

- Same-origin sheets and runtime-inserted rules (`insertRule`, CSS-in-JS): read
  `document.styleSheets[].cssRules`.
- Cross-origin sheets, whose `cssRules` throw: CDP `CSS.enable` + `CSS.getStyleSheetText`.
  Use `styleSheetAdded`/`Removed`/`Changed` to know when to resend. Send each sheet once.
- Fonts loaded through the `FontFace` API (`document.fonts`), not only `@font-face` rules.
- Rewrite every URL to the asset route below:
  - `src`, `srcset` (replaced by `currentSrc`), `<source>`, `poster`, `<svg> href`;
  - CSS `url()` anywhere it appears: `background`, `content`, `mask`, `border-image`, `cursor`,
    `list-style`, `image-set()`, `@font-face`, `@import`. Resolve each against its own sheet's URL.
- Leave `data:` URLs as they are. Read `blob:` URLs inside the page and send the bytes.

### Assets: `GET /web-mirror/tab-object?session=…&gen=…&url=…`

- Answer from what A's Chrome already holds: `Page.getResourceTree` is the **allowlist** and
  `Page.getResourceContent` supplies the bytes. A URL not in the tree gets 404; a wrong
  generation gets 410.
- If Chrome has dropped the bytes, use `Network.loadNetworkResource`, only for URLs already in
  the tree.
- Never fetch a URL B names. Send `Cache-Control: private`.
- An image not loaded yet (lazy loading) gets a placeholder; the next patch updates its `src`.
- An Express route on the existing agent; no separate proxy.

### B: `/web-mirror`

- Authenticated with the existing web session. Use a dedicated WebSocket path that reuses
  `ws/server.js`'s `admit()` exactly: origin check, cookie session, CSRF in the first frame.
  Upgrades bypass Express middleware, so `remoteGuard` does not protect them.
- `/bridge`, pairing and the bearer token stay local-only. Chat, Flow, Relay and session sync keep
  working.
- Render into `<iframe sandbox="allow-same-origin">` **without** `allow-scripts`. The parent page
  applies patches in place: never replace the whole document, and keep focus and scroll.
- CSP on `/web-mirror`: `default-src 'self'`, `img-src 'self' data:`, `font-src 'self' data:`,
  inline styles allowed.
- The parent page recreates what scripts would have done: `attachShadow()` for shadow roots,
  `showModal()`/`showPopover()` for the top layer.
- Capture-phase listeners on the iframe document call `preventDefault()` on B's own default
  actions (link navigation, checkbox and label toggles, `<details>`, `<select>` popups, form
  submit, drag) and forward them instead.
- Start/stop control, connection status, explicit action errors. Stop removes the injected script
  and its listeners, closes subscriptions, releases held input and clears the viewport override.

### Input: Puppeteer semantics over CDP `Input`

Every input carries `generation`, `seq`, the element id and the offset within the element. Never
send B's raw x,y. The agent resolves the element on A, scrolls it into view if needed, and
hit-tests with `elementFromPoint`; an obscured element gets an error. Then it dispatches.

| B | A |
|---|---|
| hover | `mouseMoved`, throttled to about 50 ms, latest position only |
| down / up | `mousePressed` / `mouseReleased`. B never sends "click", so nothing runs twice |
| hold, drag | pressed → moved → released |
| right click, double click | `button: 'right'`, `clickCount: 2` |
| keys (Enter, Tab, Backspace, Delete, arrows, Esc, PageUp/Down, Ctrl+key) | `dispatchKeyEvent` with Puppeteer's key table (`key`, `code`, `keyCode`, `text`) |
| `<select>` | set the value on A via `Runtime`, then fire `input`/`change` |
| file input | `DOM.setFileInputFiles` (`uploadFiles` exists in `cdp.mjs`) |
| JS dialogs | `Page.javascriptDialogOpening` → shown on B → `Page.handleJavaScriptDialog` |
| touch on B | translated to mouse |

- Inputs are applied in order and deduplicated by `seq`. **Mouse-up is never dropped** by the
  move throttle.
- Held buttons are released on disconnect, stop, navigation and timeout. An input naming a stale
  generation is rejected.

#### Text input (version 1: sync on blur)

- B types locally in its own copy of the field; that is not prevented.
- The value goes to A when the field loses focus, **and before any other action is forwarded**,
  so Enter submits the typed text, not an empty box.
- A sets it the way a person would: focus the element, select all, `Input.insertText(value)`.
  React and Vue controlled inputs and input masks then see real `input` events.
- While a field has focus on B, B ignores incoming value patches for it.
- Not in version 1:
  - per-keystroke sync, to be added later as a debounced send;
  - rich editors (`contenteditable` sends plain text only).

### Viewport and scroll

- **B is the viewport leader.** B's iframe size in CSS pixels → `Emulation.setDeviceMetricsOverride`
  on A, debounced to about 300 ms, with `deviceScaleFactor: 1`. Clear it with
  `clearDeviceMetricsOverride` on stop and on disconnect. One viewer per tab; the newest takes over.
- Match media features that are evaluated against B: `Emulation.setEmulatedMedia` for
  `prefers-color-scheme` and `prefers-reduced-motion`.
- **B leads scrolling.** B scrolls locally and sends element id + `scrollTop`/`scrollLeft`,
  throttled; the agent applies it on A. For about 500 ms afterwards, B ignores A's scroll patches
  for that element.

### Out of scope

- video, audio, canvas and WebGL content;
- cross-origin iframe contents;
- screen sharing and pixel-exact reproduction;
- per-keystroke text sync and rich-editor sync;
- following new tabs and popups (report them instead).

### Tests

Build a local fixture page containing:
- a hover menu, in a CSS version and a JS version;
- a button, a press-and-hold control and a draggable control;
- changing text;
- images: same-origin, cross-origin, lazy, `srcset`, and a CSS background;
- a cross-origin stylesheet;
- a text input, a `<select>`, a `<dialog>` and a popover.

Automated (`npm test` from the repo root; isolate HOME/USERPROFILE):
- snapshot, unchanged-state suppression, and patches for add, remove, move, text, attribute,
  value and image;
- `seq` ordering, stale generation rejected, resync after a missing patch, navigation and
  reconnect;
- script and `on*` stripping, password masking, URL rewriting (including CSS `url()`);
- `tab-object`: served from the tree, 404 outside it, 410 for an old generation, never fetches
  B's URL;
- hover, exactly-once click, hold/drag/release, release on disconnect;
- blur sync, and the value sent before Enter;
- viewport: B → A once, debounced, cleared on stop;
- auth: `/web-mirror` and its WebSocket refuse no session, wrong origin, missing CSRF, and a
  bearer token from a non-loopback peer.

Then verify the real paths, A → 8787 → B and B → 8787 → CDP, on the fixture with Chrome on the
debug port. Report automated results and manual browser checks separately.

Finish with: changed files, how to start and use it, test results and remaining limitations.
