/**
 * قائمة إعادة محاولة دائمة (Retry Queue) لنسخة المتصفح — JavaScript خالص
 * يعمل في Service Worker وفي Content Script وفي Node (للاختبارات).
 *
 * مرآة لسلوك @arena-canva/shared (TypeScript) لكن بلا خطوة بناء، لأن
 * إضافات Chrome لا تمر بـ bundler عادةً. التخزين عبر StorageAdapter:
 * في الإضافة نستخدم chrome.storage.local لتبقى الحمولات بعد إغلاق المتصفح.
 */
(function (global) {
  "use strict";

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  class MemoryStorageAdapter {
    constructor() {
      this.items = [];
    }
    async load() {
      return clone(this.items);
    }
    async save(items) {
      this.items = clone(items);
    }
  }

  /** محول chrome.storage.local (واجهات Chrome الحديثة تدعم Promises). */
  function createChromeStorageAdapter(storageArea, key) {
    return {
      async load() {
        const result = await storageArea.get(key);
        const items = result && result[key];
        return Array.isArray(items) ? items : [];
      },
      async save(items) {
        await storageArea.set({ [key]: items });
      },
    };
  }

  class RetryQueue {
    constructor(storage, options) {
      options = options || {};
      this.storage = storage;
      this.maxAttempts = options.maxAttempts != null ? options.maxAttempts : 6;
      this.baseDelayMs = options.baseDelayMs != null ? options.baseDelayMs : 1000;
      this.maxDelayMs = options.maxDelayMs != null ? options.maxDelayMs : 60000;
      this.jitterRatio = options.jitterRatio != null ? options.jitterRatio : 0.25;
      this.now = options.now || (() => Date.now());
      this.random = options.random || (() => Math.random());
      this.onDead = options.onDead || null;
      this.items = [];
      this.loaded = false;
      this.processing = false;
    }

    async ensureLoaded() {
      if (this.loaded) return;
      this.items = await this.storage.load();
      for (const item of this.items) {
        if (item.status === "processing") item.status = "pending";
      }
      this.loaded = true;
    }

    async persist() {
      await this.storage.save(this.items);
    }

    backoffDelay(attempt) {
      const exp = this.baseDelayMs * Math.pow(2, attempt);
      const capped = Math.min(exp, this.maxDelayMs);
      return Math.round(capped + capped * this.jitterRatio * this.random());
    }

    async enqueue(id, payload, maxAttempts) {
      await this.ensureLoaded();
      const existing = this.items.find((i) => i.id === id);
      if (existing) return existing;
      const item = {
        id: id,
        payload: payload,
        attempts: 0,
        maxAttempts: maxAttempts != null ? maxAttempts : this.maxAttempts,
        enqueuedAt: this.now(),
        nextRetryAt: this.now(),
        status: "pending",
      };
      this.items.push(item);
      await this.persist();
      return item;
    }

    async list(status) {
      await this.ensureLoaded();
      return this.items
        .filter((i) => !status || i.status === status)
        .map((i) => Object.assign({}, i));
    }

    async due() {
      await this.ensureLoaded();
      const t = this.now();
      return this.items.filter(
        (i) => i.status === "pending" && i.nextRetryAt <= t && i.attempts < i.maxAttempts,
      );
    }

    async remove(id) {
      await this.ensureLoaded();
      const before = this.items.length;
      this.items = this.items.filter((i) => i.id !== id);
      if (this.items.length !== before) await this.persist();
      return this.items.length !== before;
    }

    async scheduleRetry(id, error) {
      await this.ensureLoaded();
      const item = this.items.find((i) => i.id === id);
      if (!item) return false;
      item.attempts += 1;
      item.lastError = error instanceof Error ? error.message : String(error);
      if (item.attempts >= item.maxAttempts) {
        item.status = "dead";
        await this.persist();
        if (this.onDead) this.onDead(item);
        return false;
      }
      item.status = "pending";
      item.nextRetryAt = this.now() + this.backoffDelay(item.attempts - 1);
      await this.persist();
      return true;
    }

    async clearDead() {
      await this.ensureLoaded();
      const before = this.items.length;
      this.items = this.items.filter((i) => i.status !== "dead");
      await this.persist();
      return before - this.items.length;
    }

    async processDue(handler) {
      await this.ensureLoaded();
      if (this.processing) return { succeeded: 0, failed: 0, dead: 0 };
      this.processing = true;
      let succeeded = 0;
      let failed = 0;
      let dead = 0;
      try {
        const dueItems = await this.due();
        for (const snapshot of dueItems) {
          const current = this.items.find((i) => i.id === snapshot.id);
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
      return { succeeded: succeeded, failed: failed, dead: dead };
    }

    async size() {
      await this.ensureLoaded();
      return this.items.filter((i) => i.status !== "dead").length;
    }
  }

  const api = {
    RetryQueue: RetryQueue,
    MemoryStorageAdapter: MemoryStorageAdapter,
    createChromeStorageAdapter: createChromeStorageAdapter,
  };
  global.ArenaCanvaQueue = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis);
