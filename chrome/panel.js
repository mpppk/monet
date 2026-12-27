import { citation, launch } from "./source.js";

const $ = (selector) => document.querySelector(selector);
const frame = $("iframe"),
  form = $("form"),
  status = $("[role=status]");
let origin, timer;
function connected(ok) {
  for (const button of document.querySelectorAll(
    "header button:not(#settings)",
  ))
    button.disabled = !ok;
  frame.hidden = !ok;
  form.hidden = ok;
}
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
    connected(data.ok);
    status.textContent = data.ok
      ? ""
      : "接続できません。最新の起動 URL を入力してください。";
    if (data.ok) {
      $("input").value = "";
      await chrome.storage.session.set({ launchUrl: frame.src });
    }
  }
  if (data?.type === "monet:notice") status.textContent = data.message;
});
async function retry() {
  const { launchUrl } = await chrome.storage.session.get("launchUrl");
  connect($("input").value || launchUrl || "");
}
$("#settings").onclick = () => {
  form.hidden = !form.hidden;
};
form.onsubmit = (e) => {
  e.preventDefault();
  connect($("input").value);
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
    if (
      !(await chrome.permissions.request({
        origins: [host.protocol + "//" + host.hostname + "/*"],
      }))
    ) {
      status.textContent = "このサイトの読み取りが許可されませんでした。";
      return;
    }
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [mode],
      func: (kind) => ({
        title: document.title,
        url: location.href,
        text:
          kind === "selection"
            ? window.getSelection()?.toString()
            : document.body.innerText,
      }),
    });
    source = result.result;
    if (!source?.text?.trim()) {
      status.textContent = "文章を取得できません。選択範囲を確認してください。";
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
for (const mode of ["link", "selection", "body"])
  $("#" + mode).onclick = () =>
    capture(mode).catch(() => {
      status.textContent =
        "このページを読み取れません。リンクのみの取り込みもお試しください。";
    });
const saved = await chrome.storage.session.get("launchUrl");
if (saved.launchUrl) connect(saved.launchUrl);
