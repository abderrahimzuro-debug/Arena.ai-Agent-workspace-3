import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig, validateBridgeDeployment } from "../config.js";
import { PayloadStore } from "../payload-store.js";
import { validateArenaPayload } from "@arena-canva/shared";

test("public listening requires strong token, HTTPS callback and honors PORT", () => {
  const env = { BRIDGE_HOST: "0.0.0.0", PORT: "9876", BRIDGE_TOKEN: "a".repeat(32), CANVA_REDIRECT_URI: "https://bridge.example.com/oauth/canva/callback" };
  const config = loadConfig(env);
  assert.equal(config.bridge.port, 9876);
  assert.doesNotThrow(() => validateBridgeDeployment(config));
  assert.throws(() => validateBridgeDeployment(loadConfig({ ...env, BRIDGE_TOKEN: "short" })), /BRIDGE_TOKEN/);
  assert.throws(() => validateBridgeDeployment(loadConfig({ ...env, CANVA_REDIRECT_URI: "http://example.com/callback" })), /HTTPS/);
});

test("concurrent enqueues persist and survive a restart", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-persist-"));
  try {
    const file = path.join(dir, "payloads.json");
    const store = new PayloadStore(file);
    await Promise.all(Array.from({ length: 20 }, async (_, i) => {
      const parsed = validateArenaPayload({ id: `id-${i}`, kind: "text", text: `message ${i}` });
      assert.ok(parsed.ok);
      await store.add(parsed.value);
    }));
    const restored = new PayloadStore(file);
    assert.equal((await restored.list("pending")).length, 20);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
