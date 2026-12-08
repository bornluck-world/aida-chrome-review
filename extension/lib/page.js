/**
 * Which tabs this browser has, from the extension's side.
 *
 * Reading pages is not done here any more. The MCP tools `get_page_content`,
 * `list_tabs` and `open_url` used to come through the bridge to an extractor
 * in this file run by `chrome.scripting.executeScript`; they now go to the
 * agent's CDP reader, the same one the panel's Page and Tabs buttons use.
 * Before that, `getMultiPageContext` was dropped for swallowing failures — a
 * tab with no host permission silently vanished from the result.
 *
 * What is left: `activeTab` for opening the side panel on the tab in front,
 * and `listTabs` for the bridge's `ping`, which reports how many tabs it sees.
 */

export async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw Object.assign(new Error('no_active_tab'), { code: 'no_active_tab' });
  return tab;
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
