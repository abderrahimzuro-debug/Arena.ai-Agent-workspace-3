import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryStorage, RetryQueue } from "../retry-queue.js";

function makeQueue(overrides: { now?: () => number } = {}) {
  let clock = 1_000_000;
  const now = overrides.now ?? (() => clock);
  const queue = new RetryQueue<string>(new MemoryStorage<string>(), {
    maxAttempts: 3,
    baseDelayMs: 100,
    maxDelayMs: 10_000,
    jitterRatio: 0,
    now,
    random: () => 0,
  });
  return { queue, advance: (ms: number) => (clock += ms) };
}

describe("RetryQueue", () => {
  it("delivers due items and removes them on success", async () => {
    const { queue } = makeQueue();
    await queue.enqueue("a", "payload-a");
    const seen: string[] = [];
    const res = await queue.processDue(async (p) => {
      seen.push(p);
    });
    assert.deepEqual(seen, ["payload-a"]);
    assert.equal(res.succeeded, 1);
    assert.equal(await queue.size(), 0);
  });

  it("schedules exponential backoff after failure and does not retry early", async () => {
    const { queue, advance } = makeQueue();
    await queue.enqueue("a", "x");
    let calls = 0;
    const handler = async () => {
      calls++;
      throw new Error("network down");
    };
    await queue.processDue(handler);
    assert.equal(calls, 1);
    // قبل موعد إعادة المحاولة: لا شيء مستحق
    const early = await queue.processDue(handler);
    assert.equal(calls, 1);
    assert.equal(early.failed, 0);
    advance(1_000); // تجاوز التأخير الأول (100ms)
    await queue.processDue(handler);
    assert.equal(calls, 2);
    const [item] = await queue.list();
    assert.equal(item?.attempts, 2);
    assert.match(item?.lastError ?? "", /network down/);
  });

  it("marks item dead after maxAttempts", async () => {
    const { queue, advance } = makeQueue();
    await queue.enqueue("a", "x");
    const fail = async () => {
      throw new Error("boom");
    };
    for (let i = 0; i < 3; i++) {
      await queue.processDue(fail);
      advance(60_000);
    }
    const [item] = await queue.list();
    assert.equal(item?.status, "dead");
    assert.equal(item?.attempts, 3);
    assert.equal((await queue.list("dead")).length, 1);
    assert.equal(await queue.clearDead(), 1);
    assert.equal(await queue.size(), 0);
  });

  it("dedupes enqueue by id", async () => {
    const { queue } = makeQueue();
    await queue.enqueue("same", "one");
    await queue.enqueue("same", "two");
    assert.equal(await queue.size(), 1);
    const [item] = await queue.list();
    assert.equal(item?.payload, "one");
  });

  it("backoff grows exponentially and caps at maxDelayMs", () => {
    const { queue } = makeQueue();
    assert.equal(queue.backoffDelay(0), 100);
    assert.equal(queue.backoffDelay(1), 200);
    assert.equal(queue.backoffDelay(2), 400);
    assert.equal(queue.backoffDelay(20), 10_000);
  });
});
