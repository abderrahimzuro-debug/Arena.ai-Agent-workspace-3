/**
 * قائمة انتظار محلية مع إعادة محاولة تلقائية (Exponential Backoff + Jitter).
 *
 * تُستخدم في ثلاث طبقات:
 *  1. إضافة Chrome — الحمولات التي لم تصل إلى الجسر بسبب انقطاع الشبكة
 *     (تُحفظ في chrome.storage.local عبر StorageAdapter).
 *  2. جسر MCP — حماية إضافية عند فشل استدعاءات Canva Connect API.
 *  3. تطبيق Canva — عند تعذّر الاتصال بالجسر مؤقتاً.
 *
 * التصميم مستقل عن البيئة: التخزين عبر واجهة StorageAdapter، والوقت عبر
 * now() قابل للحقن، ما يجعل الكود قابلاً للاختبار بدون انتظار حقيقي.
 */

export interface QueueItem<T> {
  id: string;
  /** الحمولة الفعلية المراد تسليمها. */
  payload: T;
  attempts: number;
  maxAttempts: number;
  enqueuedAt: number;
  /** الطابع الزمني (ms) لأقرب محاولة قادمة. */
  nextRetryAt: number;
  lastError?: string;
  status: "pending" | "processing" | "dead";
}

export interface StorageAdapter<T> {
  load(): Promise<QueueItem<T>[]>;
  save(items: QueueItem<T>[]): Promise<void>;
}

export interface RetryQueueOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** بذرة عشوائية 0..1 تُضاف للتأخير لكسر التزامن. */
  jitterRatio?: number;
  now?: () => number;
  random?: () => number;
  onDead?: (item: QueueItem<unknown>) => void;
}

/** محول تخزين في الذاكرة (اختبارات / جلسات قصيرة). */
export class MemoryStorage<T> implements StorageAdapter<T> {
  private items: QueueItem<T>[] = [];
  async load(): Promise<QueueItem<T>[]> {
    return structuredCloneSafe(this.items);
  }
  async save(items: QueueItem<T>[]): Promise<void> {
    this.items = structuredCloneSafe(items);
  }
}

/** محول تخزين في localStorage (تطبيق Canva / أي بيئة متصفح). */
export class LocalStorageAdapter<T> implements StorageAdapter<T> {
  constructor(
    private readonly key: string,
    private readonly storage: Pick<Storage, "getItem" | "setItem">,
  ) {}
  async load(): Promise<QueueItem<T>[]> {
    try {
      const raw = this.storage.getItem(this.key);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as QueueItem<T>[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  async save(items: QueueItem<T>[]): Promise<void> {
    try {
      this.storage.setItem(this.key, JSON.stringify(items));
    } catch {
      /* تجاوز امتلاء التخزين — الذاكرة تبقى مصدراً أثناء الجلسة */
    }
  }
}

function structuredCloneSafe<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export class RetryQueue<T> {
  private items: QueueItem<T>[] = [];
  private loaded = false;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitterRatio: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onDead?: (item: QueueItem<unknown>) => void;
  /** قفل بسيط لمنع معالجة متوازية مزدوجة لنفس العنصر. */
  private processing = false;

  constructor(
    private readonly storage: StorageAdapter<T>,
    options: RetryQueueOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? 6;
    this.baseDelayMs = options.baseDelayMs ?? 1_000;
    this.maxDelayMs = options.maxDelayMs ?? 60_000;
    this.jitterRatio = options.jitterRatio ?? 0.25;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
    this.onDead = options.onDead;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.items = await this.storage.load();
    // عناصر كانت "processing" عند الإيقاف المفاجئ تعود إلى الانتظار.
    for (const it of this.items) {
      if (it.status === "processing") it.status = "pending";
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await this.storage.save(this.items);
  }

  /** حساب التأخير للمحاولة رقم `attempt` (يبدأ من 0). */
  backoffDelay(attempt: number): number {
    const exp = this.baseDelayMs * 2 ** attempt;
    const capped = Math.min(exp, this.maxDelayMs);
    const jitter = capped * this.jitterRatio * this.random();
    return Math.round(capped + jitter);
  }

  async enqueue(id: string, payload: T, maxAttempts = this.maxAttempts): Promise<QueueItem<T>> {
    await this.ensureLoaded();
    const existing = this.items.find((i) => i.id === id);
    if (existing) return existing; // منع التكرار عند إعادة الإرسال
    const item: QueueItem<T> = {
      id,
      payload,
      attempts: 0,
      maxAttempts,
      enqueuedAt: this.now(),
      nextRetryAt: this.now(),
      status: "pending",
    };
    this.items.push(item);
    await this.persist();
    return item;
  }

  async list(status?: QueueItem<T>["status"]): Promise<QueueItem<T>[]> {
    await this.ensureLoaded();
    return this.items
      .filter((i) => !status || i.status === status)
      .map((i) => ({ ...i }));
  }

  /** العناصر المستحقة للمحاولة الآن. */
  async due(): Promise<QueueItem<T>[]> {
    await this.ensureLoaded();
    const t = this.now();
    return this.items.filter(
      (i) => i.status === "pending" && i.nextRetryAt <= t && i.attempts < i.maxAttempts,
    );
  }

  async remove(id: string): Promise<boolean> {
    await this.ensureLoaded();
    const before = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length !== before) await this.persist();
    return this.items.length !== before;
  }

  /** إعادة جدولة عنصر بعد فشل — تُرجع true إن بقيت محاولات متاحة. */
  async scheduleRetry(id: string, error: unknown): Promise<boolean> {
    await this.ensureLoaded();
    const item = this.items.find((i) => i.id === id);
    if (!item) return false;
    item.attempts += 1;
    item.lastError = error instanceof Error ? error.message : String(error);
    if (item.attempts >= item.maxAttempts) {
      item.status = "dead";
      await this.persist();
      this.onDead?.(item as unknown as QueueItem<unknown>);
      return false;
    }
    item.status = "pending";
    item.nextRetryAt = this.now() + this.backoffDelay(item.attempts - 1);
    await this.persist();
    return true;
  }

  async clearDead(): Promise<number> {
    await this.ensureLoaded();
    const before = this.items.length;
    this.items = this.items.filter((i) => i.status !== "dead");
    await this.persist();
    return before - this.items.length;
  }

  /**
   * معالجة كل العناصر المستحقة عبر `handler`.
   * النجاح ⇒ حذف من القائمة. الفشل ⇒ إعادة جدولة بتراجع أسي.
   * تُرجع ملخص الجولة { succeeded, failed, dead }.
   */
  async processDue(
    handler: (payload: T, item: QueueItem<T>) => Promise<void>,
  ): Promise<{ succeeded: number; failed: number; dead: number }> {
    await this.ensureLoaded();
    if (this.processing) return { succeeded: 0, failed: 0, dead: 0 };
    this.processing = true;
    let succeeded = 0;
    let failed = 0;
    let dead = 0;
    try {
      const dueItems = await this.due();
      for (const item of dueItems) {
        const current = this.items.find((i) => i.id === item.id);
        if (!current) continue;
        current.status = "processing";
        await this.persist();
        try {
          await handler(current.payload, current);
          this.items = this.items.filter((i) => i.id !== current.id);
          succeeded += 1;
        } catch (err) {
          failed += 1;
          const alive = await this.scheduleRetry(current.id, err);
          if (!alive) dead += 1;
        }
        await this.persist();
      }
    } finally {
      this.processing = false;
    }
    return { succeeded, failed, dead };
  }

  async size(): Promise<number> {
    await this.ensureLoaded();
    return this.items.filter((i) => i.status !== "dead").length;
  }
}
