/**
 * Page context extraction.
 *
 * Nothing is injected ambiently. Everything here runs through
 * `chrome.scripting.executeScript` on an explicit user or tool action, under
 * `activeTab` — so the permission prompt stays honest and no content script
 * sits on every page the user visits.
 */

/** Runs in the page. Must be self-contained — no imports, no closures. */
function extract() {
  const clone = document.body?.cloneNode(true);
  clone?.querySelectorAll('script, style, noscript, svg, canvas, iframe').forEach((n) => n.remove());
  const text = (clone?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim();

  return {
    url: location.href,
    title: document.title,
    selection: String(window.getSelection?.() ?? '').trim(),
    text,
  };
}

const MAX_TEXT = 100_000;

export async function getPageContext(tabId) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: extract,
  });

  const data = result?.result;
  if (!data) throw Object.assign(new Error('extraction_failed'), { code: 'extraction_failed' });

  return {
    ...data,
    truncated: data.text.length > MAX_TEXT,
    text: data.text.slice(0, MAX_TEXT),
  };
}

/*
 * `getMultiPageContext` used to live here, reading several tabs for the
 * panel's Tabs button. It is gone, and the reason is worth keeping: it
 * swallowed every failure — `catch {}` with the comment "skipped if tab cannot
 * be scripted" — so a tab AIDA had no host permission for was silently absent
 * from the result. Attaching four tabs and getting two, with no message, was
 * indistinguishable from working.
 *
 * The panel now asks the agent, which reads over CDP with no permission
 * question at all and reports each failure by name. What is left in this file
 * serves the bridge, where the extension's own access is the point.
 */

export async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw Object.assign(new Error('no_active_tab'), { code: 'no_active_tab' });
  return tab;
}

/** Restricted schemes can't be scripted — say so rather than failing opaquely. */
export function assertScriptable(tab) {
  if (/^(chrome|edge|about|devtools|chrome-extension|view-source):/i.test(tab.url ?? '')) {
    throw Object.assign(new Error(`cannot read ${tab.url?.split(':')[0]}: pages`), {
      code: 'restricted_page',
    });
  }
}

export async function listTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.map((t) => ({
    id: t.id,
    title: t.title ?? '',
    url: t.url ?? '',
    active: Boolean(t.active),
  }));
}

export async function openUrl(url) {
  if (!/^https?:\/\//i.test(url)) {
    throw Object.assign(new Error('only http(s) URLs may be opened'), { code: 'invalid_url' });
  }
  const tab = await chrome.tabs.create({ url });
  return { id: tab.id, url: tab.pendingUrl ?? tab.url };
}
