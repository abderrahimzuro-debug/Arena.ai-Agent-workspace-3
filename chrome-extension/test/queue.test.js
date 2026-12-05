"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { RetryQueue, MemoryStorageAdapter } = require("../lib/queue.js");

function makeQueue() {
  let clock = 1000000;
  const queue = new RetryQueue(new MemoryStorageAdapter(), {
    maxAttempts: 3,
    baseDelayMs: 100,
    maxDelayMs: 10000,
    jitterRatio: 0,
    now: () => clock,
    random: () => 0,
  });
  return { queue, advance: (ms) => (clock += ms) };
}

describe("extension RetryQueue", () => {
  it("delivers and removes on success", async () => {
    const { queue } = makeQueue();
    await queue.enqueue("p1", { id: "p1", kind: "text" });
    const seen = [];
    const res = await queue.processDue(async (payload) => {
      seen.push(payload.id);
    });
    assert.deepEqual(seen, ["p1"]);
    assert.equal(res.succeeded, 1);
    assert.equal(await queue.size(), 0);
  });

  it("backs off after failure (bridge down) then succeeds later", async () => {
    const { queue, advance } = makeQueue();
    await queue.enqueue("p1", { id: "p1" });
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls < 3) throw new Error("ECONNREFUSED bridge");
    };
    await queue.processDue(flaky);
    assert.equal(calls, 1);
    await queue.processDue(flaky); // قبل الموعد: لا محاولة
    assert.equal(calls, 1);
    advance(1000);
    await queue.processDue(flaky);
    assert.equal(calls, 2);
    advance(1000);
    const res = await queue.processDue(flaky);
    assert.equal(calls, 3);
    assert.equal(res.succeeded, 1);
    assert.equal(await queue.size(), 0);
  });

  it("marks dead after max attempts and dedupes by id", async () => {
    const { queue, advance } = makeQueue();
    await queue.enqueue("dup", { id: "dup", v: 1 });
    await queue.enqueue("dup", { id: "dup", v: 2 });
    assert.equal(await queue.size(), 1);
    const fail = async () => {
      throw new Error("down");
    };
    for (let i = 0; i < 3; i++) {
      await queue.processDue(fail);
      advance(60000);
    }
    assert.equal((await queue.list("dead")).length, 1);
    assert.equal(await queue.clearDead(), 1);
  });
});
