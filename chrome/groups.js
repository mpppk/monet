import { restorable, restorePlan, unchanged } from "./group-plan.js";

const $ = (id) => document.getElementById(id);
const message = (text) => {
  document.querySelector("[role=status]").textContent = text;
};
const storageKey = (task) => "snapshot:" + task.id;
const sessionKey = (task) => "group:" + task.id;
const title = (task) => task.name + " · " + task.id.slice(0, 8);
const members = (group) =>
  chrome.tabs.query({ groupId: group.id, windowId: group.windowId });
async function saved(task) {
  const key = storageKey(task);
  return (await chrome.storage.local.get(key))[key] ?? [];
}
async function find(task) {
  const key = sessionKey(task);
  const id = (await chrome.storage.session.get(key))[key];
  const groups = await chrome.tabGroups.query({});
  const current = groups.find((group) => group.id === id);
  if (current) return current;
  // Chrome の再起動で groupId が変わる。自分で命名したグループが一意のときだけ再接続。
  const name = (await chrome.storage.local.get(key))[key];
  const matches = name ? groups.filter((group) => group.title === name) : [];
  if (matches.length !== 1) return;
  await chrome.storage.session.set({ [key]: matches[0].id });
  return matches[0];
}
async function makeGroup(task, tab) {
  const id = await chrome.tabs.group({
    tabIds: [tab.id],
    createProperties: { windowId: tab.windowId },
  });
  const group = await chrome.tabGroups.update(id, {
    title: title(task),
    color: "blue",
    collapsed: false,
  });
  await chrome.storage.session.set({ [sessionKey(task)]: id });
  await chrome.storage.local.set({ [sessionKey(task)]: group.title });
  return group;
}
async function focus(group) {
  if (!group) return message("このタスクのグループは開いていません。");
  await chrome.tabGroups.update(group.id, { collapsed: false });
  const [first] = await members(group);
  if (first) await chrome.tabs.update(first.id, { active: true });
  await chrome.windows.update(group.windowId, { focused: true });
}
async function join(task, origin) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.pendingUrl || tab.pinned || !restorable(tab.url, origin))
    return message("固定されていない通常の Web ページを開いてください。");
  const group = await find(task);
  if (tab.groupId !== -1 && tab.groupId !== group?.id)
    return message("別グループのタブは移動しません。");
  if (!group) await makeGroup(task, tab);
  else if (tab.groupId !== group.id)
    await chrome.tabs.group({ groupId: group.id, tabIds: [tab.id] });
  message("グループに追加しました。");
}
async function save(task, origin) {
  const group = await find(task);
  if (!group) return message("保存するグループがありません。");
  const urls = [
    ...new Set(
      (await members(group))
        .map((tab) => tab.pendingUrl || tab.url)
        .filter((url) => restorable(url, origin)),
    ),
  ];
  if (!urls.length) return message("保存できる Web ページがありません。");
  await chrome.storage.local.set({
    [storageKey(task)]: urls,
  });
  message(`${urls.length} ページの URL と順序を保存しました。`);
}
async function restore(task, origin) {
  const urls = (await saved(task)).filter((url) => restorable(url, origin));
  if (!urls.length) return message("保存されたページはありません。");
  let group = await find(task);
  const existing = group ? await members(group) : [];
  const free = await chrome.tabs.query({
    ...(group ? { windowId: group.windowId } : { currentWindow: true }),
    pinned: false,
    groupId: chrome.tabGroups.TAB_GROUP_ID_NONE,
  });
  const ordered = [];
  for (const step of restorePlan(urls, existing)) {
    let id = step.id;
    if (id === undefined) {
      // 手動でグループを解除した直後も、同じウィンドウの未所属タブを再利用する。
      const candidate = free.find(
        (tab) => tab.url === step.url && !tab.pendingUrl && tab.groupId === -1,
      );
      const fresh = candidate ? await chrome.tabs.get(candidate.id) : undefined;
      const tab =
        fresh &&
        fresh.groupId === -1 &&
        !fresh.pinned &&
        !fresh.pendingUrl &&
        fresh.url === step.url &&
        fresh.windowId === candidate.windowId
          ? fresh
          : await chrome.tabs.create({
              url: step.url,
              active: false,
              ...(group ? { windowId: group.windowId } : {}),
            });
      if (group)
        await chrome.tabs.group({ tabIds: [tab.id], groupId: group.id });
      else group = await makeGroup(task, tab);
      id = tab.id;
    }
    ordered.push(id);
  }
  // グループ内だけで並べ替える。保存後に加えたタブは残す。
  for (const [offset, id] of ordered.entries()) {
    const tabs = await members(group);
    const current = tabs.find((tab) => tab.id === id);
    if (!current)
      return message("グループが変わりました。復元を再試行してください。");
    if (current.index !== tabs[offset].index)
      await chrome.tabs.move(id, { index: tabs[offset].index });
  }
  await focus(group);
  message("保存したページを復元しました。");
}
export function installGroups({ getOrigin, requestTask }) {
  const pane = $("tabs"),
    follow = $("follow"),
    confirm = $("confirmClose");
  let task,
    preview,
    busy = false;
  chrome.storage.local.get("follow").then((value) => {
    follow.checked = !!value.follow;
  });
  follow.onchange = () => chrome.storage.local.set({ follow: follow.checked });
  function cancel() {
    preview = undefined;
    confirm.hidden = true;
    $("actions").style.display = "";
  }
  async function render() {
    const target = task;
    if (pane.hidden) return;
    $("summary").textContent = "monet でタスクを選択してください。";
    if (!target) return;
    const urls = await saved(target);
    const group = await find(target);
    const count = group ? (await members(group)).length : 0;
    if (target === task)
      $("summary").textContent =
        `${title(target)}${target.status === "done" ? "（完了）" : ""}　開いているタブ ${count} 件・保存済み ${urls.length} 件`;
  }
  $("groups").onclick = () => {
    pane.hidden = !pane.hidden;
    cancel();
    requestTask();
    void render();
  };
  function action(id, run) {
    $(id).onclick = async () => {
      if (!task || busy) return;
      busy = true;
      try {
        await run(task, getOrigin());
        await render();
      } catch {
        message(
          "タブを操作できませんでした。対象のウィンドウとグループを確認してください。",
        );
      } finally {
        busy = false;
      }
    };
  }
  action("join", join);
  action("focus", async (task) => focus(await find(task)));
  action("save", save);
  action("restore", restore);
  action("closeGroup", async (target) => {
    const group = await find(target);
    if (!group) return message("閉じるグループがありません。");
    const tabs = await members(group);
    if (task?.id !== target.id) return;
    preview = tabs;
    message("");
    const list = confirm.querySelector("ol");
    list.replaceChildren();
    for (const tab of tabs) {
      const item = document.createElement("li");
      item.textContent = (tab.title || "") + " " + (tab.pendingUrl || tab.url);
      list.append(item);
    }
    $("actions").style.display = "none";
    confirm.hidden = false;
  });
  $("cancel").onclick = cancel;
  action("closeTabs", async (target) => {
    const group = await find(target);
    const tabs = group ? await members(group) : [];
    if (!preview || !unchanged(preview, tabs)) {
      cancel();
      return message(
        "対象が変わったため中止しました。もう一度確認してください。",
      );
    }
    cancel();
    await chrome.tabs.remove(tabs.map((tab) => tab.id));
    message("確認したタブを閉じました。");
  });
  return (next) => {
    const changed = next?.id !== task?.id;
    if (changed) cancel();
    task = next;
    if (changed && next && follow.checked)
      void find(next)
        .then((group) => {
          if (group && task?.id === next.id) return focus(group);
        })
        .catch(() => message("グループを表示できません。"));
    void render();
  };
}
