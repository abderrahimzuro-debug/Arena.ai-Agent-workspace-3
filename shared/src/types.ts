/**
 * الأنواع المشتركة بين كل مكونات مشروع Arena ↔ Canva.
 *
 * مصدر واحد للحقيقة (single source of truth) لشكل الحمولة التي تنتقل بين:
 *  - إضافة Chrome (تلتقط مخرجات محادثة Arena)
 *  - خادم MCP / الجسر (Bridge) المحلي
 *  - تطبيق Canva المصغر (يدرج المحتوى في التصميم)
 *  - أدوات MCP التي تستدعي Canva Connect API
 */

/** نوع المحتوى الذي تحمله الحمولة. */
export type PayloadKind =
  | "text"
  | "richtext"
  | "table"
  | "image"
  | "svg"
  | "json"
  | "code"
  | "mixed";

/** منشأ الحمولة. */
export type PayloadSource = "arena" | "mcp" | "manual" | "canva-app" | "chrome-extension";

/** كتلة نصية منسقة واحدة (فقرة / عنوان / قائمة / اقتباس / كود). */
export interface TextBlock {
  type: "paragraph" | "heading" | "list-item" | "quote" | "code";
  text: string;
  /** مستوى العنوان 1..3 عند type === "heading" */
  level?: 1 | 2 | 3;
  /** عند type === "list-item": هل القائمة مرقمة؟ */
  ordered?: boolean;
}

/** بيانات جدول مهيكلة. */
export interface TableData {
  caption?: string;
  headers: string[];
  rows: string[][];
}

/**
 * حمولة موحدة (Envelope) تنقل أي مخرج من Arena إلى Canva.
 *
 * كل الحقول اختيارية عدا id/kind/title/createdAt/source، لكن التحقق
 * (validation.ts) يفرض وجود محتوى فعلي يطابق النوع المعلن.
 */
export interface ArenaPayload {
  /** معرّف فريد (UUID). يُولّد تلقائياً عند الإنشاء إن غاب. */
  id: string;
  kind: PayloadKind;
  /** عنوان قصير معروض في القوائم. */
  title: string;
  /** ISO-8601 */
  createdAt: string;
  source: PayloadSource;

  /** نص عادي (kind: text | code عند غياب code). */
  text?: string;
  /** كتل نصية منسقة (kind: richtext). */
  richText?: TextBlock[];
  /** HTML المصدر إن توفر (للعرض/الأرشفة فقط — لا يُحقن أبداً كما هو). */
  html?: string;

  /** جدول مهيكل (kind: table). */
  table?: TableData;

  /** صورة: رابط خارجي HTTPS أو data URL. */
  imageUrl?: string;
  imageDataUrl?: string;
  imageAlt?: string;
  width?: number;
  height?: number;

  /** كود SVG كامل (kind: svg). */
  svg?: string;

  /** بيانات JSON خام (kind: json). */
  json?: unknown;

  /** مقطع كود (kind: code). */
  code?: { language?: string; code: string };

  /** بيانات وصفية حرة (مصدر الرسالة، النموذج، اللغة...). */
  meta?: Record<string, unknown>;
}

/** غلاف الشبكة الموحد الذي ترسله إضافة Chrome إلى الجسر. */
export interface BridgeEnvelope {
  version: 1;
  payload: ArenaPayload;
}

export type PayloadStatus = "pending" | "inserted" | "failed" | "archived";

/** حمولة محفوظة في قائمة الجسر مع حالتها وعدد محاولات التسليم. */
export interface QueuedPayload {
  payload: ArenaPayload;
  status: PayloadStatus;
  attempts: number;
  enqueuedAt: string;
  updatedAt: string;
  lastError?: string;
}

/** نتيجة التحقق من حمولة واردة. */
export type ValidationResult =
  | { ok: true; value: ArenaPayload }
  | { ok: false; errors: string[] };

/** مرجع أصل (Asset) في Canva عبر Connect API. */
export interface CanvaAssetRef {
  id: string;
  name?: string;
  /** رابط الملف إن وفرته Canva (قد يكون مؤقتاً). */
  url?: string;
  thumbnailUrl?: string;
  assetType?: string;
}

/** ملخص تصميم Canva كما يرجع من Connect API. */
export interface CanvaDesignSummary {
  id: string;
  title?: string;
  designType?: string;
  /** رابط فتح التصميم في محرر Canva. */
  url?: string;
  thumbnailUrl?: string;
  createdAt?: number;
  updatedAt?: number;
}

/** مهمة تصدير (Export job) في Connect API. */
export interface CanvaExportJob {
  id: string;
  status: "in_progress" | "failed" | "success" | string;
  /** روابط التنزيل الجاهزة عند الاكتمال. */
  urls?: string[];
  error?: string;
}

export type CanvaExportFormat = "png" | "jpg" | "pdf" | "svg" | "gif" | "mp4";

/** توليد معرّف فريد — يعمل في Node >=19 والمتصفحات الحديثة. */
export function createId(prefix = "pl"): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

/** بصمة سريعة (hash) لنص — لإزالة التكرار في الإضافة والجسر. */
export function simpleHash(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}
