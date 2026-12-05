import type { ArenaPayload, TableData, TextBlock } from "./types.js";
import { payloadPlainText } from "./validation.js";

/**
 * تحويلات SVG نقية (بدون DOM) — تعمل في Node والمتصفح.
 *
 * الغرض: تحويل المخرجات المعقدة (جداول، نصوص منسقة، JSON) إلى SVG واحد
 * يمكن رفعه كأصل صورة إلى Canva (عبر Connect API أو Apps SDK upload)،
 * أو عرضه/تصديره كما هو. التحويل إلى PNG يتم في المتصفح عبر Canvas
 * (راجع canva-app/src/lib/png.ts) لأن Node لا يملك مرسّماً افتراضياً.
 */

export interface SvgRenderOptions {
  width?: number;
  background?: string;
  foreground?: string;
  accent?: string;
  fontFamily?: string;
  title?: string;
}

const DEFAULTS: Required<SvgRenderOptions> = {
  width: 1200,
  background: "#ffffff",
  foreground: "#111827",
  accent: "#7d2ae8", // بنفسجي Canva تقريباً
  fontFamily: "Arial, Helvetica, sans-serif",
  title: "Arena → Canva",
};

/** هروب XML الأساسي — أي نص مستخدم داخل SVG يجب أن يمر من هنا. */
export function escapeXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * تعقيم SVG قبل رفعه إلى Canva: إزالة script/foreignObject وسمات on* وروابط
 * javascript: — وهي عناصر تحظرها Canva أصلاً عند الرفع (راجع وثائق
 * ImageUploadOptions). هذا تعقيم دفاعي وليس محلل XML كامل؛ SVG القادم من
 * Arena عادةً آمن، لكن لا نمرّر محتوى غير موثوق أبداً كما هو.
 */
export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/<animate[\s\S]*?(?:\/>|<\/animate\s*>)/gi, "")
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "$1=\"#\"");
}

function wrapText(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (!paragraph.trim()) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      if ((line + " " + word).trim().length > maxChars && line) {
        out.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function svgOpen(width: number, height: number, o: Required<SvgRenderOptions>): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${o.background}"/>`;
}

/** نص عادي متعدد الأسطر إلى SVG. */
export function textToSvg(text: string, opts: SvgRenderOptions = {}): string {
  const o = { ...DEFAULTS, ...opts };
  const width = o.width;
  const fontSize = 28;
  const lineHeight = 40;
  const padding = 48;
  const maxChars = Math.max(20, Math.floor((width - padding * 2) / (fontSize * 0.58)));
  const lines = wrapText(text, maxChars);
  const height = Math.max(160, padding * 2 + lines.length * lineHeight + 8);
  const body = lines
    .map(
      (line, i) =>
        `<text x="${padding}" y="${padding + fontSize + i * lineHeight}" font-family="${o.fontFamily}" font-size="${fontSize}" fill="${o.foreground}">${escapeXml(line)}</text>`,
    )
    .join("");
  return `${svgOpen(width, height, o)}<title>${escapeXml(o.title)}</title>${body}</svg>`;
}

/** كتل نصية منسقة (عناوين/فقرات/قوائم/كود) إلى SVG مع الحفاظ على التمييز البصري. */
export function richTextToSvg(blocks: TextBlock[], opts: SvgRenderOptions = {}): string {
  const o = { ...DEFAULTS, ...opts };
  const width = o.width;
  const padding = 48;
  let y = padding;
  const parts: string[] = [];
  for (const block of blocks) {
    const isHeading = block.type === "heading";
    const isCode = block.type === "code";
    const fontSize = isHeading ? (block.level === 1 ? 44 : block.level === 2 ? 36 : 30) : isCode ? 22 : 26;
    const lineHeight = Math.round(fontSize * 1.45);
    const prefix = block.type === "list-item" ? (block.ordered ? "• " : "• ") : "";
    const maxChars = Math.max(16, Math.floor((width - padding * 2) / (fontSize * 0.56)));
    const lines = wrapText(prefix + block.text, maxChars);
    const fill = isHeading ? o.accent : o.foreground;
    const weight = isHeading ? "700" : "400";
    for (const [idx, line] of lines.entries()) {
      y += lineHeight;
      parts.push(
        `<text x="${padding + (block.type === "quote" ? 24 : 0)}" y="${y}" font-family="${isCode ? "Consolas, monospace" : o.fontFamily}" font-size="${fontSize}" font-weight="${weight}" fill="${fill}">${escapeXml(line)}</text>`,
      );
      void idx;
    }
    y += block.type === "heading" ? 18 : 10;
  }
  const height = Math.max(160, y + padding);
  return `${svgOpen(width, height, o)}<title>${escapeXml(o.title)}</title>${parts.join("")}</svg>`;
}

/** جدول مهيكل إلى SVG شبكي مع صف ترويسة مميز. */
export function tableToSvg(table: TableData, opts: SvgRenderOptions = {}): string {
  const o = { ...DEFAULTS, ...opts };
  const width = o.width;
  const padding = 40;
  const cols = Math.max(1, table.headers.length);
  const colW = Math.floor((width - padding * 2) / cols);
  const rowH = 52;
  const headerH = 60;
  const captionH = table.caption ? 56 : 0;
  const height = padding * 2 + captionH + headerH + table.rows.length * rowH + 8;

  const cellText = (value: string, x: number, y: number, bold: boolean, fill: string, size: number) => {
    const maxChars = Math.max(4, Math.floor(colW / (size * 0.6)));
    const clipped = value.length > maxChars ? `${value.slice(0, maxChars - 1)}…` : value;
    return `<text x="${x}" y="${y}" font-family="${o.fontFamily}" font-size="${size}" font-weight="${bold ? "700" : "400"}" fill="${fill}">${escapeXml(clipped)}</text>`;
  };

  const parts: string[] = [];
  let y = padding;
  if (table.caption) {
    parts.push(cellText(table.caption, padding, y + 36, true, o.foreground, 30));
    y += captionH;
  }
  // الترويسة
  parts.push(`<rect x="${padding}" y="${y}" width="${colW * cols}" height="${headerH}" fill="${o.accent}"/>`);
  table.headers.forEach((h, c) => {
    parts.push(cellText(h, padding + c * colW + 16, y + 38, true, "#ffffff", 24));
  });
  y += headerH;
  // الصفوف
  table.rows.forEach((row, r) => {
    const bg = r % 2 === 0 ? "#ffffff" : "#f3f4f6";
    parts.push(`<rect x="${padding}" y="${y}" width="${colW * cols}" height="${rowH}" fill="${bg}"/>`);
    row.forEach((cell, c) => {
      parts.push(cellText(String(cell ?? ""), padding + c * colW + 16, y + 34, false, o.foreground, 22));
    });
    y += rowH;
  });
  // حدود الشبكة
  for (let c = 0; c <= cols; c++) {
    const x = padding + c * colW;
    parts.push(`<line x1="${x}" y1="${padding + captionH}" x2="${x}" y2="${y}" stroke="#d1d5db" stroke-width="1"/>`);
  }
  // فواصل أفقية بين الصفوف
  for (let r = 0; r <= table.rows.length; r++) {
    const yy = padding + captionH + headerH + r * rowH;
    parts.push(
      `<line x1="${padding}" y1="${yy}" x2="${padding + colW * cols}" y2="${yy}" stroke="#d1d5db" stroke-width="1"/>`,
    );
  }
  parts.push(
    `<rect x="${padding}" y="${padding + captionH}" width="${colW * cols}" height="${headerH + table.rows.length * rowH}" fill="none" stroke="#d1d5db" stroke-width="1"/>`,
  );
  return `${svgOpen(width, height, o)}<title>${escapeXml(table.caption ?? o.title)}</title>${parts.join("")}</svg>`;
}

/**
 * تحويل أي حمولة إلى SVG:
 *  svg ← كما هو (معقّم) | table ← شبكة | richtext ← كتل منسقة | الباقي ← نص
 */
export function payloadToSvg(payload: ArenaPayload, opts: SvgRenderOptions = {}): string {
  if (payload.kind === "svg" && payload.svg) return sanitizeSvg(payload.svg);
  if (payload.svg && payload.kind === "mixed" && !payload.table && !payload.text && !payload.richText) {
    return sanitizeSvg(payload.svg);
  }
  if (payload.table && (payload.kind === "table" || payload.kind === "mixed")) {
    return tableToSvg(payload.table, opts);
  }
  if (payload.richText?.length) return richTextToSvg(payload.richText, opts);
  const text =
    payload.code?.code ??
    payload.text ??
    payloadPlainText(payload) ??
    payload.title;
  return textToSvg(text, { ...opts, title: payload.title || opts.title });
}

/** SVG إلى data URL (base64) — الشكل الذي تقبله Canva Apps SDK upload مباشرة. */
export function svgToDataUrl(svg: string): string {
  const clean = sanitizeSvg(svg);
  if (typeof Buffer !== "undefined") {
    return `data:image/svg+xml;base64,${Buffer.from(clean, "utf-8").toString("base64")}`;
  }
  const b64 = btoa(unescape(encodeURIComponent(clean)));
  return `data:image/svg+xml;base64,${b64}`;
}
