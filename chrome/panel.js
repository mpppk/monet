import { installGroups } from "./groups.js";
import { citation, launch } from "./source.js";
import { pendingVersion } from "./update.js";

const $ = (selector) => document.querySelector(selector);
const frame = $("iframe"),
  form = $("form"),
  status = $("[role=status]");
let origin, timer;
const selectTask = installGroups({
  getOrigin: () => origin,
  requestTask: () => send({ type: "monet:current" }),
});
function connected(ok) {
  if (!ok) {
    $("#sources").hidePopover();
    selectTask(null);
    $("#tabs").hidden = true;
    $("section").hidden = true;
  }
  for (const button of document.querySelectorAll(
    "header button:not(#settings)",
  ))
    button.disabled = !ok;
  frame.hidden = !ok;
  form.hidden = ok;
}
// 本体が差し替えた新しいファイルは、再読み込みするまで反映されない。自動では再読み込みしない。
async function checkUpdate() {
  const version = await pendingVersion();
  $("#update").hidden = !version;
  $("#update p").textContent = version
    ? `v${version} に更新できます。適用するとこのパネルが閉じ、monet との接続が解除されます。開き直して、接続用の URL をもう一度貼り付けてください。`
    : "";
}
$("#update button").onclick = () => chrome.runtime.reload();
void checkUpdate();
// 開いたままのパネルでも、設定から更新したあとに戻ると案内する
window.addEventListener("focus", checkUpdate);
document.addEventListener("visibilitychange", checkUpdate);
// フォーカスが中の monet の画面へ直接戻ると、上のイベントは届かない
setInterval(() => {
  if (!document.hidden) void checkUpdate();
}, 60000);
function connect(value) {
  const url = launch(value);
  if (!url) {
    status.textContent =
      "トークンを含むローカルの起動 URL を入力してください。";
    return;
  }
  connected(false);
  origin = new URL(url).origin;
  status.textContent = "接続中…";
  clearTimeout(timer);
  timer = setTimeout(() => {
    status.textContent =
      "接続できません。monet の起動を確認して再試行してください。";
  }, 12000);
  frame.src = url;
}
window.addEventListener("message", async (event) => {
  if (event.source !== frame.contentWindow || event.origin !== origin) return;
  const data = event.data;
  if (data?.type === "monet:ready") {
    clearTimeout(timer);
    void checkUpdate();
    // 0.69 系の初期実装は protocol を送信しない。
    if (data.ok && (data.protocol ?? 1) !== 1) {
      connected(false);
      status.textContent =
        "接続方式が異なります。monet 本体と拡張を更新してください。";
      return;
    }
    connected(data.ok);
    status.textContent = data.ok
      ? ""
      : "接続できません。最新の起動 URL を入力してください。";
    if (data.ok) {
      $("input[type=password]").value = "";
      await chrome.storage.session.set({ launchUrl: frame.src });
    }
  }
  if (data?.type === "monet:notice") status.textContent = data.message;
});
async function retry() {
  const { launchUrl } = await chrome.storage.session.get("launchUrl");
  connect($("input[type=password]").value || launchUrl || "");
}
$("#settings").onclick = () => {
  form.hidden = !form.hidden;
};
form.onsubmit = (e) => {
  e.preventDefault();
  connect($("input[type=password]").value);
};
$("#retry").onclick = retry;
function send(data) {
  frame.contentWindow.postMessage(data, origin);
}
$("#task").onclick = () => send({ type: "monet:task" });
async function capture(mode) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (
    !tab?.url ||
    !/^https?:\/\//.test(tab.url) ||
    tab.pendingUrl ||
    tab.url.startsWith(origin + "/")
  ) {
    status.textContent = "読み込み済みの Web ページを開いてください。";
    return;
  }
  let source = { title: tab.title || "", url: tab.url };
  if (mode !== "link") {
    const host = new URL(tab.url);
    const access = { origins: [`${host.protocol}//${host.hostname}/*`] };
    if (
      !(await chrome.permissions.contains(access)) &&
      !(await chrome.permissions.request(access))
    ) {
      status.textContent = "このサイトの読み取りが許可されませんでした。";
      return;
    }
    const target = { tabId: tab.id };
    const [result] = await chrome.scripting.executeScript(
      mode === "body"
        ? { target, files: ["defuddle.full.js", "body.js"] }
        : {
            target,
            func: () => ({
              title: document.title,
              url: location.href,
              text: window.getSelection()?.toString(),
            }),
          },
    );
    source = result?.result;
    if (!source?.text?.trim()) {
      status.textContent =
        mode === "body"
          ? "本文を抽出できません。「選択範囲」をお試しください。"
          : "文章を取得できません。選択範囲を確認してください。";
      return;
    }
  }
  const current = await chrome.tabs.get(tab.id);
  if (
    !current.active ||
    current.pendingUrl ||
    current.url !== tab.url ||
    source.url !== tab.url
  ) {
    status.textContent = "ページが変わりました。取り込み直してください。";
    return;
  }
  send({ type: "monet:source", text: citation(source) });
  status.textContent =
    "送り先の入力欄で「引用を追加」を押し、内容を確認してください。";
}
const sources = $("#sources");
sources.onbeforetoggle = (event) => {
  if (event.newState !== "open") return;
  const rect = $("#capture").getBoundingClientRect();
  sources.style.left = `${rect.left}px`;
  sources.style.top = `${rect.bottom + 4}px`;
};
for (const mode of ["link", "selection", "body"])
  $(`#${mode}`).onclick = () => {
    sources.hidePopover();
    capture(mode).catch(() => {
      status.textContent =
        "このページを読み取れません。リンクのみの取り込みもお試しください。";
    });
  };
const saved = await chrome.storage.session.get("launchUrl");
if (saved.launchUrl) connect(saved.launchUrl);

import { related } from "./related.js";

const section = $("section"),
  hits = $("#hits"),
  add = $("#add"),
  auto = $("#auto");
let selected,
  active,
  results,
  request = 0;
function updateAdd() {
  const exists = results?.some(
    (hit) => hit.kind === "task" && hit.id === selected?.id,
  );
  add.disabled = !active || !selected || !!exists || !results;
  add.textContent = selected
    ? `「${selected.name}」に${exists ? "登録済み" : "追加"}`
    : "monet でタスクを選択してください";
}
async function refresh() {
  const id = ++request;
  active = undefined;
  results = undefined;
  hits.textContent = "";
  updateAdd();
  if (section.hidden) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (id !== request) return;
  if (
    !tab?.url ||
    !/^https?:\/\//.test(tab.url) ||
    new URL(tab.url).origin === origin
  ) {
    hits.textContent = "Web ページを開いてください。";
    return;
  }
  hits.textContent = "照合中…";
  const found = await related(tab.url).catch(() => null);
  if (id !== request) return;
  if (!found) {
    hits.textContent = "接続を確認して再試行してください。";
    return;
  }
  active = tab;
  results = found;
  hits.textContent = found.length ? "" : "関連する記録はありません。";
  for (const [kind, label] of Object.entries({
    task: "タスク",
    chat: "会話",
    wiki: "ノート",
  })) {
    const matches = found.filter((hit) => hit.kind === kind);
    if (!matches.length) continue;
    hits.append(label);
    for (const hit of matches) {
      const button = document.createElement("button");
      button.textContent = matches.some(
        (other) => other !== hit && other.label === hit.label,
      )
        ? `${hit.label} · ${hit.id.slice(0, 8)}`
        : hit.label;
      button.onclick = () => {
        send({ type: "monet:open", hit });
        section.hidden = true;
      };
      hits.append(button);
    }
  }
  updateAdd();
}
$("#lookup").onclick = () => {
  section.hidden = !section.hidden;
  send({ type: "monet:current" });
  void refresh();
};
auto.checked = !!(await chrome.storage.local.get("auto")).auto;
auto.onchange = () => chrome.storage.local.set({ auto: auto.checked });
chrome.tabs.onActivated.addListener(refresh);
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.url && tab.active) void refresh();
});
add.onclick = async () => {
  const tab = active,
    task = selected;
  add.disabled = true;
  const [now] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (
    !tab ||
    !task ||
    now?.url !== tab.url ||
    now?.id !== tab.id ||
    task !== selected
  )
    return refresh();
  send({
    type: "monet:add-link",
    taskId: task.id,
    url: tab.url,
    title: tab.title,
  });
};
window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow || event.origin !== origin) return;
  if (event.data?.type === "monet:selected") {
    selected = event.data.task;
    selectTask(selected);
    updateAdd();
  }
  if (event.data?.type === "monet:added") {
    void chrome.storage.session.set({ refresh: Date.now() });
    void refresh();
  }
});
