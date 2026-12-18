import {
  chatIdFromPath,
  pathForChat,
  pathForTask,
  taskIdFromPath,
} from "./route.ts";

const key = "monet.lastView";

export function rememberView(path: string | null) {
  try {
    if (path === null) localStorage.removeItem(key);
    else localStorage.setItem(key, path);
  } catch {
    /* ストレージを使えない場合も画面の移動は続ける */
  }
}

/** 保存した文字列を直接 URL として使わず、今も開ける会話・タスクから組み立て直す。 */
export function lastView(
  chats: readonly { id: string }[],
  tasks: readonly { id: string }[],
) {
  let path: string | null;
  try {
    path = localStorage.getItem(key);
  } catch {
    return;
  }
  if (!path) return;
  const chatId = chatIdFromPath(path);
  const chat = chats.find((c) => c.id === chatId);
  if (chat) return pathForChat(chat.id);
  const taskId = taskIdFromPath(path);
  const task = tasks.find((t) => t.id === taskId);
  if (task) return pathForTask(task.id);
  rememberView(null);
}
