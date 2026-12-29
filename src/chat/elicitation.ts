import { z } from "zod";

export const ELICITATION_TOOL = "CodexMcpElicitation";
const option = z.object({
  label: z.string(),
  value: z.union([z.string(), z.boolean()]),
});

/** Computer Use がアクセスを求めているアプリ。Provider が照合できた要求にだけ付ける。 */
export const computerUseApp = z.object({
  /** macOS の bundle ID。許可はこの値だけで区別し、表示名は使わない。 */
  id: z.string(),
  name: z.string(),
  risk: z.enum(["low", "high"]),
  /** Codex がアプリについて知らせた注意。 */
  warning: z.string().optional(),
});
export type ComputerUseApp = z.infer<typeof computerUseApp>;

export const elicitationForm = z.object({
  server: z.string(),
  message: z.string(),
  /** 「この会話では許可」を選べるアプリ。無ければ毎回確認する。 */
  app: computerUseApp.optional(),
  fields: z.array(
    z.object({ key: z.string(), label: z.string(), options: z.array(option) }),
  ),
});
export type ElicitationForm = z.infer<typeof elicitationForm>;

const fieldSchema = z.object({
  title: z.string().nullish(),
  description: z.string().nullish(),
  type: z.enum(["boolean", "string"]),
  enum: z.array(z.string()).nullish(),
  enumNames: z.array(z.string()).nullish(),
  oneOf: z.array(z.object({ const: z.string(), title: z.string() })).nullish(),
});
const request = z.object({
  mode: z.enum(["form", "openai/form", "openaiForm"]),
  serverName: z.string().min(1),
  message: z.string().min(1),
  requestedSchema: z.object({
    type: z.literal("object"),
    properties: z.record(z.string(), fieldSchema).default({}),
    required: z.array(z.string()).nullish(),
  }),
});

// アプリ操作の確認で使う選択式だけを扱う。既定値は採用せず、毎回明示的に選んでもらう。
export function readElicitation(raw: unknown): ElicitationForm | undefined {
  const parsed = request.safeParse(raw);
  if (!parsed.success) return;
  const {
    serverName,
    message,
    requestedSchema: { properties, required },
  } = parsed.data;
  if (required?.some((key) => !Object.hasOwn(properties, key))) return;
  const fields: ElicitationForm["fields"] = [];
  for (const [key, field] of Object.entries(properties)) {
    if (!key || ["__proto__", "constructor", "prototype"].includes(key)) return;
    const options =
      field.type === "boolean"
        ? [
            { label: "はい", value: true },
            { label: "いいえ", value: false },
          ]
        : (field.oneOf?.map((o) => ({ value: o.const, label: o.title })) ??
          field.enum?.map((value, i) => ({
            value,
            label: field.enumNames?.[i] ?? value,
          })));
    if (!options?.length) return;
    fields.push({
      key,
      label: [field.title ?? key, field.description]
        .filter(Boolean)
        .join(" — "),
      options,
    });
  }
  return { server: serverName, message, fields };
}

/** 実行中の MCP ツール。Codex が item/started で知らせた内容で、MCP サーバは書き換えられない。 */
export type ActiveMcpCall = { server: string; pluginId: string | undefined };

const COMPUTER_USE_SERVER = "cua_repl";
const COMPUTER_USE_PLUGIN = "unified-computer-use@openai-bundled";

/**
 * アプリへのアクセスの確認の形。知らない項目が 1 つでもあれば、録音や重要操作など
 * 別種の確認かもしれないので、アプリへのアクセスだけの確認とはみなさない。
 */
const appAccessRequest = z.strictObject({
  threadId: z.string(),
  turnId: z.string().min(1),
  serverName: z.literal(COMPUTER_USE_SERVER),
  environmentId: z.string().nullish(),
  mode: z.literal("form"),
  message: z.string(),
  requestedSchema: z.strictObject({
    $schema: z.string().nullish(),
    type: z.literal("object"),
    properties: z.strictObject({}),
    required: z.array(z.string()).max(0).nullish(),
  }),
  _meta: z.strictObject({
    callId: z.string().min(1),
    tool_call_id: z.string().optional(),
    codex_approval_kind: z.literal("mcp_tool_call"),
    connector_id: z.literal("computer-use"),
    connector_name: z.literal("Computer Use"),
    // Codex が会話の間の許可を認めている要求だけを対象にする
    persist: z.array(z.string()).refine((scopes) => scopes.includes("session")),
    riskLevel: z.enum(["low", "high"]),
    subtitle: z.string().nullish(),
    tool_name: z.enum([
      "click",
      "drag",
      "get_app_state",
      "paste",
      "perform_secondary_action",
      "press_key",
      "scroll",
      "select_text",
      "set_value",
      "type_text",
    ]),
    // bundle ID だけを受け付ける（パスや表示名では、同じアプリと言い切れない）
    tool_params: z.strictObject({
      app: z
        .string()
        .max(255)
        .regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/),
    }),
    tool_params_display: z.tuple([
      z.strictObject({
        name: z.literal("app"),
        display_name: z.string(),
        value: z.string(),
      }),
    ]),
    "x-codex-turn-metadata": z.unknown().optional(),
  }),
});

/** 制御文字や書字方向の指定で、表示を偽れない文字列か。 */
const isPlainText = (text: string, max: number): boolean =>
  text.trim() !== "" && text.length <= max && !/\p{C}/u.test(text);

/**
 * Codex の Computer Use によるアプリへのアクセスの確認なら、対象のアプリを返す。
 * 要求の自己申告だけでなく、Codex が知らせた実行中のツールとも照合する。
 * 識別できなければ undefined（毎回確認する）。
 */
export function readComputerUseApp(
  raw: unknown,
  turnId: string | undefined,
  activeCall: (callId: string) => ActiveMcpCall | undefined,
): ComputerUseApp | undefined {
  const parsed = appAccessRequest.safeParse(raw);
  if (!parsed.success || parsed.data.turnId !== turnId) return;
  const meta = parsed.data._meta;
  const call = activeCall(meta.callId);
  if (
    call?.server !== COMPUTER_USE_SERVER ||
    call.pluginId !== COMPUTER_USE_PLUGIN
  )
    return;
  if (meta.tool_call_id !== undefined && meta.tool_call_id !== meta.callId)
    return;
  const id = meta.tool_params.app;
  const name = meta.tool_params_display[0].value;
  // 文面は許可の根拠にしない。決まった文面と違えば、別のことを尋ねているとみなして確認する
  if (parsed.data.message !== `Allow Computer Use to use "${name}"?`) return;
  const warning = meta.subtitle ?? undefined;
  // 注意を見せられないまま、会話の間の許可を選ばせない
  if (warning !== undefined && !isPlainText(warning, 1000)) return;
  return {
    id,
    name: isPlainText(name, 100) ? name : id,
    risk: meta.riskLevel,
    ...(warning === undefined ? {} : { warning }),
  };
}

export function elicitationContent(form: ElicitationForm, answers: unknown) {
  const values = z.record(z.string(), z.string()).safeParse(answers);
  if (!values.success) return;
  const content: Record<string, string | boolean> = {};
  for (const field of form.fields) {
    const chosen = field.options.find(
      (_, index) => String(index) === values.data[field.key],
    );
    if (!chosen) return;
    content[field.key] = chosen.value;
  }
  return content;
}
