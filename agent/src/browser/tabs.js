import {
  CdpSession,
  bringToFront,
  frameTargets,
  evaluateInFrame,
  findFrame,
} from '../../../cdp/cdp.mjs';
import { log } from '../logger.js';

/**
 * Open tabs, and what is on them, read over CDP.
 *
 * The extension can already do this with `chrome.tabs` and
 * `chrome.scripting`, and did. What that route cannot do is read a page AIDA
 * has no host permission for: the manifest lists eight chat sites, and
 * `activeTab` covers the foreground tab on a click and nothing else. So the
 * multi-tab picker could *list* every tab and then fail to read most of them,
 * and extending it meant adding host permissions — one per site, or the
 * `<all_urls>` grant that would cover everything at once and is the broadest
 * thing an extension can hold.
 *
 * CDP needs no grant at all. Chrome is already started with a debug port for
 * Flow and the relay, and the port is loopback-only. It also answers a
 * question `chrome.tabs` cannot: **tabs in another browser instance**, since
 * an extension only ever sees its own.
 *
 * The cost, stated plainly: this only works while Chrome is running with a
 * debug port. A browser started without one has no tabs to offer here, and the
 * panel says so rather than silently attaching nothing.
 */

const DEFAULT_PORT = 19222;
const CONNECT_TIMEOUT_MS = 3_000;
/**
 * How long one tab gets to say whether it is in front.
 *
 * The focus probe asks every open tab, all at once, and waits for all of them.
 * With no bound of its own each call inherited the transport's twenty seconds,
 * so one frozen renderer — a tab blocked on an `alert`, a discarded tab, a page
 * mid-crash — held Page and Tabs for twenty seconds while every other tab had
 * answered in milliseconds. A tab that has not answered in this long is not
 * the one anybody is looking at.
 */
const PROBE_TIMEOUT_MS = 1_500;

const noop = () => {};

/** A tab as a person would name it in a status line. */
const nameOf = (t) => (t?.title || t?.url || t?.targetId || 'a tab').slice(0, 60);

/**
 * Pages only, and only pages a person would call a tab.
 *
 * A service worker is not a tab. Neither is a DevTools window. And — measured
 * the hard way — **neither is AIDA's own side panel**: it is a `page` target
 * like any other, and it has focus at the exact moment the Page button is
 * clicked, so "read the tab in front" read the panel and attached its own UI
 * text to the composer.
 *
 * `chrome://` goes too. Settings and the new-tab page carry nothing worth
 * attaching and cannot be evaluated in reliably, so listing them offers a
 * choice that fails.
 */
const SKIP = /^(devtools|chrome-extension|chrome|about|view-source):/i;
const isTab = (t) => t.type === 'page' && !SKIP.test(t.url ?? '');

/**
 * Anything in the tab strip, for counting what would be left after a close
 * (D261). Wider than `isTab`: a new-tab page or `about:blank` offers nothing
 * to attach, but it is a tab, and it keeps the browser open. DevTools and an
 * extension's own pages — the side panel among them — are not.
 */
const NOT_A_STRIP_TAB = /^(devtools|chrome-extension):/i;
const inStrip = (t) => t.type === 'page' && !NOT_A_STRIP_TAB.test(t.url ?? '');

/** What a browser left with no tabs is given, so it stays open (D261). */
export const KEEP_OPEN_URL = 'chrome://newtab/';

async function connect(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`CDP ${port} unavailable`);
  return CdpSession.connect((await res.json()).webSocketDebuggerUrl);
}

/**
 * Race `work` against a deadline that rejects with `onLate()`, and clear the
 * deadline however the race ends. A bare `setTimeout` in a `Promise.race` is
 * left running after the work wins: every pick or shot left a fifty-second
 * timer behind, which also held a test file open past its limit.
 */
async function withDeadline(work, ms, onLate) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(onLate()), ms); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Which tab the user is actually looking at.
 *
 * `Target.getTargets` has no "active" field — that was the first thing tried,
 * and `attached` means a debugger is attached, not that anyone is looking. So
 * each page is asked directly. `document.hasFocus()` is the frontmost window's
 * answer and `visibilityState` is per window, so a two-window browser has one
 * focused tab and several visible ones. Focused wins; visible is the fallback.
 *
 * One `Runtime.evaluate` per open tab, which is why this is called when the
 * answer is needed and never on a timer.
 */
async function activity(session, targets, { onStep = noop, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const out = new Map();
  const bounded = { timeoutMs };
  let answered = 0;
  onStep(`Asking ${targets.length} tab${targets.length === 1 ? '' : 's'} which one is in front…`);
  await Promise.all(targets.map(async (t) => {
    let sessionId = null;
    try {
      ({ sessionId } = await session.send('Target.attachToTarget', {
        targetId: t.targetId,
        flatten: true,
      }, undefined, bounded));
      const { result } = await session.send('Runtime.evaluate', {
        expression: '({ visible: document.visibilityState === "visible", focused: document.hasFocus() })',
        returnByValue: true,
      }, sessionId, bounded);
      out.set(t.targetId, result.value ?? {});
      answered += 1;
      onStep(`${answered}/${targets.length} answered — ${nameOf(t)}`);
    } catch {
      // A tab that will not answer is not an error: it may be a crashed
      // renderer or an error page, and it still belongs in the list.
      out.set(t.targetId, {});
      onStep(`No answer from ${nameOf(t)} — skipped`);
    } finally {
      if (sessionId) await session.send('Target.detachFromTarget', { sessionId }, undefined, bounded).catch(() => {});
    }
  }));
  return out;
}

/**
 * The tab the browser says was last in front, among several that could be.
 *
 * Only a tie-breaker. `document.hasFocus()` is false on every page while AIDA's
 * own panel holds focus — which is exactly when its buttons are clicked — so
 * with two windows open there are two visible candidates and nothing on the
 * CDP side to choose between them. The extension can ask Chrome which tab was
 * active in the last-focused window, and sends that as `hint`; it is matched by
 * URL, then title, because a CDP target id and a `chrome.tabs` id are different
 * numbering schemes for the same tab.
 */
function byHint(candidates, hint) {
  if (!hint?.url) return null;
  const sameUrl = candidates.filter((t) => t.url === hint.url);
  if (sameUrl.length === 1) return sameUrl[0];
  if (sameUrl.length > 1) return sameUrl.find((t) => t.title === hint.title) ?? sameUrl[0];
  return null;
}

/**
 * Read a page's text, and whatever the user has selected in it.
 *
 * The selection is for the MCP `get_page_content` tool, which used to ask the
 * extension over the bridge and showed it; the panel's Page button reads
 * identity only and never sees it.
 *
 * Deliberately plain text and not the DOM: this is going into a prompt, and
 * markup is tokens spent on angle brackets. `innerText` follows what is
 * actually rendered, which is what a person means by "this page".
 */
const READ_PAGE = `(() => {
  const text = (document.body?.innerText ?? '').replace(/\\n{3,}/g, '\\n\\n').trim();
  const selection = String(window.getSelection?.() ?? '').trim().slice(0, 40000);
  return { title: document.title, url: location.href, text: text.slice(0, 40000), chars: text.length, selection };
})()`;

/** How long the page waits for a click before giving up and cleaning itself up. */
const PICK_TIMEOUT_MS = 45_000;
/** The same patience the element picker gets: this waits on a person too. */
const SHOT_TIMEOUT_MS = 45_000;

/**
 * Let the user point at an element, and leave a mark on it.
 *
 * The mark is the point. A generated CSS path — `div > div:nth-child(3) > span`
 * — is a guess that survives until the page re-renders, and the pages worth
 * pointing at are the ones that re-render. Stamping `data-aida-selector="3"`
 * makes the reference **true by construction**: the attribute is what the
 * selector matches, so it cannot match the wrong element and cannot match two.
 *
 * The index is preserved. Picking the same element twice returns the number it
 * already has rather than minting a second one, and a new number is the floor
 * the agent hands in — one above the highest mark in **any** frame of the page,
 * because a frame cannot see the others' ([D203](../../../SUMMARIZE.md#d203)).
 * So `3` means the same element for as long as the page lives, and the model
 * can be told about it once.
 *
 * **One copy of this runs in each frame**, since events do not cross a frame
 * boundary and the frame under the pointer has to be the frame that draws. The
 * hint chip is the only part confined to the top frame.
 *
 * Everything the overlay adds is removed before this resolves: the box, the
 * hint where there is one, five capturing listeners and a timer. The one thing
 * deliberately left behind is the attribute.
 *
 * No backslashes anywhere in here: it travels as a JSON string through
 * `Runtime.evaluate`, and a regex would be one escaping layer away from a
 * syntax error inside the page rather than here. **And no backticks**, for a
 * sharper version of the same reason: the script is one template literal, so
 * one would end the string and the rest of this file would be parsed as code.
 */
/**
 * Find a picked element again, show it, and make sure it still carries its mark.
 *
 * The mark first, because it is exact. When it is gone — the page re-rendered
 * and the framework rebuilt the node without an attribute it never put there —
 * the clues the pick recorded are what find it: its tag, the structural path,
 * the attributes a framework tends to keep, and the start of its text. A
 * candidate must match the tag and score at least four across the rest, so a
 * page that now holds a different `button` in the same place is not mistaken
 * for the one that was picked. Found that way, it is stamped with its old
 * number again, unless something else has taken that number since.
 *
 * Returns `{ found: false }` rather than throwing: "that element is not on this
 * page any more" is an answer, and the panel's answer to it is removing the tag.
 *
 * Built by a function so the clues travel as JSON, and — like the other two
 * scripts — with **no backslashes** in the template.
 */
const RESELECT = (args) => `((args) => {
  const KEY = 'data-aida-selector';
  const WS = new RegExp('[' + String.fromCharCode(9, 10, 11, 12, 13, 32) + ']+', 'g');
  const flat = (s) => String(s || '').replace(WS, ' ').trim();
  const ELLIPSIS = String.fromCharCode(8230);
  const clue = (s) => flat(s).split(ELLIPSIS)[0];

  let el = document.querySelector('[' + KEY + '="' + args.index + '"]');
  let how = el ? 'mark' : null;

  if (!el) {
    const tag = String(args.describes || '').split('#')[0].split('.')[0].toLowerCase();
    const attrs = args.attrs || {};
    const text = clue(args.text);
    const pool = new Set();
    const add = (list) => { for (const node of list) { if (pool.size < 4000) pool.add(node); } };
    try { if (args.path) add(document.querySelectorAll(args.path)); } catch (e) { /* a path from another layout */ }
    if (tag) { try { add(document.getElementsByTagName(tag)); } catch (e) { /* not a tag name */ } }

    let best = null;
    let bestScore = 0;
    pool.forEach((node) => {
      if (tag && node.tagName.toLowerCase() !== tag) return;
      let score = 0;
      try { if (args.path && node.matches(args.path)) score += 2; } catch (e) { /* ignore */ }
      Object.keys(attrs).forEach((key) => {
        const value = node.getAttribute(key);
        if (value && clue(value).slice(0, 79) === clue(attrs[key]).slice(0, 79)) score += 2;
      });
      if (text && flat(node.textContent).startsWith(text)) score += 3;
      if (score > bestScore) { best = node; bestScore = score; }
    });

    if (best && bestScore >= 4) {
      el = best;
      how = 'fingerprint';
      // Its old number if that is still free; the next one if another element
      // has taken it since, so the reference is never shared by two elements.
      if (!document.querySelector('[' + KEY + '="' + args.index + '"]')) {
        el.setAttribute(KEY, String(args.index));
      } else {
        const used = Array.from(document.querySelectorAll('[' + KEY + ']'))
          .map((n) => Number(n.getAttribute(KEY)))
          .filter((n) => Number.isInteger(n) && n > 0);
        el.setAttribute(KEY, String(Math.max.apply(null, used) + 1));
      }
    }
  }

  if (!el) return { found: false, url: location.href, title: document.title };

  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  const was = el.style.outline;
  const wasOffset = el.style.outlineOffset;
  el.style.outline = '2px solid #f0a45a';
  el.style.outlineOffset = '2px';
  setTimeout(() => { el.style.outline = was; el.style.outlineOffset = wasOffset; }, 1600);

  const index = Number(el.getAttribute(KEY));
  return {
    found: true,
    how: how,
    index: index,
    selector: '[' + KEY + '="' + index + '"]',
    url: location.href,
    title: document.title,
  };
})(${JSON.stringify(args)})`;

/**
 * Let the user drag a rectangle, and hand back the box in CSS pixels.
 *
 * A sibling of `PICK_ELEMENT` and the same shape of thing: an overlay, a
 * promise, and one global so a second call replaces the first rather than
 * stacking two of them. Also **no backslashes** — this string is one escaping
 * layer away from being a syntax error inside somebody else's page, and the
 * test that pins that applies here for the same reason.
 *
 * The box is returned, not the picture. Capturing is CDP's job and it does it
 * from outside the page, so nothing the page can do affects what comes out —
 * a page that draws over the overlay cannot forge the result.
 *
 * `devicePixelRatio` rides along because `Page.captureScreenshot` clips in CSS
 * pixels but the browser may hand back a bitmap at a different scale, and the
 * caller needs both numbers to say what it actually captured.
 */
const DRAG_RECT = `(() => {
  const MINE = 'data-aida-shot';
  if (window.__aidaShotCancel) window.__aidaShotCancel('restarted');

  return new Promise((resolve) => {
    const veil = document.createElement('div');
    veil.setAttribute(MINE, '');
    veil.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(16,16,16,0.22)';
    const box = document.createElement('div');
    box.setAttribute(MINE, '');
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;display:none;border:2px solid #f0a45a;background:rgba(240,164,90,0.12)';
    const hint = document.createElement('div');
    hint.setAttribute(MINE, '');
    hint.textContent = 'AIDA — drag a box to capture. Esc to cancel.';
    hint.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;left:12px;bottom:12px;padding:6px 10px;border-radius:4px;background:rgba(16,16,16,0.92);color:#fff;font:12px/1.4 system-ui,sans-serif';
    document.documentElement.append(veil, box, hint);

    let from = null;
    let timer = null;
    let finished = false;

    const draw = (a, b) => {
      const left = Math.min(a.x, b.x);
      const top = Math.min(a.y, b.y);
      box.style.left = left + 'px';
      box.style.top = top + 'px';
      box.style.width = Math.abs(a.x - b.x) + 'px';
      box.style.height = Math.abs(a.y - b.y) + 'px';
      box.style.display = 'block';
    };

    const done = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('keydown', onKey, true);
      veil.remove();
      box.remove();
      hint.remove();
      delete window.__aidaShotCancel;
      resolve(value);
    };

    const onDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      from = { x: e.clientX, y: e.clientY };
      draw(from, from);
    };
    const onMove = (e) => {
      if (from) draw(from, { x: e.clientX, y: e.clientY });
    };
    const onUp = (e) => {
      if (!from) return;
      e.preventDefault();
      e.stopPropagation();
      const to = { x: e.clientX, y: e.clientY };
      const rect = {
        x: Math.min(from.x, to.x),
        y: Math.min(from.y, to.y),
        width: Math.abs(from.x - to.x),
        height: Math.abs(from.y - to.y),
      };
      // A click rather than a drag is "none of it", the same answer Escape
      // gives. Capturing a 2px box would be a picture of nothing that still
      // costs a turn to look at.
      if (rect.width < 8 || rect.height < 8) return done({ cancelled: 'too_small' });
      done({ rect: rect, ratio: window.devicePixelRatio || 1 });
    };
    const onKey = (e) => {
      if (e.key === 'Escape') done({ cancelled: 'escape' });
    };

    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('keydown', onKey, true);
    window.__aidaShotCancel = (why) => done({ cancelled: why || 'restarted' });
    timer = setTimeout(() => done({ cancelled: 'timeout' }), ${SHOT_TIMEOUT_MS});
  });
})()`;

const PICK_ELEMENT = (args) => `((args) => {
  const KEY = 'data-aida-selector';
  const MINE = 'data-aida-picker';
  // A second pick replaces the first rather than stacking two overlays.
  if (window.__aidaPickCancel) window.__aidaPickCancel('restarted');

  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.setAttribute(MINE, '');
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;display:none;border:2px solid #f0a45a;background:rgba(240,164,90,0.14);border-radius:2px';
    const hint = document.createElement('div');
    hint.setAttribute(MINE, '');
    hint.textContent = 'AIDA — click an element to mark it. Esc to cancel.';
    hint.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;left:12px;bottom:12px;padding:6px 10px;border-radius:4px;background:rgba(16,16,16,0.92);color:#fff;font:12px/1.4 system-ui,sans-serif';
    // The box goes in every document that listens; the label only in the one a
    // person reads. This script runs in each frame of the page separately —
    // events do not cross a frame boundary, so the frame under the pointer has
    // to be the frame that draws — and a label per frame would stack four
    // copies of the same sentence down the left of the window.
    document.documentElement.append(box);
    if (window === window.top) document.documentElement.append(hint);

    let hovered = null;
    let timer = null;
    let finished = false;

    const under = (e) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      return el && !el.hasAttribute(MINE) ? el : null;
    };
    const draw = (el) => {
      if (!el) { box.style.display = 'none'; return; }
      const r = el.getBoundingClientRect();
      box.style.display = 'block';
      box.style.left = r.left + 'px';
      box.style.top = r.top + 'px';
      box.style.width = r.width + 'px';
      box.style.height = r.height + 'px';
    };

    // Whitespace as a character class of the actual characters, because this
    // script carries no backslashes and a regex literal would need one.
    const WS = new RegExp('[' + String.fromCharCode(9, 10, 11, 12, 13, 32) + ']+', 'g');
    const flat = (s) => String(s || '').replace(WS, ' ').trim();
    const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

    /** Tag, id and up to three classes — what the element *is*. */
    const describe = (el) => {
      const named = el.id ? '#' + el.id : '';
      const classes = Array.prototype.slice.call(el.classList, 0, 3)
        .map((c) => '.' + c)
        .join('');
      return el.tagName.toLowerCase() + named + classes;
    };

    /**
     * A structural path, as the second way to find this element.
     *
     * Stops at the first id, which is both shorter and more stable than
     * continuing to the body, and gives up after six levels — a path longer
     * than that is describing the page's layout rather than the element.
     */
    const pathOf = (start) => {
      const parts = [];
      let node = start;
      while (node && node.nodeType === 1 && parts.length < 6) {
        if (node.id) { parts.unshift(node.tagName.toLowerCase() + '#' + node.id); break; }
        if (node === document.body) { parts.unshift('body'); break; }
        let part = node.tagName.toLowerCase();
        const parent = node.parentElement;
        if (parent) {
          const same = Array.prototype.filter.call(parent.children, (c) => c.tagName === node.tagName);
          if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
        }
        parts.unshift(part);
        node = parent;
      }
      return parts.join(' > ');
    };

    /** Attributes a framework is likely to keep across a re-render. */
    const STABLE = ['id', 'name', 'role', 'type', 'href', 'alt', 'title', 'placeholder', 'aria-label', 'data-testid'];
    const attrsOf = (el) => {
      const out = {};
      STABLE.forEach((key) => {
        const value = el.getAttribute(key);
        if (value) out[key] = cut(flat(value), 80);
      });
      return out;
    };

    const mark = (el) => {
      let index = Number(el.getAttribute(KEY));
      if (!Number.isInteger(index) || index < 1) {
        const used = Array.from(document.querySelectorAll('[' + KEY + ']'))
          .map((n) => Number(n.getAttribute(KEY)))
          .filter((n) => Number.isInteger(n) && n > 0);
        // The floor is handed in, because this document cannot see the others.
        // A cross-origin frame has no way to read the marks in the top
        // document, so two frames left to work it out alone would both mint the
        // same number and one number would name two different elements. The
        // agent is the only party that can see every frame, so it does the
        // counting; reuse-before-mint above is untouched.
        //
        // No backtick in this comment, and none anywhere else in here: the
        // whole script is a template literal, so one would end the string and
        // the rest of the file would be parsed as JavaScript.
        used.push(Number(args.nextIndex) - 1 || 0);
        index = Math.max.apply(null, used) + 1;
        el.setAttribute(KEY, String(index));
      }
      return {
        index,
        selector: '[' + KEY + '="' + index + '"]',
        describes: describe(el),
        // Everything below is how to find this element again once the mark is
        // gone — a framework that rebuilds the node drops any attribute it did
        // not put there, and the pages worth pointing at rebuild nodes.
        path: pathOf(el),
        text: cut(flat(el.textContent), 80),
        attrs: attrsOf(el),
      };
    };

    const done = (out) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mousedown', swallow, true);
      window.removeEventListener('mouseup', swallow, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKey, true);
      box.remove();
      hint.remove();
      delete window.__aidaPickCancel;
      resolve(Object.assign({ url: location.href, title: document.title }, out));
    };

    // Capture, and stop it dead: the click is AIDA's, not the page's, and a
    // link that navigates mid-pick takes the mark with it.
    const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const onMove = (e) => { hovered = under(e); draw(hovered); };
    const onClick = (e) => {
      swallow(e);
      const el = under(e) || hovered;
      done(el ? { picked: mark(el) } : { cancelled: 'nothing' });
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      swallow(e);
      done({ cancelled: 'escape' });
    };

    window.__aidaPickCancel = (why) => done({ cancelled: why });
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mousedown', swallow, true);
    window.addEventListener('mouseup', swallow, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
    timer = setTimeout(() => done({ cancelled: 'timeout' }), ${PICK_TIMEOUT_MS});
  });
})(${JSON.stringify(args)})`;

/**
 * What one frame holds, asked before the picker goes into it.
 *
 * Two answers in one round trip, because both are needed per frame and the
 * round trip is the cost:
 *
 *   - the marks already in this document, so the agent can hand every frame the
 *     same floor for a new one;
 *   - how big the frame is, so a frame nobody could point at is never injected
 *     into. Measured: a 1×1 tracking iframe reports `clientWidth` **0**, and
 *     an ad-heavy page carries a dozen of them. Deciding here rather than in
 *     the page matters — a page script that decided would have to answer
 *     "not me", and the first answer of any kind ends the pick for every other
 *     frame.
 */
const FRAME_STATE = `(() => ({
  marks: Array.from(document.querySelectorAll('[data-aida-selector]'))
    .map((n) => Number(n.getAttribute('data-aida-selector')))
    .filter((n) => Number.isInteger(n) && n > 0),
  width: document.documentElement ? document.documentElement.clientWidth : 0,
  height: document.documentElement ? document.documentElement.clientHeight : 0,
}))()`;

/** Below this, in either direction, no pointer will ever be inside the frame. */
const FRAME_MIN_PX = 8;

/**
 * The scripts this module injects, exported so a test can parse them.
 *
 * Reading the file instead would test the *template* rather than the string
 * that is sent — and an interpolation typo is invisible in the template. One
 * shipped `${SHOT_TIMEOUT_MS}` as literal text and came back as a syntax error
 * from inside somebody else's page.
 */
export const SCRIPTS = { PICK_ELEMENT, DRAG_RECT, RESELECT, FRAME_STATE };

/**
 * The first of several promises to succeed; rejected only if every one fails.
 *
 * `Promise.any` with the first rejection as the reason rather than an
 * `AggregateError`, so a pick where every page refused the overlay reports the
 * same named failure one page refusing it always did.
 */
function firstAnswer(promises) {
  return new Promise((resolve, reject) => {
    let failed = 0;
    let firstError = null;
    for (const p of promises) {
      p.then(resolve, (err) => {
        firstError ??= err;
        failed += 1;
        if (failed === promises.length) reject(firstError);
      });
    }
    if (promises.length === 0) reject(fail('no_tab', 'No tab to pick from.'));
  });
}

export function createBrowserTabs(config, { connect: connectFn = connect } = {}) {
  const portFor = (port) => Number(port) || config.relay?.port || DEFAULT_PORT;

  /**
   * Which tab a request means: the named one, else the one in front.
   *
   * A named id was already chosen in the Tabs picker and must not be
   * second-guessed by a focus check. With no id this is "the page I am looking
   * at" — and note that *nothing* reports `focused` while AIDA's own panel has
   * it, which is why `visible` is a real fallback and not a formality.
   */
  async function resolve(session, tabs, id, { hint = null, onStep = noop } = {}) {
    if (id) {
      const named = tabs.find((t) => t.targetId === id);
      if (!named) throw fail('no_tab', `That tab is no longer open (${id}).`);
      onStep(`Using the tab you chose: ${nameOf(named)}`);
      return named;
    }
    const seen = await activity(session, tabs, { onStep });
    const focused = tabs.filter((t) => seen.get(t.targetId)?.focused);
    const visible = tabs.filter((t) => seen.get(t.targetId)?.visible);
    if (focused.length === 1) {
      onStep(`In front: ${nameOf(focused[0])}`);
      return focused[0];
    }
    if (focused.length === 0 && visible.length === 1) {
      onStep(`Visible: ${nameOf(visible[0])}`);
      return visible[0];
    }
    // Several could be it, or none says so. The last-focused tab decides, and
    // the line says that it was a tie-break rather than a reading.
    const candidates = focused.length ? focused : visible.length ? visible : tabs;
    if (candidates.length === 1) {
      onStep(`Only one tab: ${nameOf(candidates[0])}`);
      return candidates[0];
    }
    const last = byHint(candidates, hint);
    if (last) {
      onStep(`${candidates.length} tabs could be it — using the last focused: ${nameOf(last)}`);
      return last;
    }
    onStep(`${candidates.length} tabs could be it and none was last focused — using ${nameOf(candidates[0])}`);
    return candidates[0];
  }

  /**
   * The pick running now, so a second press of the button can end it.
   *
   * One at a time: the panel has one Selector button, and a new pick already
   * replaces an overlay left in a page ([PICK_ELEMENT](#)).
   */
  let activePick = null;

  async function withSession(port, fn, onStep = noop) {
    const resolved = portFor(port);
    let session;
    onStep(`Connecting to Chrome on port ${resolved}…`);
    try {
      session = await connectFn(resolved);
    } catch {
      throw fail(
        'browser_not_connected',
        `No Chrome with a debug port on ${resolved}. Start it with --remote-debugging-port, or use the launcher.`,
      );
    }
    try {
      return await fn(session, resolved);
    } finally {
      session.close();
    }
  }

  return {
    /**
     * Close one tab from the Tabs picker, keeping the browser open (D261).
     *
     * Only a tab the picker lists — never DevTools or an extension's page,
     * which the same id space would otherwise let a caller name. And never the
     * last one: closing the last tab closes the browser, and with it the side
     * panel asking. So when this is the only tab in the strip a new-tab page
     * is opened *first*, then this one is closed.
     */
    async close({ port, id } = {}) {
      if (typeof id !== 'string' || !id) throw fail('invalid_request', 'Name the tab to close.');
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const target = targetInfos.find((t) => t.targetId === id);
        if (!target) throw fail('no_tab', `That tab is no longer open (${id}).`);
        if (!isTab(target)) throw fail('not_a_tab', 'Only a tab from the list can be closed here.');
        const others = targetInfos.filter((t) => t.targetId !== id && inStrip(t));
        let opened = null;
        if (others.length === 0) {
          ({ targetId: opened } = await session.send('Target.createTarget', { url: KEEP_OPEN_URL }));
        }
        const { success } = await session.send('Target.closeTarget', { targetId: id });
        if (success === false) throw fail('close_failed', 'Chrome would not close that tab.');
        return { port: resolved, id, closed: true, opened };
      });
    },

    /**
     * Open an http(s) URL in a new tab — the MCP `open_url` tool.
     *
     * Only http and https: a peer model naming `file:` or `chrome://` would be
     * reaching past the web into the machine or the browser's own settings,
     * and nothing that asks for a page needs either.
     */
    async open({ port, url } = {}) {
      let parsed = null;
      try { parsed = new URL(String(url ?? '')); } catch { /* checked below */ }
      if (!parsed || !/^https?:$/.test(parsed.protocol)) {
        throw fail('invalid_url', 'Only http(s) URLs may be opened.');
      }
      return withSession(port, async (session, resolved) => {
        const { targetId } = await session.send('Target.createTarget', { url: parsed.href });
        log.info('tab_opened', { port: resolved, id: targetId });
        return { port: resolved, id: targetId, url: parsed.href };
      });
    },

    /** Every open tab, with the one in front marked. */
    async list({ port, onStep = noop } = {}) {
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const tabs = targetInfos.filter(isTab);
        onStep(`Connected — ${tabs.length} tab${tabs.length === 1 ? '' : 's'} open`);
        const seen = await activity(session, tabs, { onStep });
        onStep('Done');
        return {
          port: resolved,
          tabs: tabs.map((t) => ({
            // The CDP target id, and it is shown in the UI on purpose: with
            // four ChatGPT tabs open, a title and a URL do not say which one
            // was read.
            id: t.targetId,
            title: t.title,
            url: t.url,
            focused: Boolean(seen.get(t.targetId)?.focused),
            visible: Boolean(seen.get(t.targetId)?.visible),
          })),
        };
      }, onStep);
    },

    /**
     * The tab in front, or a named one.
     *
     * With no id this is "the page I am looking at", which is what the Page
     * button means. A named id is the Tabs picker, where the choice was
     * already made and must not be second-guessed by a focus check.
     */
    async read({ port, id = null, text = true, hint = null, onStep = noop } = {}) {
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const tabs = targetInfos.filter(isTab);
        onStep(`Connected — ${tabs.length} tab${tabs.length === 1 ? '' : 's'} open`);
        if (tabs.length === 0) throw fail('no_tab', `No open tabs on port ${resolved}.`);

        const target = await resolve(session, tabs, id, { hint, onStep });

        // Identity only. The panel attaches an id and a URL and lets the model
        // fetch the content itself if it wants it, so pulling up to 40,000
        // characters across the wire to throw them away would be pure waste —
        // and on a small local window, attaching them was worse than waste.
        if (!text) {
          return { port: resolved, id: target.targetId, title: target.title, url: target.url };
        }

        const { sessionId } = await session.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: true,
        });
        // A tab in the background may not answer until it is shown.
        await bringToFront(session, target.targetId, sessionId);
        const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
          expression: READ_PAGE,
          returnByValue: true,
          awaitPromise: true,
        }, sessionId);
        await session.send('Target.detachFromTarget', { sessionId }).catch(() => {});

        if (exceptionDetails) {
          throw fail('page_unreadable', exceptionDetails.exception?.description ?? 'the page could not be read');
        }
        const page = result.value ?? {};
        log.info('tab_read', { port: resolved, id: target.targetId, chars: page.chars ?? 0 });
        return { port: resolved, id: target.targetId, ...page };
      }, onStep);
    },

    /**
     * Wait for the user to click an element, and return the mark left on it.
     *
     * Resolves either way: `{ picked }` when something was chosen, `{ cancelled }`
     * when the user pressed Escape, clicked nothing, or let it time out. A
     * cancel is not an error — it is the answer to "which element?" being "none
     * of them", and an error card for that would be noise.
     *
     * The CDP call is raced against a slightly longer deadline than the page's
     * own. The page cleans itself up after `PICK_TIMEOUT_MS`; the race is there
     * for the case where the page never answers at all — a navigation mid-pick
     * destroys the promise's realm and the evaluate would otherwise hang for as
     * long as the socket stays open.
     */
    async pick({ port, id = null, hint = null, onStep = noop } = {}) {
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const tabs = targetInfos.filter(isTab);
        if (tabs.length === 0) throw fail('no_tab', `No open tabs on port ${resolved}.`);

        /*
         * Where the overlay goes: every tab a person can see, not the one the
         * focus probe guessed.
         *
         * The picker used to go into `resolve()`'s answer alone, and with two
         * windows side by side that answer is a tie-break — so the page you
         * moved the mouse into was often not the page listening for the click.
         * Now each visible page listens, only the one under the pointer draws
         * a box (mousemove only reaches the window the pointer is in), and the
         * first page to answer — a click, a click on nothing, or Escape — ends
         * the pick everywhere else. A named tab is still just that tab.
         */
        let targets;
        if (id) {
          targets = [await resolve(session, tabs, id, { onStep })];
        } else {
          const seen = await activity(session, tabs, { onStep });
          const visible = tabs.filter((t) => seen.get(t.targetId)?.visible);
          targets = visible.length ? visible : [await resolve(session, tabs, null, { hint, onStep: noop })];
        }
        /*
         * And into every *frame* of each of those tabs, not just the top one.
         *
         * A page is not one document. The overlay's listeners are on `window`,
         * and events inside an iframe never reach the parent — so the picker
         * used to ignore the pointer over a frame, draw no box, and let the
         * click through to the frame's own page. `elementFromPoint` could not
         * have helped either: it stops at the boundary and returns the
         * `<iframe>` element, not what is inside it.
         *
         * Each document gets its own overlay, which is why nothing here has to
         * translate coordinates: `position: fixed` inside an iframe is relative
         * to that iframe's viewport and `getBoundingClientRect` is frame-local,
         * so a box drawn in the frame that saw the event is already in the
         * right place.
         */
        const released = [];
        const places = [];
        const topUrl = new Map();
        for (const target of targets) {
          let frames;
          try {
            const opened = await frameTargets(session, target.targetId);
            frames = opened.frames;
            released.push(opened.detach);
          } catch (err) {
            log.warn('pick_frames_failed', { id: target.targetId, detail: err?.message });
            continue;
          }
          topUrl.set(target.targetId, frames[0]?.url || target.url);

          // What each frame holds and how big it is, in one pass: the marks
          // decide the number a new pick gets, the size decides whether the
          // frame is worth an overlay at all.
          const state = new Map();
          await Promise.all(frames.map(async (frame) => {
            if (!frame.sessionId) return;
            try {
              const answer = await evaluateInFrame(session, frame, {
                expression: FRAME_STATE,
                returnByValue: true,
              }, { timeoutMs: PROBE_TIMEOUT_MS });
              state.set(frame.index, answer.result?.value ?? null);
            } catch {
              // A frame that will not answer gets no overlay, and is not a
              // failure: it may have navigated away between the listing and
              // this question.
              state.set(frame.index, null);
            }
          }));

          // One floor for every frame of this tab — see `mark` in the script.
          const used = [...state.values()].flatMap((s) => s?.marks ?? []);
          const nextIndex = Math.max(0, ...used) + 1;

          for (const frame of frames) {
            const held = state.get(frame.index);
            if (!held) continue;
            if (held.width < FRAME_MIN_PX || held.height < FRAME_MIN_PX) continue;
            places.push({ target, frame, nextIndex });
          }
        }
        if (places.length === 0) {
          for (const detach of released) await detach().catch(() => {});
          throw fail('page_unreadable', 'No page or frame would take the picker.');
        }
        // Counted, not inferred by subtracting the tabs: a tab whose frames
        // could not be enumerated contributes no places at all, and the
        // difference would then describe neither.
        const frameCount = places.filter((p) => p.frame.index > 0).length;
        onStep(`Picker open in ${targets.length} tab${targets.length === 1 ? '' : 's'}${
          frameCount > 0 ? ` and ${frameCount} frame${frameCount === 1 ? '' : 's'}` : ''
        } — click an element`);

        let settled = false;
        const cancelOthers = async (why, except = null) => {
          await Promise.all(places
            .filter((p) => p !== except)
            .map((p) => evaluateInFrame(session, p.frame, {
              expression: 'window.__aidaPickCancel && window.__aidaPickCancel(' + JSON.stringify(why) + ')',
              returnByValue: true,
            }, { timeoutMs: 2_000 }).catch(() => {})));
        };

        const runs = places.map(async (place) => {
          if (settled) return new Promise(() => {});
          const answer = await evaluateInFrame(session, place.frame, {
            expression: PICK_ELEMENT({ nextIndex: place.nextIndex }),
            returnByValue: true,
            awaitPromise: true,
            // Same as the capture below: the picker waits on a person, and
            // the transport's twenty seconds silently overrode the
            // forty-five this documents.
          }, { timeoutMs: PICK_TIMEOUT_MS + 10_000 });
          if (answer.exceptionDetails) {
            throw fail('page_unreadable', answer.exceptionDetails.exception?.description ?? 'the page refused the picker');
          }
          // The place itself, not a copy of it: `cancelOthers` skips the winner
          // by identity, and a spread would make that comparison always false —
          // so the frame that had just answered was told to cancel as well.
          return { place, value: answer.result?.value ?? {} };
        });

        const me = { cancel: (why) => cancelOthers(why) };
        activePick = me;
        let winner;
        try {
          winner = await withDeadline(
            firstAnswer(runs),
            PICK_TIMEOUT_MS + 5_000,
            () => fail('pick_timeout', 'The page stopped answering — it may have navigated mid-pick.'),
          );
          settled = true;
          // Whichever page answered, the others are still listening. Told to
          // stop rather than left to time out, or an overlay sits on a page
          // for forty-five seconds after the pick that owned it is over.
          await cancelOthers('elsewhere', winner.place);
        } finally {
          settled = true;
          if (activePick === me) activePick = null;
          for (const detach of released) await detach().catch(() => {});
        }

        const out = winner.value;
        const { target: won, frame } = winner.place;
        log.info('element_picked', {
          port: resolved,
          id: won.targetId,
          tabs: targets.length,
          frames: places.length,
          frame: frame.index,
          index: out.picked?.index ?? null,
          cancelled: out.cancelled ?? null,
        });
        return {
          port: resolved,
          id: won.targetId,
          ...out,
          /*
           * The tab's own url, even when the element is in a frame.
           *
           * `out.url` is whatever document answered, which for a frame is the
           * frame's url — and the panel puts this line under "URL:" as the page
           * the element is on. So the page stays the page, and where in it the
           * element lives travels on `picked.frame` instead. Without that split
           * a framed pick reported a checkout provider as the page the user was
           * looking at.
           */
          ...(frame.index === 0 ? {} : { url: topUrl.get(won.targetId) ?? won.url }),
          ...(out.picked && frame.index > 0
            ? {
              picked: {
                ...out.picked,
                frame: {
                  index: frame.index,
                  url: out.url ?? frame.url ?? '',
                  name: frame.name ?? '',
                  kind: frame.kind ?? 'same-process',
                },
              },
            }
            : {}),
        };
      }, onStep);
    },

    /**
     * End a pick from outside the page.
     *
     * Escape is heard by the page, and the page does not have the keyboard
     * when the click that started the pick landed in AIDA's panel — so Escape
     * "sometimes did nothing", which was every time focus stayed in the panel.
     * A second press of the Selector button calls this instead, and the pick
     * resolves the way Escape would have: a 200 with `cancelled`.
     */
    async cancelPick() {
      if (!activePick) return { cancelled: false };
      await activePick.cancel('button');
      return { cancelled: true };
    },

    /**
     * Bring a picked element's tab to the front, find the element, and show it.
     *
     * `{ found: false }` is an answer, not an error, for the same reason a
     * cancelled pick is: the tab closed or the element left the page, and the
     * panel's response is to drop the tag. A browser with no debug port is
     * still a failure — the element may be fine, and nothing could look.
     *
     * **The frame it was picked in is tried first, then every other one.** Its
     * url is what identifies it, not the frame id or the iframe's target id:
     * neither survives a reload, and a reload is the ordinary reason the mark
     * is gone in the first place. And when that frame is not there either, the
     * fingerprint is run in all of them and the first hit wins — the clues
     * already exist for "the node was rebuilt", and "the frame was rebuilt" is
     * the same question one level up.
     */
    async reselect({ port, id, picked } = {}) {
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const target = targetInfos.filter(isTab).find((t) => t.targetId === id);
        if (!target) return { port: resolved, id, found: false, reason: 'tab_closed' };

        // In front first, so the scroll and the outline happen where you are
        // looking — and a background tab is throttled until it is shown.
        await session.send('Target.activateTarget', { targetId: id }).catch(() => {});

        const expression = RESELECT({
          index: picked?.index,
          describes: picked?.describes ?? '',
          path: picked?.path ?? '',
          attrs: picked?.attrs ?? {},
          text: picked?.text ?? '',
        });

        let frames = [];
        let detach = async () => {};
        try {
          ({ frames, detach } = await frameTargets(session, target.targetId));
        } catch {
          return { port: resolved, id, found: false, reason: 'page_unreadable' };
        }

        const look = async (frame) => {
          try {
            const answer = await evaluateInFrame(session, frame, {
              expression,
              returnByValue: true,
            }, { timeoutMs: 5_000 });
            if (answer.exceptionDetails) return null;
            return answer.result?.value ?? null;
          } catch {
            return null;
          }
        };

        try {
          const wanted = picked?.frame
            ? findFrame(frames, picked.frame.url || picked.frame.index)
            : frames[0];
          const order = [
            ...(wanted ? [wanted] : []),
            ...frames.filter((f) => f !== wanted && f.sessionId),
          ];

          let out = null;
          let where = null;
          for (const frame of order) {
            const answer = await look(frame);
            if (answer?.found) { out = answer; where = frame; break; }
            out ??= answer;
          }

          log.info('element_reselected', {
            port: resolved,
            id,
            frames: frames.length,
            frame: where?.index ?? null,
            found: Boolean(out?.found),
            how: out?.how ?? null,
          });
          if (!out?.found) {
            return { port: resolved, id, found: false, reason: out?.reason ?? 'not_found' };
          }
          return {
            port: resolved,
            id,
            ...out,
            // The page, as the panel labels it. `out.url` and `out.title` are
            // whichever document answered, which for a framed element is the
            // frame — so a reselect in a payment frame reported that frame's
            // title as the page's.
            url: frames[0]?.url || out.url,
            title: target.title ?? out.title,
            ...(where && where.index > 0
              ? {
                frame: {
                  index: where.index,
                  url: out.url ?? where.url ?? '',
                  name: where.name ?? '',
                  kind: where.kind ?? 'same-process',
                },
              }
              : {}),
          };
        } finally {
          await detach().catch(() => {});
        }
      });
    },

    /**
     * A picture of a page: the whole scrolling thing, or a box the user drags.
     *
     * **Captured by CDP, from outside the page.** The drag overlay only reports
     * a rectangle — the page never produces the image, so nothing it draws can
     * forge one, and a page that covers the overlay still gets photographed as
     * it is.
     *
     * Like `pick`, a cancel is a **200 with `cancelled`**: "none of it" is a
     * legitimate answer to "which part?", and a red card for a decision the
     * user made on purpose is noise.
     */
    async shot({ port, id = null, mode = 'rect' } = {}) {
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const tabs = targetInfos.filter(isTab);
        if (tabs.length === 0) throw fail('no_tab', `No open tabs on port ${resolved}.`);
        const target = await resolve(session, tabs, id);

        const { sessionId } = await session.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: true,
        });

        try {
          // Forward first, and not as a nicety.
          //
          // For `rect` it is the whole premise: you cannot drag a box over a
          // page you cannot see. For `page` it is about the renderer — Chrome
          // throttles a backgrounded tab, and `captureBeyondViewport` on a
          // 2,800px page then took long enough to trip the CDP send timeout,
          // intermittently, which reads as "screenshots sometimes fail".
          await session.send('Page.bringToFront', {}, sessionId).catch(() => {});

          let clip = null;
          if (mode === 'rect') {
            const answer = await withDeadline(
              session.send('Runtime.evaluate', {
                expression: DRAG_RECT,
                returnByValue: true,
                awaitPromise: true,
                // The transport's default is twenty seconds, and this is
                // waiting on a person: it must outlive the overlay's own
                // deadline or the race is decided by the wrong clock.
              }, sessionId, { timeoutMs: SHOT_TIMEOUT_MS + 10_000 }),
              SHOT_TIMEOUT_MS + 5_000,
              () => fail('shot_timeout', 'The page stopped answering — it may have navigated mid-capture.'),
            );
            if (answer.exceptionDetails) {
              throw fail('page_unreadable', answer.exceptionDetails.exception?.description ?? 'the page refused the overlay');
            }
            const out = answer.result?.value ?? {};
            if (out.cancelled) {
              log.info('shot_cancelled', { port: resolved, id: target.targetId, why: out.cancelled });
              return { port: resolved, id: target.targetId, cancelled: out.cancelled };
            }
            // `captureScreenshot` clips in CSS pixels, which is the unit the
            // overlay measured in — so the ratio is reported rather than
            // applied. Scaling here would double-count it on a HiDPI display.
            clip = { ...out.rect, scale: 1 };
          }

          const shot = await session.send('Page.captureScreenshot', {
            format: 'png',
            ...(clip ? { clip } : { captureBeyondViewport: true }),
          }, sessionId);

          log.info('page_captured', {
            port: resolved, id: target.targetId, mode, bytes: Math.round((shot.data?.length ?? 0) * 0.75),
          });
          return {
            port: resolved,
            id: target.targetId,
            title: target.title,
            url: target.url,
            mode,
            mediaType: 'image/png',
            data: shot.data,
          };
        } finally {
          await session.send('Target.detachFromTarget', { sessionId }).catch(() => {});
        }
      });
    },
  };
}
