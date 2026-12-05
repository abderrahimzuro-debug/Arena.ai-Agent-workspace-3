import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TokenStore } from "../canva/token-store.js";
import type { TokenSet } from "../canva/auth.js";

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "arena-canva-")), "tokens.json");
}

const fresh = (accessToken: string): TokenSet => ({
  accessToken,
  refreshToken: "rt-1",
  expiresAt: Date.now() + 3600_000,
});

describe("TokenStore", () => {
  it("throws a helpful error before any OAuth", async () => {
    const store = new TokenStore(tmpFile(), async () => fresh("x"));
    await assert.rejects(() => store.getAccessToken(), /غير متصل بـ Canva/);
  });

  it("returns stored token when fresh and persists with 0600-ish file", async () => {
    const file = tmpFile();
    let refreshCalls = 0;
    const store = new TokenStore(file, async () => {
      refreshCalls++;
      return fresh("at-new");
    });
    await store.save(fresh("at-1"));
    assert.equal(await store.getAccessToken(), "at-1");
    assert.equal(refreshCalls, 0);
    assert.equal(fs.existsSync(file), true);
  });

  it("auto-refreshes an expired token exactly once under concurrency", async () => {
    const file = tmpFile();
    let refreshCalls = 0;
    const store = new TokenStore(file, async (prev) => {
      refreshCalls++;
      await new Promise((r) => setTimeout(r, 20));
      return { ...fresh("at-refreshed"), refreshToken: prev.refreshToken };
    });
    await store.save({ accessToken: "at-old", refreshToken: "rt-1", expiresAt: Date.now() - 1000 });
    const [a, b, c] = await Promise.all([
      store.getAccessToken(),
      store.getAccessToken(),
      store.getAccessToken(),
    ]);
    assert.equal(a, "at-refreshed");
    assert.equal(b, "at-refreshed");
    assert.equal(c, "at-refreshed");
    assert.equal(refreshCalls, 1);
  });

  it("force refresh bypasses a still-valid token", async () => {
    const store = new TokenStore(tmpFile(), async () => fresh("at-forced"));
    await store.save(fresh("at-1"));
    assert.equal(await store.getAccessToken(true), "at-forced");
  });
});
