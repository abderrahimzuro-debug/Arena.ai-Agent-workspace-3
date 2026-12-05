import fs from "node:fs";
import path from "node:path";
import type { ArenaPayload, PayloadStatus, QueuedPayload } from "@arena-canva/shared";

/**
 * مخزن حمولات الجسر (Bridge) — ذاكرة + ملف JSON اختياري.
 *
 * الإضافة ترسل الحمولات هنا، وتطبيق Canva يقرأ المنتظرة (pending) ويدرجها
 * ثم يؤكد (ack) عبر POST /api/payloads/:id/ack. الحفظ على القرص اختياري
 * وافتراضياً يعمل من ذاكرة الجلسة فقط.
 */
export class PayloadStore {
  private items = new Map<string, QueuedPayload>();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly filePath?: string) {}

  private async load(): Promise<void> {
    if (this.loaded) return;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      if (this.filePath) {
        try {
          const parsed = JSON.parse(await fs.promises.readFile(this.filePath, "utf-8")) as QueuedPayload[];
          if (!Array.isArray(parsed)) throw new Error("Invalid payload store");
          for (const item of parsed) if (item?.payload?.id) this.items.set(item.payload.id, item);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
      this.loaded = true;
    })();
    try { await this.loadPromise; } finally { this.loadPromise = null; }
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const snapshot = JSON.stringify([...this.items.values()], null, 2);
    const write = this.writes.catch(() => {}).then(async () => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      await fs.promises.writeFile(tmp, snapshot, { encoding: "utf-8", mode: 0o600 });
      await fs.promises.rename(tmp, filePath);
    });
    this.writes = write;
    await write;
  }

  async add(payload: ArenaPayload): Promise<QueuedPayload> {
    await this.load();
    const existing = this.items.get(payload.id);
    if (existing) { await this.persist(); return existing; }
    const now = new Date().toISOString();
    const queued: QueuedPayload = {
      payload,
      status: "pending",
      attempts: 0,
      enqueuedAt: now,
      updatedAt: now,
    };
    this.items.set(payload.id, queued);
    await this.persist();
    return queued;
  }

  async get(id: string): Promise<QueuedPayload | undefined> {
    await this.load();
    return this.items.get(id);
  }

  async list(status?: PayloadStatus, limit = 100): Promise<QueuedPayload[]> {
    await this.load();
    const all = [...this.items.values()].sort((a, b) =>
      a.enqueuedAt.localeCompare(b.enqueuedAt),
    );
    return all.filter((i) => !status || i.status === status).slice(0, limit);
  }

  async ack(id: string, status: PayloadStatus, error?: string): Promise<QueuedPayload | undefined> {
    await this.load();
    const item = this.items.get(id);
    if (!item) return undefined;
    item.status = status;
    item.updatedAt = new Date().toISOString();
    if (status === "failed") {
      item.attempts += 1;
      item.lastError = error ?? item.lastError ?? "insert failed";
      // الفشل القابل لإعادة المحاولة يعود إلى pending ما لم يتجاوز المحاولات.
      if (item.attempts < 5) item.status = "pending";
    }
    await this.persist();
    return item;
  }

  async counts(): Promise<Record<PayloadStatus, number>> {
    await this.load();
    const counts: Record<PayloadStatus, number> = {
      pending: 0,
      inserted: 0,
      failed: 0,
      archived: 0,
    };
    for (const i of this.items.values()) counts[i.status] += 1;
    return counts;
  }
}
