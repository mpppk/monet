import { expect, type Locator, type Page, test } from "./fixtures.ts";

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return ((await result.json()) as { json: T }).json;
};

type Positions = Record<string, { x: number; y: number }>;

/** 循環・相互の線・合流・孤立ノードを含む図。座標は指定しない。 */
const data = {
  kind: "relation",
  title: "注文の関係図",
  nodes: [
    { id: "user", label: "利用者", group: "人" },
    { id: "web", label: "Web UI", group: "画面" },
    { id: "api", label: "API サーバ", group: "処理" },
    { id: "order", label: "注文サービス", group: "処理" },
    { id: "stock", label: "在庫サービス", group: "処理" },
    { id: "pay", label: "決済サービス", group: "処理" },
    { id: "mail", label: "通知メール" },
    { id: "db", label: "データベース", group: "保存" },
    { id: "audit", label: "監査ログ（未接続）" },
    { id: "plan", label: "将来の計画（未接続）" },
  ],
  edges: [
    { id: "e1", from: "user", to: "web", label: "操作する" },
    { id: "e2", from: "web", to: "api", label: "oRPC で呼ぶ" },
    { id: "e3", from: "api", to: "order", label: "注文を渡す" },
    { id: "e4", from: "order", to: "stock", label: "在庫を確保" },
    { id: "e5", from: "stock", to: "order", label: "確保の結果" },
    { id: "e6", from: "order", to: "pay", label: "請求する" },
    { id: "e7", from: "pay", to: "mail", label: "完了を知らせる" },
    { id: "e8", from: "mail", to: "user", label: "届く" },
    { id: "e9", from: "api", to: "db", label: "読み書き" },
    { id: "e10", from: "order", to: "db", label: "保存する" },
  ],
};

/** 同じ図に枠を付ける。線は枠の内外をまたぎ、枠の中にも未接続のノードを置く。 */
const frames: Record<string, string[]> = {
  画面: ["user", "web"],
  サーバ: ["api", "order", "stock", "audit"],
  外部: ["pay"],
};
const framedData = {
  ...data,
  nodes: data.nodes.map((node) => {
    const frame = Object.keys(frames).find((name) =>
      frames[name]?.includes(node.id),
    );
    return frame === undefined ? node : { ...node, frame };
  }),
};

const setup = async (page: Page, input: typeof data = data) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "関係図の配置",
  });
  const { id: noteId } = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "構成メモ",
    body: "注文の流れ",
    aliases: [],
  });
  const graph = await api<{ id: string }>(page, "visualization/create", {
    noteId,
    taskId,
    data: input,
  });
  const saved = async (): Promise<Positions> => {
    const { state } = await api<{
      state: {
        items: { kind: string; id: string; x: number; y: number }[];
      };
    }>(page, "relationGraph/get", { noteId, taskId, graphId: graph.id });
    return Object.fromEntries(
      state.items
        .filter(({ kind }) => kind === "node")
        .map(({ id, x, y }) => [id, { x, y }]),
    );
  };
  await page.goto(
    `/t/${taskId}/wiki/${noteId}?graph=${graph.id}#token=e2e-token`,
  );
  const workspace = page.getByRole("region", { name: "ノートの関係図" });
  const canvas = workspace.getByRole("region", { name: "関係図キャンバス" });
  await expect(canvas.locator(".react-flow__node-relation")).toHaveCount(10);
  // 図を広く見るため、左右の一覧を閉じる。
  await workspace
    .getByRole("button", { name: "図と出典の一覧を切り替える" })
    .click();
  return { workspace, canvas, saved };
};

const shown = (canvas: Locator): Promise<Positions> =>
  canvas.evaluate((root) =>
    Object.fromEntries(
      Array.from(
        root.querySelectorAll<HTMLElement>(".react-flow__node-relation"),
        (node) => {
          const at = new DOMMatrix(getComputedStyle(node).transform);
          return [node.dataset.id ?? "", { x: at.e, y: at.f }];
        },
      ),
    ),
  );

/** カードどうし、カードと線の名前、線の名前どうしが重ならず、どの線にも名前が出て、全体が見えている。 */
const expectReadable = async (canvas: Locator) => {
  await expect(canvas.locator(".relation-edge-label")).toHaveCount(
    data.edges.length,
  );
  await expect
    .poll(() =>
      canvas.evaluate((root) => {
        const rects = (selector: string) =>
          Array.from(root.querySelectorAll(selector), (element) => ({
            name: element.textContent,
            box: element.getBoundingClientRect(),
          }));
        const items = [
          ...rects(".react-flow__node-relation"),
          ...rects(".relation-edge-label"),
        ];
        const view = root
          .querySelector(".react-flow")
          ?.getBoundingClientRect() as DOMRect;
        return [
          ...items.flatMap((a, i) =>
            items
              .slice(i + 1)
              .filter(
                ({ box }) =>
                  a.box.left < box.right - 1 &&
                  a.box.right > box.left + 1 &&
                  a.box.top < box.bottom - 1 &&
                  a.box.bottom > box.top + 1,
              )
              .map((b) => `${a.name} と ${b.name}`),
          ),
          ...rects(".react-flow__node")
            .filter(
              ({ box }) =>
                box.left < view.left ||
                box.right > view.right ||
                box.top < view.top ||
                box.bottom > view.bottom,
            )
            .map(({ name }) => `${name} が画面の外`),
        ];
      }),
    )
    .toEqual([]);
};

test("関係図を階層で配置し、配置方法を切り替えて並べ直し、保存した位置を開き直しても保つ", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  const { workspace, canvas, saved } = await setup(page);
  const save = workspace.getByRole("button", { name: "図を保存" });
  const method = workspace.getByRole("combobox", { name: "配置方法" });
  const arrange = workspace.getByRole("button", { name: "自動整列" });

  // 作ったときに階層で配置し、座標を保存している。開いただけでは変更にならない。
  const initial = await saved();
  expect(await shown(canvas)).toEqual(initial);
  expect(initial.web?.x).toBeLessThan(initial.api?.x ?? 0);
  expect(initial.api?.x).toBeLessThan(initial.order?.x ?? 0);
  await expect(save).toBeDisabled();
  await expect(method).toHaveValue("layered");
  await page.screenshot({ path: info.outputPath("layered.png") });
  await expectReadable(canvas);

  await page.getByRole("button", { name: "配置方法の説明" }).hover();
  await expect(page.getByText(/手で動かした位置も変わります/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("help.png") });
  await page.mouse.move(700, 850);

  let previous = initial;
  for (const [label, id] of [
    ["ツリー", "mrtree"],
    ["放射状", "radial"],
    ["ネットワーク", "stress"],
  ] as const) {
    // 配置方法を選んだだけでは動かさない。
    await method.selectOption({ label });
    expect(await shown(canvas)).toEqual(previous);
    await arrange.click();
    await expect.poll(() => shown(canvas)).not.toEqual(previous);
    await expect(save).toBeEnabled();
    await page.screenshot({ path: info.outputPath(`${id}.png`) });
    await expectReadable(canvas);
    previous = await shown(canvas);
  }
  // 保存するまでは、保存済みの位置を変えない。
  expect(await saved()).toEqual(initial);
  await save.click();
  await expect(save).toBeDisabled();
  expect(await saved()).toEqual(previous);

  // 手で動かした位置は、保存して開き直しても保つ。
  const node = canvas.locator('.react-flow__node[data-id="plan"]');
  const box = await node.boundingBox();
  if (box === null) throw new Error("ノードの位置がありません");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await save.click();
  await expect(save).toBeDisabled();
  const moved = await saved();
  expect(moved.plan).not.toEqual(previous.plan);
  expect({ ...moved, plan: previous.plan }).toEqual(previous);
  await page.reload();
  await expect(canvas.locator(".react-flow__node")).toHaveCount(10);
  expect(await shown(canvas)).toEqual(moved);
});

test("並べ直しを待つ間に編集した図は、古い配置で上書きしない", async ({
  page,
}) => {
  const { workspace, canvas } = await setup(page);
  await canvas.getByRole("button", { name: "Web UI", exact: true }).click();
  const before = await shown(canvas);
  // 配置の結果が届く前に編集する。
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  await page.route("**/orpc/relationGraph/arrange", async (route) => {
    held += 1;
    await gate;
    await route.continue();
  });
  const arrange = workspace.getByRole("button", { name: "自動整列" });
  await workspace
    .getByRole("combobox", { name: "配置方法" })
    .selectOption("radial");
  await arrange.click();
  await expect.poll(() => held).toBeGreaterThan(0);
  await expect(arrange).toBeDisabled();
  const name = workspace.getByRole("textbox", { name: "要素の名前" });
  await name.fill("待つ間に付けた名前");
  release();
  await expect(
    workspace.getByText(/並べ直している間に図が変わったため/),
  ).toBeVisible();
  await expect(name).toHaveValue("待つ間に付けた名前");
  expect(await shown(canvas)).toEqual(before);
  await arrange.click();
  await expect.poll(() => shown(canvas)).not.toEqual(before);
  await expect(name).toHaveValue("待つ間に付けた名前");
});

/** 枠が自分のノードをすべて囲み、ほかのノードや枠と重ならない。 */
const expectFramed = async (canvas: Locator) => {
  await expect(canvas.locator(".react-flow__node-frame")).toHaveCount(3);
  await expect
    .poll(() =>
      canvas.evaluate((root, frames) => {
        const box = (id: string) =>
          root
            .querySelector(`.react-flow__node[data-id="${id}"]`)
            ?.getBoundingClientRect() ?? new DOMRect();
        const apart = (a: DOMRect, b: DOMRect) =>
          a.right <= b.left ||
          b.right <= a.left ||
          a.bottom <= b.top ||
          b.bottom <= a.top;
        const ids = Array.from(
          root.querySelectorAll<HTMLElement>(".react-flow__node-relation"),
          (node) => node.dataset.id ?? "",
        );
        return Object.entries(frames).flatMap(([name, members]) => {
          const at = box(`monet-frame:${name}`);
          return [
            ...Object.keys(frames)
              .filter(
                (other) =>
                  other !== name && !apart(at, box(`monet-frame:${other}`)),
              )
              .map((other) => `${name} と ${other}`),
            ...ids
              .filter((id) => {
                const node = box(id);
                return members.includes(id)
                  ? node.left < at.left ||
                      node.right > at.right ||
                      node.top < at.top ||
                      node.bottom > at.bottom
                  : !apart(at, node);
              })
              .map((id) => `${name} の枠と ${id}`),
          ];
        });
      }, frames),
    )
    .toEqual([]);
};

test("枠のある関係図も、どの配置方法でも枠を崩さず、動かした枠の位置を保存して保つ", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  const { workspace, canvas, saved } = await setup(page, framedData);
  const save = workspace.getByRole("button", { name: "図を保存" });
  const warning = workspace.getByText(/別の枠が重なって/);
  const initial = await saved();
  expect(await shown(canvas)).toEqual(initial);
  await expect(save).toBeDisabled();
  await expectFramed(canvas);
  await expectReadable(canvas);
  await page.screenshot({ path: info.outputPath("frames-layered.png") });

  let previous = initial;
  for (const id of ["mrtree", "radial", "stress", "layered"]) {
    await workspace
      .getByRole("combobox", { name: "配置方法" })
      .selectOption(id);
    await workspace.getByRole("button", { name: "自動整列" }).click();
    await expect.poll(() => shown(canvas)).not.toEqual(previous);
    await expectFramed(canvas);
    await expectReadable(canvas);
    await expect(warning).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`frames-${id}.png`) });
    previous = await shown(canvas);
  }

  // 枠ごと手で動かすと、中のノードだけが動く。その位置は開き直しても保つ。
  const title = canvas.getByRole("button", { name: "枠: 外部", exact: true });
  const box = await title.boundingBox();
  if (box === null) throw new Error("枠の位置がありません");
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 10, box.y + box.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  await save.click();
  await expect(save).toBeDisabled();
  const moved = await saved();
  expect(moved.pay).not.toEqual(previous.pay);
  expect({ ...moved, pay: previous.pay }).toEqual(previous);
  await page.reload();
  await expect(canvas.locator(".react-flow__node-frame")).toHaveCount(3);
  expect(await shown(canvas)).toEqual(moved);
});
