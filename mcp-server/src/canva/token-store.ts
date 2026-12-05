import fs from "node:fs";
import path from "node:path";
import type { TokenSet } from "./auth.js";
import { refreshAccessToken } from "./auth.js";

export type Refresher = (previous: TokenSet) => Promise<TokenSet>;

/**
 * مخزن رموز OAuth على القرص مع تجديد تلقائي عند الانتهاء.
 *
 * - يحفظ JSON بصلاحيات 0600 (قراءة/كتابة للمالك فقط).
 * - يدمج طلبات التجديد المتزامنة في طلب واحد (single-flight) حتى لا
 *   تُبطل Canva رموزَ refresh القديمة مرتين.
 * - هامش أمان 60 ثانية قبل الانتهاء الفعلي.
 */
export class TokenStore {
  private tokens: TokenSet | null = null;
  private refreshInFlight: Promise<TokenSet> | null = null;
  private loaded = false;

  constructor(
    private readonly filePath: string,
    private readonly refresher: Refresher,
    private readonly skewMs = 60_000,
  ) {}

  /** مصنع افتراضي يربط التجديد بـ Canva token endpoint. */
  static forCanva(
    filePath: string,
    cfg: { tokenUrl: string; clientId: string; clientSecret: string },
    fetchFn: typeof fetch = fetch,
  ): TokenStore {
    return new TokenStore(filePath, async (prev) => {
      if (!prev.refreshToken) throw new Error("لا يوجد refresh_token محفوظ — أعد OAuth من جديد");
      return refreshAccessToken({ ...cfg, refreshToken: prev.refreshToken }, fetchFn, prev);
    });
  }

  private async load(): Promise<TokenSet | null> {
    if (this.loaded) return this.tokens;
    this.loaded = true;
    try {
      const raw = await fs.promises.readFile(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as TokenSet;
      if (parsed && typeof parsed.accessToken === "string") this.tokens = parsed;
    } catch {
      this.tokens = null; // الملف غير موجود بعد — طبيعي قبل أول OAuth
    }
    return this.tokens;
  }

  async save(tokens: TokenSet): Promise<void> {
    this.tokens = tokens;
    this.loaded = true;
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(tokens, null, 2), { mode: 0o600 });
    await fs.promises.rename(tmp, this.filePath);
  }

  async clear(): Promise<void> {
    this.tokens = null;
    await fs.promises.rm(this.filePath, { force: true });
  }

  async hasTokens(): Promise<boolean> {
    return (await this.load()) !== null;
  }

  isExpired(tokens: TokenSet): boolean {
    return Date.now() >= tokens.expiresAt - this.skewMs;
  }

  /**
   * access_token صالح الآن — يُجدَّد تلقائياً عند القرب من الانتهاء.
   * عند غياب الرموز يرمي خطأ واضحاً يوجّه المستخدم لبدء OAuth.
   */
  async getAccessToken(forceRefresh = false): Promise<string> {
    const current = await this.load();
    if (!current) {
      throw new Error(
        "غير متصل بـ Canva بعد. افتح http://localhost:8787/oauth/canva/start لإتمام OAuth، " +
          "أو استخدم أداة canva_get_auth_url ثم canva_exchange_code.",
      );
    }
    if (!forceRefresh && !this.isExpired(current)) return current.accessToken;
    return (await this.refreshOnce()).accessToken;
  }

  /** تجديد واحد مشترك لكل النداءات المتزامنة. */
  async refreshOnce(): Promise<TokenSet> {
    if (this.refreshInFlight) return this.refreshInFlight;
    this.refreshInFlight = (async () => {
      const current = await this.load();
      if (!current) throw new Error("لا توجد رموز محفوظة لتجديدها");
      const fresh = await this.refresher(current);
      await this.save(fresh);
      return fresh;
    })().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  /** لقطة للتشخيص — لا تُعيد أسراراً كاملة. */
  async status(): Promise<{ connected: boolean; expiresAt?: number; hasRefreshToken: boolean }> {
    const t = await this.load();
    if (!t) return { connected: false, hasRefreshToken: false };
    return { connected: true, expiresAt: t.expiresAt, hasRefreshToken: Boolean(t.refreshToken) };
  }
}
