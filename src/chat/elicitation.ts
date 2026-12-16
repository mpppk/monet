import { z } from "zod";

export const ELICITATION_TOOL = "CodexMcpElicitation";
const option = z.object({
  label: z.string(),
  value: z.union([z.string(), z.boolean()]),
});
export const elicitationForm = z.object({
  server: z.string(),
  message: z.string(),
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
