import {
  createId,
  type ArenaPayload,
  type PayloadKind,
  type TableData,
  type TextBlock,
  type ValidationResult,
} from "./types.js";

const KINDS: PayloadKind[] = [
  "text",
  "richtext",
  "table",
  "image",
  "svg",
  "json",
  "code",
  "mixed",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function toStringArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.map((x) => (x === null || x === undefined ? "" : String(x)));
}

function normalizeTable(raw: unknown, errors: string[]): TableData | undefined {
  if (!isRecord(raw)) {
    errors.push("table: يجب أن يكون كائناً فيه headers و rows");
    return undefined;
  }
  const headers = toStringArray(raw["headers"]) ?? [];
  const rawRows = Array.isArray(raw["rows"]) ? raw["rows"] : [];
  const rows = rawRows.map((r) => {
    const cells = toStringArray(r);
    return cells ?? [String(r ?? "")];
  });
  if (headers.length === 0 && rows.length === 0) {
    errors.push("table: الجدول فارغ (لا headers ولا rows)");
    return undefined;
  }
  // توحيد عدد الأعمدة: الترويسة (إن وجدت) تحدّد العرض، وإلا أطول صف.
  // الخلايا الناقصة تُحشى بفراغ والزائدة تُقصّ حتى يستقر شكل الجدول.
  const width =
    headers.length > 0 ? headers.length : Math.max(...rows.map((r) => r.length), 1);
  const pad = (arr: string[]) => {
    const out = arr.slice(0, width);
    while (out.length < width) out.push("");
    return out;
  };
  const table: TableData = { headers: pad(headers), rows: rows.map(pad) };
  if (typeof raw["caption"] === "string") table.caption = raw["caption"];
  return table;
}

function normalizeRichText(raw: unknown, errors: string[]): TextBlock[] | undefined {
  if (!Array.isArray(raw)) {
    errors.push("richText: يجب أن يكون مصفوفة كتل");
    return undefined;
  }
  const blocks: TextBlock[] = [];
  for (const b of raw) {
    if (!isRecord(b) || typeof b["text"] !== "string") continue;
    const type = ["paragraph", "heading", "list-item", "quote", "code"].includes(
      String(b["type"]),
    )
      ? (b["type"] as TextBlock["type"])
      : "paragraph";
    const block: TextBlock = { type, text: b["text"] };
    if (b["level"] === 1 || b["level"] === 2 || b["level"] === 3) block.level = b["level"];
    if (typeof b["ordered"] === "boolean") block.ordered = b["ordered"];
    blocks.push(block);
  }
  return blocks.length > 0 ? blocks : undefined;
}

/** استنتاج النوع من الحقول الموجودة عند غياب kind أو عند kind=mixed. */
export function inferKind(p: Partial<ArenaPayload>): PayloadKind {
  const present: PayloadKind[] = [];
  if (p.table) present.push("table");
  if (p.svg) present.push("svg");
  if (p.imageUrl || p.imageDataUrl) present.push("image");
  if (p.code?.code) present.push("code");
  if (p.json !== undefined) present.push("json");
  if (p.richText && p.richText.length > 0) present.push("richtext");
  if (p.text) present.push("text");
  if (present.length === 0) return "text";
  if (present.length > 1) return "mixed";
  return present[0] as PayloadKind;
}

/**
 * تحقق وتطبيع أي مدخل قادم من الشبكة/الإضافة/أداة MCP إلى ArenaPayload سليم.
 * لا يرمي استثناءات أبداً — يعيد { ok:false, errors } عند وجود مشكلة.
 */
export function validateArenaPayload(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["الحمولة يجب أن تكون كائن JSON"] };

  const payload: ArenaPayload = {
    id: typeof input["id"] === "string" && input["id"] ? (input["id"] as string) : createId(),
    kind: "text",
    title: typeof input["title"] === "string" ? (input["title"] as string) : "",
    createdAt:
      typeof input["createdAt"] === "string" ? (input["createdAt"] as string) : new Date().toISOString(),
    source: ["arena", "mcp", "manual", "canva-app", "chrome-extension"].includes(
      String(input["source"]),
    )
      ? (input["source"] as ArenaPayload["source"])
      : "arena",
  };

  if (typeof input["text"] === "string") payload.text = input["text"];
  if (typeof input["html"] === "string") payload.html = (input["html"] as string).slice(0, 2_000_000);
  if (typeof input["imageUrl"] === "string") payload.imageUrl = input["imageUrl"];
  if (typeof input["imageDataUrl"] === "string") payload.imageDataUrl = input["imageDataUrl"];
  if (typeof input["imageAlt"] === "string") payload.imageAlt = input["imageAlt"];
  if (typeof input["svg"] === "string") payload.svg = input["svg"];
  if (input["json"] !== undefined) payload.json = input["json"];
  if (typeof input["width"] === "number") payload.width = input["width"];
  if (typeof input["height"] === "number") payload.height = input["height"];
  if (isRecord(input["meta"])) payload.meta = input["meta"] as Record<string, unknown>;

  if (input["table"] !== undefined) {
    const table = normalizeTable(input["table"], errors);
    if (table) payload.table = table;
  }
  if (input["richText"] !== undefined) {
    const rich = normalizeRichText(input["richText"], errors);
    if (rich) payload.richText = rich;
  }
  if (isRecord(input["code"]) && typeof input["code"]["code"] === "string") {
    payload.code = { code: input["code"]["code"] };
    if (typeof input["code"]["language"] === "string") {
      payload.code.language = input["code"]["language"] as string;
    }
  }

  const declared = typeof input["kind"] === "string" ? (input["kind"] as string) : "";
  payload.kind = KINDS.includes(declared as PayloadKind)
    ? (declared as PayloadKind)
    : inferKind(payload);
  if (payload.kind === "mixed") payload.kind = "mixed";

  // التحقق من وجود محتوى فعلي يطابق النوع.
  const hasText = Boolean(payload.text?.trim());
  const hasRich = Boolean(payload.richText?.length);
  const hasTable = Boolean(payload.table);
  const hasImage = Boolean(payload.imageUrl || payload.imageDataUrl);
  const hasSvg = Boolean(payload.svg?.trim());
  const hasCode = Boolean(payload.code?.code?.trim());
  const hasJson = payload.json !== undefined;

  switch (payload.kind) {
    case "text":
      if (!hasText && !hasRich) errors.push("kind=text يتطلب حقل text");
      break;
    case "richtext":
      if (!hasRich && !hasText) errors.push("kind=richtext يتطلب حقل richText");
      break;
    case "table":
      if (!hasTable) errors.push("kind=table يتطلب حقل table {headers, rows}");
      break;
    case "image":
      if (!hasImage) errors.push("kind=image يتطلب imageUrl أو imageDataUrl");
      break;
    case "svg":
      if (!hasSvg) errors.push("kind=svg يتطلب حقل svg");
      else if (!/<svg[\s>]/i.test(payload.svg as string)) errors.push("حقل svg لا يحتوي وسم <svg>");
      break;
    case "code":
      if (!hasCode && !hasText) errors.push("kind=code يتطلب حقل code.code أو text");
      break;
    case "json":
      if (!hasJson) errors.push("kind=json يتطلب حقل json");
      break;
    case "mixed":
      if (!(hasText || hasRich || hasTable || hasImage || hasSvg || hasCode || hasJson)) {
        errors.push("kind=mixed لا يحتوي أي محتوى فعلي");
      }
      break;
  }

  if (errors.length > 0) return { ok: false, errors };

  if (!payload.title) {
    payload.title =
      payload.table?.caption ||
      payload.text?.trim().split("\n")[0]?.slice(0, 80) ||
      payload.richText?.[0]?.text.slice(0, 80) ||
      payload.code?.code.split("\n")[0]?.slice(0, 80) ||
      `${payload.kind} payload`;
  }
  // kind=text مع richText فقط: اعتبره richtext فعلياً.
  if (payload.kind === "text" && !hasText && hasRich) payload.kind = "richtext";
  if (payload.kind === "text" && hasText && hasTable) payload.kind = "mixed";

  return { ok: true, value: payload };
}

/** استخراج النص العادي الكامل من أي حمولة (للعرض والبحث). */
export function payloadPlainText(p: ArenaPayload): string {
  const parts: string[] = [];
  if (p.text) parts.push(p.text);
  if (p.richText) parts.push(p.richText.map((b) => b.text).join("\n"));
  if (p.code?.code) parts.push(p.code.code);
  if (p.table) {
    const lines = [p.table.headers.join(" | "), ...p.table.rows.map((r) => r.join(" | "))];
    parts.push(lines.join("\n"));
  }
  if (p.json !== undefined) parts.push(JSON.stringify(p.json, null, 2));
  if (p.imageAlt) parts.push(p.imageAlt);
  return parts.join("\n").trim();
}
