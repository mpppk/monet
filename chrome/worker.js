chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

import { related } from "./related.js";

const pending = new Map();
async function badge(tab) {
  const id = tab.id;
  const key = {};
  pending.set(id, key);
  await chrome.action.setBadgeText({ tabId: id, text: "" });
  const { auto } = await chrome.storage.local.get("auto");
  if (!auto || !tab.active || pending.get(id) !== key) return;
  const hits = await related(tab.url);
  if (pending.get(id) === key && hits?.length)
    await chrome.action.setBadgeText({ tabId: id, text: String(hits.length) });
}
chrome.tabs.onActivated.addListener(({ tabId }) =>
  chrome.tabs
    .get(tabId)
    .then(badge)
    .catch(() => {}),
);
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.url) void badge(tab).catch(() => {});
});
chrome.tabs.onRemoved.addListener((id) => pending.delete(id));
chrome.storage.onChanged.addListener(async (changes) => {
  if (changes.auto || changes.launchUrl || changes.refresh) {
    for (const tab of await chrome.tabs.query({}))
      void badge(tab).catch(() => {});
  }
});
