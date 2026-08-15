import {
  SITES,
  getSite,
  pageProbe,
  pageSubmit,
  pageAttach,
  pagePoll,
  pageStop,
  pageSnapshot,
  conversationIdFrom,
  resumeUrl,
} from './sites/index.js';
import { getSettings } from './storage.js';

/**
 * Web-chat driving, extension side (D4).
 *
 * Deliberately **stateless between calls**: the agent starts a turn, then
 * polls. Each call is a short `executeScript`, so an MV3 worker that gets
 * killed mid-conversation simply wakes for the next poll. Holding a
 * minutes-long operation open in the worker instead would lose the turn every
 * time Chrome decided to reclaim it.
 *
 * State lives where it survives: in the page's own DOM.
 */

async function ensurePermission(site) {
  const granted = await chrome.permissions.contains({ origins: [site.permission] });
  if (!granted) {
    // Still checked, even though the sites are install-granted: Chrome's own
    // per-extension "Site access" control can withhold a required host, and the
    // extension cannot request it back — `permissions.request` only works on
    // optional ones. So the fix is in Chrome's UI, and the message has to say
    // so rather than pointing at a Grant button that no longer exists.
    throw Object.assign(
      new Error(`Access to ${site.label} is withheld. Re-enable it under Site access in chrome://extensions.`),
      { code: 'permission_not_granted' },
    );
  }
}

async function findTab(site, tabId = null) {
  if (tabId !== null && tabId !== undefined) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      throw Object.assign(new Error(`The bound ${site.label} tab was closed.`), { code: 'tab_closed' });
    }
    if (!new RegExp(site.urlPattern).test(tab.url ?? '')) {
      throw Object.assign(new Error(`The bound tab is no longer ${site.label}.`), {
        code: 'not_chatgpt_tab',
      });
    }
    return tab;
  }
  const tabs = await chrome.tabs.query({ url: site.permission });
  return tabs.find((tab) => tab.active) ?? tabs[0] ?? null;
}

async function ensureTab(site, { create = true, tabId = null } = {}) {
  const existing = await findTab(site, tabId);
  if (existing) return existing;
  if (!create) {
    throw Object.assign(new Error(`No ${site.label} tab is open.`), { code: 'no_tab' });
  }
  const tab = await chrome.tabs.create({ url: site.newChatUrl, active: false });
  await waitForComplete(tab.id);
  return tab;
}

/**
 * Open exactly one model site because the user clicked it in Models.
 *
 * No host permission is required merely to open the page. Permission remains
 * a separate, explicit Grant action before AIDA is allowed to inspect or
 * drive the tab.
 */
export async function openSite({ site: siteId }) {
  const site = getSite(siteId);
  if (!site) throw Object.assign(new Error(`Unknown site "${siteId}".`), { code: 'unknown_site' });

  const existing = await findTab(site);
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
    return { site: siteId, tabId: existing.id, created: false };
  }

  const tab = await chrome.tabs.create({ url: site.newChatUrl, active: true });
  return { site: siteId, tabId: tab.id, created: true };
}

function waitForComplete(tabId, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(Object.assign(new Error('tab did not finish loading'), { code: 'tab_load_timeout' }));
    }, timeoutMs);

    const listener = (id, info) => {
      if (id !== tabId || info.status !== 'complete') return;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      // The SPA still has to mount after `complete`.
      setTimeout(resolve, 1200);
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

/**
 * Run a page function in the tab and hand back what it returned.
 *
 * `executeScript` resolves with **one entry per frame it actually injected
 * into**, so an empty array means it injected into none — a discarded tab, a
 * crashed renderer, an error page. That is not the same as a function that ran
 * and returned nothing, and the two must not collapse into one value.
 *
 * They used to. This read `result?.result`, so "the page could not be reached"
 * arrived at the caller as `undefined`, and `poll` spread it into its response:
 * `started` came back missing, the Flow loop read that as "no reply yet", and
 * the run polled a dead tab forever. Nothing was logged either — the wire log
 * suppresses unchanged polls, and every one of those polls was identical.
 *
 * So: no injection is an error, and a genuine `undefined` return still passes
 * through untouched.
 */
async function run(tabId, func, args) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
    // MUST be the main world.
    //
    // executeScript defaults to an isolated world, which shares the DOM but
    // not the page's JS context. Typing there mutates the DOM without React
    // ever seeing it, so the app's state never updates, the send control is
    // never rendered, and pageSubmit falls through to the Enter fallback —
    // which rich-text editors ignore. Net effect: text appears in the
    // composer and nothing is ever sent.
    //
    // The same page functions work over CDP because Runtime.evaluate runs in
    // the main world by default. That asymmetry is what made this look like a
    // transport bug rather than a world bug.
    world: 'MAIN',
  });
  if (!injection) {
    throw Object.assign(
      new Error('The page could not be read — the tab is discarded, crashed, or showing an error page.'),
      { code: 'page_unreachable' },
    );
  }
  return injection.result;
}

/* ---------- bridge methods ---------- */

/**
 * Steer the bound tab back to the conversation a paused run belongs to.
 *
 * Returns the tab once it is showing that conversation, or null to mean "no
 * bound tab to steer" — the caller then falls back to the active tab, which is
 * the only thing left when the tab was closed outright.
 *
 * Identity is the **conversation id**, never the URL string. ChatGPT rewrites
 * `/c/<id>` into `/g/g-p-<project>-<slug>/c/<id>` for a conversation that lives
 * in a project, so comparing links verbatim would reject the very page it just
 * navigated to. The id either matches exactly or this returns null; there is no
 * partial or prefix match anywhere in here.
 */
async function returnToConversation(site, siteId, tabId, conversationId) {
  if (tabId === null || tabId === undefined || !conversationId) return null;
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return null;
  }

  if (conversationIdFrom(siteId, tab.url) !== conversationId) {
    const url = resumeUrl(siteId, conversationId);
    if (!url) return null;
    await chrome.tabs.update(tab.id, { url });
    await waitForComplete(tab.id);
    tab = (await chrome.tabs.get(tab.id)) ?? tab;
  }

  // Re-read after the navigation rather than trusting that it landed: a
  // signed-out session answers /c/<id> with the home page, which would
  // otherwise resume a run against a conversation it cannot see.
  if (conversationIdFrom(siteId, tab.url) !== conversationId) return null;
  await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
  return tab;
}

/**
 * Bind Flow to a ChatGPT conversation.
 *
 * Unlike relay discovery this never picks an arbitrary matching tab. Start is
 * a user gesture in the side panel, so the selected conversation is the
 * ChatGPT tab active in the last-focused window at that moment.
 *
 * Resume passes the run's own `tabId`/`conversationId` instead, which brings
 * that tab back rather than demanding the user do it by hand. The active tab
 * remains the fallback for the one case navigation cannot fix — the bound tab
 * is gone.
 */
export async function bind({
  site: siteId,
  requireConversation = false,
  tabId = null,
  conversationId = null,
}) {
  const site = getSite(siteId);
  if (!site) throw Object.assign(new Error(`Unknown site "${siteId}".`), { code: 'unknown_site' });
  await ensurePermission(site);

  const returned = await returnToConversation(site, siteId, tabId, conversationId);
  const [tab] = returned ? [returned] : await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !new RegExp(site.urlPattern).test(tab.url ?? '')) {
    throw Object.assign(new Error(`Make a ${site.label} conversation the active tab, then try again.`), {
      code: 'not_chatgpt_tab',
    });
  }
  const state = await run(tab.id, pageProbe, [site.selectors]);
  if (!state?.ok) {
    throw Object.assign(new Error(`${site.label} page layout not recognised.`), {
      code: 'site_layout_changed',
    });
  }
  // Read back off the tab, never echoed from the `conversationId` argument:
  // that one says where the caller wanted to be, and this says where it is.
  const found = conversationIdFrom(siteId, tab.url);
  if (requireConversation && !found) {
    throw Object.assign(
      new Error(`Open a signed-in ${site.label} conversation with a conversation ID, then try again.`),
      { code: 'conversation_required' },
    );
  }
  return {
    site: siteId,
    // The display name, so the agent can address the model by the name on the
    // page rather than keeping its own copy of the site table — the options
    // page kept one of those and it drifted the first time a site was added.
    label: site.label,
    // Whether this site can be handed a file. Travels with the label for the
    // same reason: the adapter is the only honest source, and a second list in
    // the agent would be a second thing to forget to update.
    canAttach: Boolean(site.selectors.attach),
    tabId: tab.id,
    conversationId: found,
    before: await run(tab.id, pageSnapshot, [site.selectors]),
  };
}

export async function probe({ site: siteId }) {
  const site = getSite(siteId);
  if (!site) throw Object.assign(new Error(`Unknown site "${siteId}".`), { code: 'unknown_site' });

  await ensurePermission(site);
  const tab = await findTab(site);
  if (!tab) return { site: siteId, ready: false, reason: 'no_tab' };

  const state = await run(tab.id, pageProbe, [site.selectors]);
  return { site: siteId, tabId: tab.id, ready: Boolean(state?.ok), ...state };
}

/**
 * How long to watch a settled-looking transcript before believing it.
 *
 * Long enough that a stream cannot hide inside it — these UIs paint tokens far
 * faster than this — and short enough to disappear against a turn measured in
 * minutes. It is spent once per submit, not once per poll.
 */
const WRITE_SAMPLE_MS = 900;

/**
 * Is the page still writing, decided without asking it whether it is?
 *
 * The `generating` check above is only as good as the site's own affordance,
 * and that affordance is optional. DeepSeek has none at all — fingerprinted
 * through a whole streaming reply: no stop control, no `aria-busy`, nothing —
 * so `state.generating` is permanently false there and the guard above waves
 * every submit through. Typing into a conversation mid-reply interrupts it, and
 * on Flow the thing being typed is a command result, so the model loses the
 * answer it was in the middle of giving and the run continues as if nothing
 * happened.
 *
 * Growing text is the one busy signal every site has, because it is the reply
 * itself rather than a control the site chose to render. Two snapshots a beat
 * apart: if the last message changed, something is writing it.
 *
 * This is a *second* check, not a replacement. It cannot see the gap between
 * submit and first token — a reply that has been requested but has not started
 * looks identical to a finished one — which is exactly the window `generating`
 * covers on the sites that have it.
 */
/**
 * How long a reloaded page has to produce a composer.
 *
 * Generous: a cold chat SPA on a slow connection is the case this has to
 * survive, and the alternative — giving up early — turns a recoverable stuck
 * tab into a failed run.
 */
const COMPOSER_WAIT_MS = 30_000;

async function stillWriting(tabId, site) {
  const first = await run(tabId, pageSnapshot, [site.selectors]);
  await new Promise((resolve) => setTimeout(resolve, WRITE_SAMPLE_MS));
  const second = await run(tabId, pageSnapshot, [site.selectors]);
  return second.count !== first.count || second.text !== first.text;
}

export async function submit({
  site: siteId,
  prompt,
  attachment = null,
  newChat = false,
  conversationId = null,
  tabId = null,
  focus = false,
}) {
  const site = getSite(siteId);
  if (!site) throw Object.assign(new Error(`Unknown site "${siteId}".`), { code: 'unknown_site' });
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw Object.assign(new Error('prompt is required'), { code: 'invalid_prompt' });
  }

  await ensurePermission(site);

  let tab = await ensureTab(site, { tabId });
  if (newChat) {
    await chrome.tabs.update(tab.id, { url: site.newChatUrl });
    await waitForComplete(tab.id);
    tab = (await chrome.tabs.get(tab.id)) ?? tab;
  } else if (conversationId && conversationIdFrom(siteId, tab.url) !== conversationId) {
    // Resume the run's conversation. Without this a turn can land in whatever
    // chat the tab happens to be showing — the user clicked away, the SPA
    // reset, a previous run left it elsewhere — and the peer answers with no
    // memory of the exchange it is supposed to be continuing.
    const url = resumeUrl(siteId, conversationId);
    if (url) {
      await chrome.tabs.update(tab.id, { url });
      await waitForComplete(tab.id);
      tab = (await chrome.tabs.get(tab.id)) ?? tab;
    }
  }

  // Bring the tab to the front of its window before typing.
  //
  // `execCommand('insertText')` writes at the selection, which requires the
  // composer to actually be focused — and a background tab cannot take focus.
  // Verified live: driving Claude through the extension left the composer
  // empty, so the send control never rendered and the turn timed out, while
  // the identical code worked over CDP because that tab happened to be active.
  //
  // Relay only activates the tab within its own window. Flow passes
  // `focus:true` when it is about to type a setup/result message, because the
  // bound conversation may no longer be the foreground tab and rich-text
  // composers reject input without real focus.
  //
  // But `focus` raises the *window*, and that is the operating system's focus,
  // not the document's. Doing it unconditionally means a Flow run yanks Chrome
  // in front of whatever the user is working in, once per call, for as long as
  // the run lasts — and it buys nothing when the tab is already the one on
  // screen. `composer.focus()` inside the page sets `document.activeElement`
  // whether or not Chrome is the foreground application.
  //
  // So the window is raised only when this call had to change which tab is
  // showing. Chrome sitting behind other applications with the conversation on
  // top of its own window is left exactly where it is.
  const active = (await chrome.tabs.get(tab.id).catch(() => null))?.active ?? tab.active;
  let restoreTabId = null;
  if (!active) {
    // Note what the user was looking at before taking the foreground.
    // Scoped to this window: `lastFocusedWindow` would name a tab in whichever
    // window Chrome last focused, which is not necessarily the one being taken
    // over.
    const [previous] = await chrome.tabs
      .query({ active: true, windowId: tab.windowId })
      .catch(() => []);
    restoreTabId = previous?.id ?? null;
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    if (focus && tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
  }

  /**
   * Give the foreground back once the message is away.
   *
   * Only where the site is known to keep generating in a background tab, and
   * only in a browser someone is looking at. Both halves are load-bearing:
   *
   * - **Per site**, because they differ. Measured with one prompt each and the
   *   same decoy tab: ChatGPT finished its reply in 18s backgrounded, Gemini
   *   sat at `generating` with empty text for 120s and only finished when its
   *   tab came forward. Restoring on Gemini would hang every turn — strictly
   *   worse than stealing the tab. Unproven sites keep the old behaviour.
   * - **Headed only**, because there is nobody to take the foreground from in
   *   a headless browser, so the switch would be cost without benefit.
   *
   * Never throws. Failing to hand a tab back must not turn a delivered message
   * into a failed one, and the tab may legitimately have been closed.
   */
  const restore = async () => {
    if (restoreTabId === null) return;
    const id = restoreTabId;
    restoreTabId = null;
    if (!site.repliesInBackground) return;
    const { headless } = await getSettings().catch(() => ({ headless: false }));
    if (headless) return;
    await chrome.tabs.update(id, { active: true }).catch(() => {});
  };

  try {
    const state = await run(tab.id, pageProbe, [site.selectors]);
    if (state?.loggedOut) {
      throw Object.assign(new Error(`${site.label} requires you to sign in before it can relay.`), {
        code: 'login_required',
      });
    }
    if (!state?.ok) {
      // Loud, specific failure. A quietly-wrong selector otherwise becomes a
      // relay that hangs forever instead of a broken adapter you can fix.
      throw Object.assign(
        new Error(`${site.label} page layout not recognised — the site adapter needs updating.`),
        { code: 'site_layout_changed' },
      );
    }
    if (state.generating) {
      throw Object.assign(new Error(`${site.label} is still generating.`), { code: 'busy' });
    }
    if (await stillWriting(tab.id, site)) {
      throw Object.assign(new Error(`${site.label} is still generating.`), { code: 'busy' });
    }

    // Attach before typing, so the two are one operation. Doing it afterwards
    // would leave a window where the message is composed and the file is not
    // there yet, and the site's own send-enabled state is exactly what
    // pageAttach waits on — it has to settle before pageSubmit starts racing
    // the same control.
    //
    // A failure here is coded and thrown rather than swallowed: the caller
    // sends the output as text instead, and it can only make that choice if it
    // is told.
    if (attachment) {
      const attached = await run(tab.id, pageAttach, [site.selectors, attachment]);
      if (!attached?.ok) {
        throw Object.assign(
          new Error(`${site.label} did not accept the attachment (${attached?.error ?? 'attach_failed'}).`),
          { code: 'attach_failed', detail: attached?.error ?? null },
        );
      }
    }

    const result = await run(tab.id, pageSubmit, [site.selectors, prompt]);
    if (result?.error === 'send_rejected') {
      // The site kept the message in the composer and its transcript did not
      // change, so nothing was sent. pageSubmit has already cleared the
      // composer, so the caller is free to try something else.
      //
      // Length is *a* cause, not the cause. The message used to assert "most
      // likely too long" unconditionally, which read as a confident diagnosis
      // — and said "most likely too long (14 characters)" the first time a
      // short relay turn hit a site that simply was not accepting input. Only
      // claim length when the length is plausibly the problem.
      const long = prompt.length > 2_000;
      throw Object.assign(
        new Error(
          long
            ? `${site.label} refused the message — most likely too long (${prompt.length} characters).`
            : `${site.label} did not accept the message (${prompt.length} characters). It stayed in the composer and the transcript did not change — the page may be signed out, rate limited, or on a landing page with no conversation open.`,
        ),
        { code: 'send_rejected', chars: prompt.length },
      );
    }
    if (!result?.ok) {
      throw Object.assign(new Error(result?.detail ?? result?.error ?? 'submit_failed'), {
        code: result?.error ?? 'submit_failed',
      });
    }
    if (result.warning) {
      // pageSubmit reached its Enter fallback, which rich-text editors ignore —
      // so the prompt was probably never sent. The CDP transport logs this; the
      // extension path used to drop it silently, and the only symptom was a
      // turn timeout five minutes later with nothing to explain it.
      console.warn('[aida] webchat.submit', siteId, result.warning);
    }
    return {
      site: siteId,
      tabId: tab.id,
      before: result.before,
      // Carried back to the agent, not just console.warn'd here — a browser
      // console nobody has open is not a diagnostic.
      warning: result.warning ?? null,
      // Read after the send: on a fresh chat the id does not exist until the
      // first message navigates the SPA, so this is often still null here and
      // gets picked up by the first poll instead.
      conversationId: conversationIdFrom(siteId, (await chrome.tabs.get(tab.id))?.url),
    };
  } finally {
    await restore();
  }
}

export async function poll({ site: siteId, before = 0, tabId = null }) {
  const site = getSite(siteId);
  if (!site) throw Object.assign(new Error(`Unknown site "${siteId}".`), { code: 'unknown_site' });

  await ensurePermission(site);
  const tab = await findTab(site, tabId);
  if (!tab) throw Object.assign(new Error(`The ${site.label} tab was closed.`), { code: 'tab_closed' });

  // Checked here as well as in `run`, because this is the call site where a
  // missing answer is indistinguishable from a real one: spread an empty value
  // into this object and the caller sees a well-formed poll saying "nothing has
  // happened yet", which is the most expensive possible way to be wrong.
  const state = await run(tab.id, pagePoll, [site.selectors, before]);
  if (!state || typeof state !== 'object') {
    throw Object.assign(
      new Error(`The ${site.label} page returned no state — it is not answering.`),
      { code: 'page_unreachable' },
    );
  }

  return {
    site: siteId,
    conversationId: conversationIdFrom(siteId, tab.url),
    ...state,
  };
}

/**
 * Reload the bound conversation, and wait for it to be usable again.
 *
 * The escape hatch for a page that reports itself busy when it is not. Chat
 * sites leave a "Stop" control mounted and enabled on a finished reply often
 * enough that it has its own trap entry — observed on ChatGPT here, and on
 * Claude in [D22]. Once that happens the tab is stuck: `generating` is pinned
 * true, every submit is refused as `busy`, and nothing short of a reload
 * clears it.
 *
 * Returns the post-reload probe so the caller can see whether it worked rather
 * than assuming it did.
 */
export async function reload({ site: siteId, tabId = null }) {
  const site = getSite(siteId);
  if (!site) throw Object.assign(new Error(`Unknown site "${siteId}".`), { code: 'unknown_site' });

  await ensurePermission(site);
  const tab = await findTab(site, tabId);
  if (!tab) throw Object.assign(new Error(`The ${site.label} tab was closed.`), { code: 'tab_closed' });

  await chrome.tabs.reload(tab.id);
  await waitForComplete(tab.id);

  // Then wait for the composer, not for a timer.
  //
  // `waitForComplete` adds a fixed 1.2s for the SPA to mount, and for ChatGPT
  // after a reload that is not close to enough — measured: the submit that
  // followed came back `site_layout_changed`, which reads as a broken adapter
  // and was really a page still booting. Poll for the thing that has to exist.
  const deadline = Date.now() + COMPOSER_WAIT_MS;
  let state = null;
  for (;;) {
    state = await run(tab.id, pageProbe, [site.selectors]).catch(() => null);
    if (state?.ok) break;
    if (Date.now() > deadline) {
      throw Object.assign(
        new Error(`${site.label} did not finish loading within ${COMPOSER_WAIT_MS / 1000}s of the reload.`),
        { code: 'reload_timeout' },
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  return {
    site: siteId,
    tabId: tab.id,
    conversationId: conversationIdFrom(siteId, (await chrome.tabs.get(tab.id))?.url),
    ok: true,
    // Reported rather than enforced: the caller decides what a still-busy page
    // means, and for Flow that is a different error from a failed reload.
    generating: Boolean(state?.generating),
  };
}

/** Click the site's own stop button — the hard stop D4 actually has. */
export async function stop({ site: siteId, tabId = null }) {
  const site = getSite(siteId);
  if (!site) throw Object.assign(new Error(`Unknown site "${siteId}".`), { code: 'unknown_site' });

  await ensurePermission(site);
  const tab = await findTab(site, tabId);
  if (!tab) return { stopped: false };
  return run(tab.id, pageStop, [site.selectors]);
}

export async function sites() {
  const out = [];
  for (const site of Object.values(SITES)) {
    const granted = await chrome.permissions.contains({ origins: [site.permission] });
    const tab = granted ? await findTab(site) : null;
    out.push({
      id: site.id,
      label: site.label,
      granted,
      tabOpen: Boolean(tab),
      active: Boolean(tab?.active),
      // Whether the site needs an account before it will answer, and the
      // origin the panel has to request to grant access. Both travel with the
      // row so the UI never has to keep its own copy of the site table — the
      // options page did, and it drifted the moment a site was added.
      login: site.login ?? 'required',
      permission: site.permission,
    });
  }
  return out;
}
