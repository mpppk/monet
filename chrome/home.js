import { related } from "./related.js";

const labels = {
  not_started: "未着手",
  in_progress: "進行中",
  needs_review: "要確認",
  on_hold: "保留",
  done: "完了",
};
export function groupHits(hits, tasks) {
  const directory = new Map(tasks.map((t) => [t.id, t]));
  const rows = hits.map((hit) =>
    hit.kind === "task" ? { ...hit, ...directory.get(hit.id) } : hit,
  );
  return {
    open: rows.filter((t) => t.kind === "task" && t.status !== "done"),
    done: rows.filter((t) => t.kind === "task" && t.status === "done"),
    chats: rows.filter((t) => t.kind === "chat"),
    notes: rows.filter((t) => t.kind === "wiki"),
  };
}

export function installHome({ frame, send, selectTask, getOrigin }) {
  const el = (id) => document.getElementById(id);
  const home = el("home"),
    hits = el("hits"),
    create = el("create"),
    picker = el("picker"),
    pin = el("pin"),
    status = document.querySelector("[role=status]");
  let ready = false,
    fixed = false,
    selected,
    active,
    results,
    directory,
    request = 0,
    pending,
    requestId;
  const currentTab = async () =>
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  function controls() {
    const busy = !!pending;
    el("workspace").hidden = !ready || home.hidden;
    for (const id of ["lookup", "task", "groups", "pin"])
      el(id).hidden = !ready || !home.hidden;
    el("current").hidden = !ready || !home.hidden || !selected;
    el("currentName").textContent = selected?.name || "";
    pin.disabled = !fixed && !selected;
    pin.textContent = fixed ? "固定を解除" : "固定";
    pin.setAttribute("aria-pressed", String(fixed));
    const exists = results?.some(
      (h) => h.kind === "task" && h.id === selected?.id,
    );
    el("add").disabled = busy || !active || !results || !!exists;
    el("add").textContent = exists ? "登録済み" : "このページを追加";
    el("newTask").disabled = el("choose").disabled =
      busy || !directory || !results;
    create.querySelector("button").disabled = busy;
  }
  function resetHome() {
    ready = false;
    fixed = false;
    request++;
    selected = active = results = directory = undefined;
    pending = undefined;
    home.hidden = true;
    controls();
  }
  function closeEditors() {
    create.hidden = picker.hidden = true;
    el("search").value = "";
  }
  function showHome() {
    fixed = false;
    el("tabs").hidden = frame.hidden = true;
    home.hidden = false;
    status.textContent = "";
    closeEditors();
    controls();
  }
  function workspace() {
    closeEditors();
    status.textContent = "";
    home.hidden = true;
    frame.hidden = false;
    controls();
  }
  function startHome() {
    ready = true;
    send({ type: "monet:directory-request" });
    showHome();
    void refresh();
  }
  el("workspace").onclick = workspace;
  el("lookup").onclick = () => {
    showHome();
    void refresh();
  };
  pin.onclick = () => {
    if (fixed) return el("lookup").click();
    fixed = true;
    controls();
  };
  function row(hit, action) {
    const button = document.createElement("button");
    button.textContent = hit.name || hit.label;
    if (hit.status) {
      const meta = document.createElement("small");
      meta.textContent = [
        labels[hit.status],
        hit.environment,
        hit.archived && "アーカイブ",
      ]
        .filter(Boolean)
        .join("　·　");
      button.append(meta);
      button.dataset.state = hit.status;
    }
    button.onclick = action;
    return button;
  }
  function render() {
    controls();
    if (!results) return;
    const { open, done, chats, notes } = groupHits(
      results,
      directory?.tasks || [],
    );
    const expanded = new Set(
      Array.from(
        hits.querySelectorAll("details[open]"),
        (item) => item.dataset.group,
      ),
    );
    hits.replaceChildren();
    const title = document.createElement("h2");
    title.textContent = "関連タスク　" + (open.length + done.length);
    hits.append(title);
    if (!open.length && !done.length) {
      const empty = document.createElement("p");
      empty.textContent = "このページに関連するタスクはありません。";
      hits.append(empty);
    }
    for (const [label, items] of [
      ["", open],
      ["完了済み", done],
      ["関連する会話", chats],
      ["関連するノート", notes],
    ]) {
      if (!items.length) continue;
      let list = hits;
      if (label) {
        list = document.createElement("details");
        list.dataset.group = label;
        list.open = expanded.has(label);
        const summary = document.createElement("summary");
        summary.textContent = label + "　" + items.length;
        list.append(summary);
        hits.append(list);
      }
      for (const hit of items)
        list.append(
          row(hit, () => {
            workspace();
            send({ type: "monet:open", hit });
          }),
        );
    }
    if (!picker.hidden) choices();
  }
  function choices() {
    const text = el("search").value.trim().toLowerCase();
    const options = directory.tasks
      .filter(
        (t) =>
          !t.archived &&
          !results.some((h) => h.kind === "task" && h.id === t.id) &&
          [t.name, t.environment].some((s) => s?.toLowerCase().includes(text)),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const list = el("choices");
    list.textContent = options.length
      ? text
        ? "検索結果"
        : "最近更新したタスク"
      : "追加できるタスクがありません。";
    for (const t of text ? options : options.slice(0, 6))
      list.append(
        row(t, () => submit({ type: "monet:add-link", taskId: t.id })),
      );
  }
  el("choose").onclick = () => {
    const open = picker.hidden;
    closeEditors();
    if (open) {
      picker.hidden = false;
      choices();
      el("search").focus();
    }
  };
  el("search").oninput = choices;
  el("newTask").onclick = () => {
    closeEditors();
    requestId = crypto.randomUUID();
    el("name").value = (active.title || new URL(active.url).hostname).slice(
      0,
      100,
    );
    el("environment").replaceChildren(
      new Option("タスクと同名の環境を作成", ""),
      ...directory.environments.map((e) => new Option(e.name, e.id)),
    );
    create.hidden = false;
    el("name").select();
  };
  el("cancelCreate").onclick = closeEditors;
  create.onsubmit = (e) => {
    e.preventDefault();
    const name = el("name").value.trim();
    if (name)
      void submit({
        type: "monet:create-linked",
        name,
        requestId,
        environmentId: el("environment").value,
      });
  };
  el("add").onclick = () =>
    submit({ type: "monet:add-link", taskId: selected.id }, true);
  async function submit(data, fromWorkspace = false) {
    if (!active || pending || !results) return;
    const tab = active;
    pending = tab;
    controls();
    const now = await currentTab();
    if (pending !== tab) return;
    if (
      tab !== active ||
      now?.id !== tab.id ||
      now.url !== tab.url ||
      now.pendingUrl
    ) {
      pending = undefined;
      return refresh();
    }
    if (fromWorkspace && (!home.hidden || selected?.id !== data.taskId)) {
      pending = undefined;
      controls();
      status.textContent = "タスクが変わりました。追加先を確認してください。";
      return;
    }
    send({ ...data, url: tab.url, title: tab.title });
  }
  async function refresh() {
    if (!ready) return;
    const id = ++request;
    const tab = await currentTab();
    if (id !== request) return;
    const changed = tab?.id !== active?.id || tab?.url !== active?.url;
    if (changed && !fixed) showHome();
    else if (changed) status.textContent = "";
    results = undefined;
    active = tab;
    controls();
    el("page").hidden = true;
    if (
      !tab?.url ||
      !/^https?:\/\//.test(tab.url) ||
      new URL(tab.url).origin === getOrigin()
    ) {
      hits.textContent = "Web ページを開いてください。";
      return;
    }
    closeEditors();
    el("page").hidden = false;
    el("domain").textContent = new URL(tab.url).hostname;
    el("pageTitle").textContent = tab.title || tab.url;
    hits.textContent = "照合中…";
    const found = await related(tab.url).catch(() => null);
    if (id !== request) return;
    results = found;
    if (!results) {
      hits.textContent = "接続を確認して再試行してください。";
      return;
    }
    render();
  }
  chrome.tabs.onActivated.addListener(async ({ windowId }) => {
    if ((await chrome.windows.getCurrent()).id === windowId) void refresh();
  });
  chrome.tabs.onUpdated.addListener((id, info, tab) => {
    if (info.url && tab.active && tab.windowId === active?.windowId)
      void refresh();
    else if (info.title && id === active?.id && tab.url === active.url) {
      active.title = info.title;
      el("pageTitle").textContent = info.title;
    }
  });
  const auto = el("auto");
  chrome.storage.local.get("auto").then((value) => {
    auto.checked = !!value.auto;
  });
  auto.onchange = () => chrome.storage.local.set({ auto: auto.checked });
  window.addEventListener("message", (event) => {
    if (
      event.source !== frame.contentWindow ||
      event.origin !== getOrigin() ||
      !ready
    )
      return;
    const data = event.data;
    if (
      data?.type === "monet:directory" &&
      JSON.stringify(directory) !== JSON.stringify(data)
    ) {
      directory = data;
      render();
    }
    if (data?.type === "monet:selected") {
      selected = data.task;
      selectTask(selected);
      controls();
    }
    if (data?.type === "monet:notice" && data.message) {
      pending = undefined;
      controls();
    }
    if (data?.type === "monet:added") {
      // 保存中に別のページへ移動していたら、そのページの表示と入力を維持する。
      const samePage = pending?.url === active?.url;
      pending = undefined;
      void chrome.storage.session.set({ refresh: Date.now() });
      if (!samePage) return controls();
      status.textContent = data.created
        ? "タスクを作成しました。"
        : "関連リンクに追加しました。";
      void refresh();
    }
  });
  resetHome();
  return { startHome, resetHome, workspace };
}
