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

  constructor(private readonly filePath?: string) {}

  private async load(): Promise<void> {
    if (this.loaded || !this.filePath) {
      this.loaded = true;
      return;
    }
    this.loaded = true;
    try {
      const raw = await fs.promises.readFile(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as QueuedPayload[];
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item?.payload?.id) this.items.set(item.payload.id, item);
        }
      }
    } catch {
      /* لا ملف بعد — بداية طبيعية */
    }
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    try {
      await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify([...this.items.values()], null, 2), "utf-8");
      await fs.promises.rename(tmp, this.filePath);
    } catch {
      /* التخزين الدائم تحسين اختياري — لا تُفشل الطلب بسببه */
    }
  }

  async add(payload: ArenaPayload): Promise<QueuedPayload> {
    await this.load();
    const existing = this.items.get(payload.id);
    if (existing) return existing;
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
