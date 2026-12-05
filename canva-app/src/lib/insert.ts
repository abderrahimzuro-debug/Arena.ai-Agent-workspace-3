import { upload, type ImageMimeType } from "@canva/asset";
import { addElementAtCursor, createRichtextRange } from "@canva/design";
import {
  payloadToSvg,
  payloadPlainText,
  sanitizeSvg,
  svgToDataUrl,
  type ArenaPayload,
  type TextBlock,
} from "@arena-canva/shared";
import { svgToPngDataUrl } from "./png.js";
import {
  canRenderAsSvg,
  describeInsertPlan,
  type InsertMode,
  type InsertStep,
} from "./plan.js";

export type { InsertMode, InsertStep };
export { canRenderAsSvg, describeInsertPlan };

export interface InsertResult {
  steps: InsertStep[];
  mode: InsertMode;
}

/**
 * ─── قلب تطبيق Canva: إدراج حمولة Arena في التصميم الحالي ────────────────
 *
 * ثلاث استراتيجيات حسب الحاجة:
 *  1. native — عناصر Canva أصلية قابلة للتحرير:
 *     نص منسق ← richtext (عناوين/قوائم بتنسيق حقيقي)، جدول ← عنصر جدول،
 *     صورة ← رفع ثم إدراج، SVG ← رفع كصورة SVG.
 *  2. svg — تحويل أي شيء (جدول/نص/JSON/كود) إلى SVG صورة واحدة.
 *  3. png — نفس التحويل لكن برسم SVG كـ PNG في المتصفح قبل الرفع.
 *
 * كل الإدراجات تتم عند موضع المؤشر/الصفحة الحالية في محرر Canva عبر
 * addElementAtCursor من @canva/design، والرفع عبر upload من @canva/asset.
 */

const MAX_IMAGE_DATA_URL_BYTES = 10 * 1024 * 1024;

function mimeTypeForUrl(url: string, fallback: ImageMimeType = "image/png"): ImageMimeType {
  if (url.startsWith("data:")) {
    const mime = url.slice(5, url.indexOf(";")).toLowerCase();
    const allowed: ImageMimeType[] = ["image/jpeg", "image/png", "image/svg+xml", "image/webp", "image/heic", "image/tiff"];
    return (allowed as string[]).includes(mime) ? (mime as ImageMimeType) : fallback;
  }
  const clean = url.split("?")[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".png")) return "image/png";
  return fallback;
}

/** رفع صورة (رابط HTTPS عام أو data URL) إلى مكتبة Canva الخاصة بالمستخدم وإدراجها. */
async function insertImageUrlOrData(
  url: string,
  altText: string,
  name: string,
): Promise<void> {
  if (url.startsWith("data:") && url.length > MAX_IMAGE_DATA_URL_BYTES * 1.4) {
    throw new Error("الصورة أكبر من حد Canva لرفع data URL (10MB) — ارفعها عبر الجسر/Connect API بدلاً من ذلك");
  }
  const mimeType = mimeTypeForUrl(url);
  const queued = await upload({
    type: "image",
    url,
    mimeType,
    name: name.slice(0, 255) || "Arena image",
    // thumbnailUrl إلزامي في SDK — نستخدم نفس المصدر كمعاينة.
    thumbnailUrl: url,
    aiDisclosure: "none",
  });
  await queued.whenUploaded();
  await addElementAtCursor({
    type: "image",
    ref: queued.ref,
    altText: { text: altText || name, decorative: false },
  });
}

async function insertSvgMarkup(svg: string, altText: string, name: string): Promise<void> {
  await insertImageUrlOrData(svgToDataUrl(sanitizeSvg(svg)), altText, name);
}

async function insertRichText(blocks: TextBlock[]): Promise<void> {
  const range = createRichtextRange();
  blocks.forEach((block, index) => {
    const isLast = index === blocks.length - 1;
    const { bounds } = range.appendText(isLast ? block.text : `${block.text}\n`);
    switch (block.type) {
      case "heading":
        range.formatParagraph(bounds, {
          fontSize: block.level === 1 ? 44 : block.level === 2 ? 36 : 28,
          fontWeight: "bold",
          textAlign: "start",
        });
        break;
      case "list-item":
        range.formatParagraph(bounds, {
          listLevel: 1,
          listMarker: block.ordered ? "decimal" : "disc",
        });
        break;
      case "quote":
        range.formatParagraph(bounds, { fontStyle: "italic" });
        break;
      case "code":
        range.formatParagraph(bounds, { fontSize: 16 });
        break;
      default:
        break;
    }
  });
  await addElementAtCursor({ type: "richtext", range });
}

async function insertPlainTextAsRichText(text: string): Promise<void> {
  const blocks: TextBlock[] = text.split(/\n{2,}/).map((para) => {
    const trimmed = para.trim();
    if (/^#{1,3}\s/.test(trimmed)) {
      const level = Math.min(3, trimmed.match(/^#+/)?.[0].length ?? 1) as 1 | 2 | 3;
      return { type: "heading" as const, level, text: trimmed.replace(/^#{1,3}\s*/, "") };
    }
    if (/^[-*•]\s/.test(trimmed)) {
      return { type: "list-item" as const, text: trimmed.replace(/^[-*•]\s*/, "") };
    }
    return { type: "paragraph" as const, text: para };
  });
  await insertRichText(blocks.filter((b) => b.text.trim().length > 0));
}

async function insertTableNative(payload: ArenaPayload): Promise<void> {
  if (!payload.table) throw new Error("الحمولة لا تحتوي جدولاً");
  const allRows = [payload.table.headers, ...payload.table.rows];
  await addElementAtCursor({
    type: "table",
    rows: allRows.map((row) => ({
      cells: row.map((value) => ({ type: "string" as const, value: String(value ?? "").slice(0, 10000) })),
    })),
  });
}

async function insertImagePayload(payload: ArenaPayload): Promise<void> {
  const url = payload.imageDataUrl || payload.imageUrl;
  if (!url) throw new Error("الحمولة من نوع image بلا imageUrl/imageDataUrl");
  await insertImageUrlOrData(url, payload.imageAlt || payload.title, payload.title || payload.id);
}

/** الوضع الأصلي: كل جزء يُدرج كعنصر Canva قابل للتحرير قدر الإمكان. */
async function insertNative(payload: ArenaPayload): Promise<void> {
  const errors: string[] = [];

  const tryStep = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  if (payload.richText?.length) {
    await tryStep("النص المنسق", () => insertRichText(payload.richText as TextBlock[]));
  } else if (payload.text || payload.code?.code || payload.json !== undefined) {
    const text = payload.code?.code ?? payload.text ?? JSON.stringify(payload.json, null, 2);
    await tryStep("النص", () => insertPlainTextAsRichText(text));
  }

  if (payload.table && (payload.kind === "table" || payload.kind === "mixed")) {
    await tryStep("الجدول", () => insertTableNative(payload));
  }

  if (payload.kind === "svg" && payload.svg) {
    await tryStep("SVG", () => insertSvgMarkup(payload.svg as string, payload.title, payload.title));
  }

  if (payload.imageUrl || payload.imageDataUrl) {
    await tryStep("الصورة", () => insertImagePayload(payload));
  }

  if (errors.length > 0) {
    throw new Error(`تعذّر إدراج أجزاء: ${errors.join("؛ ")}`);
  }
  if (!payload.text && !payload.richText?.length && !payload.table && !payload.svg && !payload.imageUrl && !payload.imageDataUrl && !payload.code && payload.json === undefined) {
    // احتياطي أخير: نص الحمولة المستخرج
    await insertPlainTextAsRichText(payloadPlainText(payload) || payload.title);
  }
}

/** إدراج كامل لحمولة — نقطة الدخول الوحيدة التي تستخدمها الواجهة. */
export async function insertPayload(
  payload: ArenaPayload,
  mode: InsertMode = "native",
): Promise<InsertResult> {
  const steps = describeInsertPlan(payload, mode);

  if (mode === "svg" || mode === "png") {
    if (payload.kind === "image" && (payload.imageUrl || payload.imageDataUrl)) {
      await insertImagePayload(payload);
      return { steps, mode };
    }
    const svg = payloadToSvg(payload);
    if (mode === "svg") {
      await insertSvgMarkup(svg, payload.title, `${payload.title}.svg`);
    } else {
      const pngDataUrl = await svgToPngDataUrl(svg);
      await insertImageUrlOrData(pngDataUrl, payload.title, `${payload.title}.png`);
    }
    return { steps, mode };
  }

  await insertNative(payload);
  return { steps, mode };
}

/** معاينة نصية قصيرة لحمولة (للقوائم). */
export function payloadPreview(payload: ArenaPayload, maxChars = 240): string {
  if (payload.table) {
    const lines = payload.table.rows.slice(0, 3).map((r) => r.join(" | "));
    return [payload.table.caption ?? payload.title, ...lines].filter(Boolean).join("\n").slice(0, maxChars);
  }
  return payloadPlainText(payload).slice(0, maxChars);
}
