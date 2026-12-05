import type { CanvaAssetRef, CanvaDesignSummary, CanvaExportFormat, CanvaExportJob } from "@arena-canva/shared";
import type { TokenStore } from "./token-store.js";

export class CanvaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "CanvaApiError";
  }
}

export interface CanvaClientOptions {
  apiBaseUrl: string;
  tokenStore: TokenStore;
  fetchFn?: typeof fetch;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Json = Record<string, unknown>;

function asRecord(v: unknown): Json {
  return typeof v === "object" && v !== null ? (v as Json) : {};
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" ? v : undefined;
}

/** تطبيع شكل أصل Canva (قد يصل مغلفاً في asset أو مباشراً). */
export function normalizeAsset(raw: unknown): CanvaAssetRef {
  const root = asRecord(raw);
  const asset = asRecord(root["asset"] ?? root);
  const thumb = asRecord(asset["thumbnail"]);
  return {
    id: String(asset["id"] ?? ""),
    name: str(asset["name"]),
    url: str(asset["url"]),
    thumbnailUrl: str(thumb["url"]) ?? str(asset["thumbnail_url"]),
    assetType: str(asset["asset_type"]) ?? str(asset["type"]),
  };
}

export function normalizeDesign(raw: unknown): CanvaDesignSummary {
  const root = asRecord(raw);
  const design = asRecord(root["design"] ?? root);
  const thumb = asRecord(design["thumbnail"]);
  const dt = asRecord(design["design_type"]);
  return {
    id: String(design["id"] ?? ""),
    title: str(design["title"]),
    designType: str(dt["type"]) ?? str(design["design_type"]),
    url: str(design["url"]) ?? str(design["view_url"]) ?? str(design["edit_url"]),
    thumbnailUrl: str(thumb["url"]) ?? str(design["thumbnail_url"]),
    createdAt: num(design["created_at"]) ?? num(design["createdAt"]),
    updatedAt: num(design["updated_at"]) ?? num(design["updatedAt"]),
  };
}

export function normalizeExportJob(raw: unknown): CanvaExportJob {
  const root = asRecord(raw);
  const job = asRecord(root["job"] ?? root);
  const urlsRaw = job["urls"];
  const urls = Array.isArray(urlsRaw) ? urlsRaw.filter((u): u is string => typeof u === "string") : undefined;
  const err = asRecord(job["error"]);
  return {
    id: String(job["id"] ?? ""),
    status: String(job["status"] ?? "unknown"),
    urls,
    error: str(job["error"]) ?? str(err["message"]),
  };
}

/**
 * عميل Canva Connect API (REST).
 *
 * يضيف Bearer token تلقائياً، وعند 401 يجدد الرمز مرة واحدة ويعيد المحاولة،
 * وعند 429/5xx يعيد المحاولة بتراجع أسي قصير. كل الاستجابات تُطبَّع إلى
 * الأنواع المشتركة حتى لا يتسرب شكل Canva الخام إلى بقية المشروع.
 */
export class CanvaClient {
  private readonly fetchFn: typeof fetch;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: CanvaClientOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.maxRetries = opts.maxRetries ?? 3;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private url(path: string, query?: Record<string, string | number | undefined>): string {
    const u = new URL(`${this.opts.apiBaseUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== "") u.searchParams.set(k, String(v));
      }
    }
    return u.toString();
  }

  async request<T = unknown>(
    path: string,
    init: { method?: string; body?: unknown; query?: Record<string, string | number | undefined>; headers?: Record<string, string> } = {},
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const token = await this.opts.tokenStore.getAccessToken();
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      };
      let body: string | FormData | Blob | undefined;
      if (init.body instanceof FormData || init.body instanceof Blob) {
        body = init.body;
      } else if (init.body !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(init.body);
      }
      let res: Response;
      try {
        res = await this.fetchFn(this.url(path, init.query), {
          method: init.method ?? "GET",
          headers,
          body,
        });
      } catch (err) {
        lastError = err;
        if (attempt < this.maxRetries) {
          await this.sleep(this.retryBaseDelayMs * 2 ** attempt);
          continue;
        }
        throw err;
      }
      if (res.ok) {
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }
      const errBody = (await res.json().catch(async () => {
        try { return await res.text(); } catch { return undefined; }
      })) as unknown;
      // 401 ⇒ الرمز انتهى رغم كل شيء: تجديد قسري مرة واحدة ثم إعادة.
      if (res.status === 401 && attempt === 0) {
        await this.opts.tokenStore.getAccessToken(true);
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
        await this.sleep(this.retryBaseDelayMs * 2 ** attempt);
        continue;
      }
      const msg =
        (asRecord(errBody)["message"] as string | undefined) ??
        (asRecord(errBody)["error"] as string | undefined) ??
        res.statusText;
      throw new CanvaApiError(`Canva API ${init.method ?? "GET"} ${path} فشل (${res.status}): ${msg}`, res.status, errBody);
    }
    throw lastError instanceof Error ? lastError : new Error("Canva API: استنفدت المحاولات");
  }

  // ── Designs ────────────────────────────────────────────────────────────────

  async searchDesigns(params: { query?: string; continuation?: string; limit?: number } = {}): Promise<{
    items: CanvaDesignSummary[];
    continuation?: string;
  }> {
    const raw = await this.request<Json>("/designs", {
      query: { query: params.query, continuation: params.continuation },
    });
    const itemsRaw = Array.isArray(raw["items"]) ? raw["items"] : [];
    const items = itemsRaw.map(normalizeDesign).filter((d) => d.id);
    const sliced = params.limit ? items.slice(0, params.limit) : items;
    return { items: sliced, continuation: str(raw["continuation"]) };
  }

  async getDesign(designId: string): Promise<CanvaDesignSummary> {
    const raw = await this.request<Json>(`/designs/${encodeURIComponent(designId)}`);
    return normalizeDesign(raw);
  }

  /**
   * إنشاء تصميم جديد.
   * - preset: قالب جاهز من Canva (مثل "instagram_post")
   * - custom: أبعاد مخصصة بالبكسل
   */
  async createDesign(params: { preset?: string; width?: number; height?: number; title?: string } = {}): Promise<CanvaDesignSummary> {
    const designType = params.preset
      ? { type: "preset", preset: params.preset }
      : { type: "custom", width: params.width ?? 1080, height: params.height ?? 1080 };
    const raw = await this.request<Json>("/designs", {
      method: "POST",
      body: { design_type: designType, ...(params.title ? { title: params.title } : {}) },
    });
    return normalizeDesign(raw);
  }

  // ── Assets ─────────────────────────────────────────────────────────────────

  /** إنشاء أصل من رابط عام (Canva يجلب الملف من URL). */
  async createAssetFromUrl(params: { name: string; url: string }): Promise<CanvaAssetRef & { jobId?: string }> {
    const raw = await this.request<Json>("/url-asset-uploads", {
      method: "POST",
      body: { name: params.name, url: params.url },
    });
    const job = asRecord(raw["job"]);
    const jobId = str(job["id"]);
    if (job["asset"]) return { ...normalizeAsset({ asset: job["asset"] }), jobId };
    if (!jobId) throw new Error("Canva لم يُرجع معرّف مهمة رفع الرابط");
    return this.waitForAssetUpload(jobId, undefined, undefined, true);
  }

  async getAsset(assetId: string): Promise<CanvaAssetRef> {
    const raw = await this.request<Json>(`/assets/${encodeURIComponent(assetId)}`);
    return normalizeAsset(raw);
  }

  /**
   * رفع ملف ثنائي (صورة/SVG) عبر asset-uploads كـ octet-stream ثم انتظار
   * اكتمال مهمة الرفع. هذا هو المسار الذي يرفع به الجسر SVG المحوّل
   * من نصوص/جداول Arena دون الحاجة إلى رابط عام.
   */
  async uploadAssetBinary(params: {
    name: string;
    data: Buffer | Uint8Array | string;
    mimeType?: string;
    waitForCompletion?: boolean;
    pollIntervalMs?: number;
    timeoutMs?: number;
  }): Promise<CanvaAssetRef & { jobId?: string }> {
    const bytes = typeof params.data === "string" ? Buffer.from(params.data, "utf-8") : Buffer.from(params.data);
    const name = Array.from(params.name).slice(0, 50).join("") || "Arena asset";
    const raw = await this.request<Json>("/asset-uploads", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Asset-Upload-Metadata": JSON.stringify({ name_base64: Buffer.from(name, "utf8").toString("base64") }),
      },
      body: new Blob([bytes]),
    });
    const job = asRecord(asRecord(raw)["job"] ?? raw);
    const jobId = str(job["id"]);
    const inlineAsset = asRecord(job["asset"]);
    if (str(inlineAsset["id"])) return { ...normalizeAsset({ asset: inlineAsset }), jobId };
    if (params.waitForCompletion === false || !jobId) {
      return { id: "", name: params.name, jobId };
    }
    return this.waitForAssetUpload(jobId, params.pollIntervalMs, params.timeoutMs);
  }

  async getAssetUploadJob(jobId: string, viaUrl = false): Promise<{ status: string; asset?: CanvaAssetRef; error?: string }> {
    const endpoint = viaUrl ? "url-asset-uploads" : "asset-uploads";
    const raw = await this.request<Json>(`/${endpoint}/${encodeURIComponent(jobId)}`);
    const job = asRecord(asRecord(raw)["job"] ?? raw);
    const status = String(job["status"] ?? "unknown");
    const result: { status: string; asset?: CanvaAssetRef; error?: string } = { status };
    if (job["asset"]) result.asset = normalizeAsset({ asset: job["asset"] });
    if (typeof job["error"] === "string") result.error = job["error"];
    else if (job["error"]) result.error = str(asRecord(job["error"])["message"]);
    return result;
  }

  async waitForAssetUpload(
    jobId: string,
    pollIntervalMs = 1500,
    timeoutMs = 120_000,
    viaUrl = false,
  ): Promise<CanvaAssetRef & { jobId: string }> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const job = await this.getAssetUploadJob(jobId, viaUrl);
      if (job.status === "success" || job.status === "completed") {
        if (!job.asset?.id) throw new Error("اكتمل رفع الأصل في Canva دون معرّف أصل");
        return { ...job.asset, jobId };
      }
      if (job.status === "failed") {
        throw new CanvaApiError(`فشل رفع الأصل إلى Canva: ${job.error ?? "unknown"}`, 502);
      }
      if (Date.now() > deadline) throw new Error(`انتهت مهلة انتظار رفع الأصل (job ${jobId})`);
      await this.sleep(pollIntervalMs);
    }
  }

  // ── Exports ────────────────────────────────────────────────────────────────

  async exportDesign(params: {
    designId: string;
    format: CanvaExportFormat;
    quality?: number;
    pages?: number[];
  }): Promise<CanvaExportJob> {
    const format: Json = { type: params.format };
    if ((params.format === "png" || params.format === "jpg") && params.quality) {
      format["quality"] = params.quality;
    }
    if (params.pages && params.pages.length > 0) format["pages"] = params.pages;
    const raw = await this.request<Json>("/exports", {
      method: "POST",
      body: { design_id: params.designId, format },
    });
    return normalizeExportJob(raw);
  }

  async getExport(jobId: string): Promise<CanvaExportJob> {
    const raw = await this.request<Json>(`/exports/${encodeURIComponent(jobId)}`);
    return normalizeExportJob(raw);
  }

  /** إنشاء تصدير وانتظاره حتى الاكتمال (مع مهلة). */
  async exportAndWait(
    params: { designId: string; format: CanvaExportFormat; quality?: number; pages?: number[] },
    opts: { pollIntervalMs?: number; timeoutMs?: number } = {},
  ): Promise<CanvaExportJob> {
    const pollIntervalMs = opts.pollIntervalMs ?? 2000;
    const timeoutMs = opts.timeoutMs ?? 180_000;
    let job = await this.exportDesign(params);
    const deadline = Date.now() + timeoutMs;
    while (job.status !== "success" && job.status !== "failed") {
      if (Date.now() > deadline) throw new Error(`انتهت مهلة التصدير (job ${job.id})`);
      await this.sleep(pollIntervalMs);
      job = await this.getExport(job.id);
    }
    if (job.status === "failed") {
      throw new CanvaApiError(`فشل تصدير التصميم: ${job.error ?? "unknown"}`, 502);
    }
    return job;
  }
}
