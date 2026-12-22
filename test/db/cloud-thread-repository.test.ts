import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createCloudThreadRepository } from "../../src/db/cloud-thread-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};
test("所属範囲に限定し、送信結果・重複・再起動を保存し、ローカル会話には混ぜない", () => {
  const { db, sqlite } = unwrap(openDatabase(":memory:"));
  const environments = createEnvironmentRepository(db);
  const tasks = createTaskRepository(db);
  const repository = createCloudThreadRepository(db);
  const chats = createChatRepository(db);
  const a = unwrap(
    environments.createEnvironment({ name: "A", directories: [] }),
  );
  const b = unwrap(
    environments.createEnvironment({ name: "B", directories: [] }),
  );
  const task = unwrap(tasks.createTask({ name: "T", environmentId: a.id }));
  const other = unwrap(
    tasks.createTask({ name: "Other", environmentId: a.id }),
  );
  const scope = { environmentId: a.id, taskId: task.id };
  const loose = { environmentId: a.id, taskId: null };
  const unrelated = { environmentId: a.id, taskId: other.id };
  const invalid = { environmentId: b.id, taskId: task.id };
  const row = unwrap(repository.register(scope, "cse_demo", "Cloud"));
  expect(unwrap(repository.register(scope, "cse_demo", "Duplicate")).id).toBe(
    row.id,
  );
  expect(unwrap(repository.list(scope)).map((item) => item.id)).toEqual([
    row.id,
  ]);
  expect(unwrap(repository.list(loose))).toEqual([]);
  expect(unwrap(repository.list(unrelated))).toEqual([]);
  expect(Result.isFailure(repository.list(invalid))).toBe(true);
  expect(Result.isFailure(repository.get(unrelated, row.id))).toBe(true);
  expect(
    Result.isFailure(
      repository.beginSend(unrelated, row.id, crypto.randomUUID(), "test"),
    ),
  ).toBe(true);
  const request = crypto.randomUUID();
  expect(
    unwrap(repository.beginSend(scope, row.id, request, "Question")).started,
  ).toBe(true);
  expect(
    unwrap(repository.beginSend(scope, row.id, request, "Question")).started,
  ).toBe(false);
  expect(
    Result.isFailure(repository.beginSend(scope, row.id, request, "Other")),
  ).toBe(true);
  expect(
    Result.isFailure(
      repository.beginSend(scope, row.id, crypto.randomUUID(), "Second"),
    ),
  ).toBe(true);
  expect(Result.isFailure(repository.remove(scope, row.id))).toBe(true);
  unwrap(
    repository.finishSend(row.id, request, {
      status: "submitted",
      canonicalId: "session_demo",
    }),
  );
  expect(unwrap(repository.register(scope, "session_demo", "Already")).id).toBe(
    row.id,
  );
  expect(unwrap(repository.get(scope, row.id)).sends[0]?.status).toBe(
    "submitted",
  );
  const next = crypto.randomUUID();
  unwrap(repository.beginSend(scope, row.id, next, "Second"));
  unwrap(repository.recover());
  expect(
    unwrap(repository.get(scope, row.id)).sends.find((send) => send.id === next)
      ?.status,
  ).toBe("unknown");
  expect(sqlite.query("SELECT count(*) AS n FROM chats").get()).toEqual({
    n: 0,
  });
  expect(sqlite.query("SELECT count(*) AS n FROM messages").get()).toEqual({
    n: 0,
  });
  expect(unwrap(chats.listChats())).toEqual([]);
  unwrap(tasks.setEnvironment(task.id, b.id));
  expect(Result.isFailure(repository.get(scope, row.id))).toBe(true);
  expect(unwrap(repository.get(invalid, row.id)).thread.canonicalId).toBe(
    "session_demo",
  );
  unwrap(repository.remove(invalid, row.id));
  expect(
    sqlite.query("SELECT count(*) AS n FROM cloud_thread_sends").get(),
  ).toEqual({ n: 0 });
  sqlite.close();
});
