import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CanvaClient, normalizeDesign } from "../canva/client.js";
import { TokenStore } from "../canva/token-store.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function makeClient(fetchFn: typeof fetch) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "arena-canva-")), "tokens.json");
  const store = new TokenStore(file, async (prev) => ({
    accessToken: "at-refreshed",
    refreshToken: prev.refreshToken,
    expiresAt: Date.now() + 3600_000,
  }));
  return { client: new CanvaClient({ apiBaseUrl: "https://api.canva.com/rest/v1", tokenStore: store, fetchFn, sleep: async () => {} }), store };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("CanvaClient", () => {
  it("normalizes wrapped design items", () => {
    const d = normalizeDesign({
      design: { id: "d1", title: "ملصق", design_type: { type: "preset" }, thumbnail: { url: "https://x/t.png" } },
    });
    assert.equal(d.id, "d1");
    assert.equal(d.title, "ملصق");
    assert.equal(d.thumbnailUrl, "https://x/t.png");
  });

  it("searches designs with bearer auth", async () => {
    let authSeen = "";
    const { client, store } = makeClient(async (_url, init) => {
      authSeen = (init?.headers as Record<string, string>)["Authorization"] ?? "";
      return jsonResponse({
        items: [{ design: { id: "d1", title: "أول" } }, { design: { id: "d2", title: "ثانٍ" } }],
        continuation: "cont-1",
      });
    });
    await store.save({ accessToken: "at-1", refreshToken: "rt", expiresAt: Date.now() + 3600_000 });
    const res = await client.searchDesigns({ query: "ملصق" });
    assert.equal(authSeen, "Bearer at-1");
    assert.equal(res.items.length, 2);
    assert.equal(res.continuation, "cont-1");
  });

  it("refreshes token once on 401 and retries the request", async () => {
    let calls = 0;
    const { client, store } = makeClient(async (_url, init) => {
      calls++;
      const auth = (init?.headers as Record<string, string>)["Authorization"] ?? "";
      if (auth === "Bearer at-old") return jsonResponse({ message: "unauthorized" }, 401);
      return jsonResponse({ design: { id: "d9", title: "بعد التجديد" } });
    });
    await store.save({ accessToken: "at-old", refreshToken: "rt", expiresAt: Date.now() + 3600_000 });
    const design = await client.getDesign("d9");
    assert.equal(design.title, "بعد التجديد");
    assert.equal(calls, 2);
  });

  it("creates export then polls until success", async () => {
    let exportCalls = 0;
    const { client, store } = makeClient(async (url) => {
      const u = String(url);
      if (u.endsWith("/exports")) {
        exportCalls++;
        return jsonResponse({ job: { id: "job-1", status: "in_progress" } });
      }
      return jsonResponse({ job: { id: "job-1", status: "success", urls: ["https://dl.example.com/a.png"] } });
    });
    await store.save({ accessToken: "at-1", refreshToken: "rt", expiresAt: Date.now() + 3600_000 });
    const job = await client.exportAndWait({ designId: "d1", format: "png" }, { pollIntervalMs: 1 });
    assert.equal(job.status, "success");
    assert.deepEqual(job.urls, ["https://dl.example.com/a.png"]);
    assert.equal(exportCalls, 1);
  });

  it("uploads a URL using the URL job endpoint and polls it", async () => {
    const calls: string[] = [];
    const { client, store } = makeClient(async (url, init) => {
      calls.push(String(url));
      if (init?.method === "POST") return jsonResponse({ job: { id: "url-1", status: "in_progress" } });
      return jsonResponse({ job: { id: "url-1", status: "success", asset: { id: "asset-url", name: "image" } } });
    });
    await store.save({ accessToken: "at-1", refreshToken: "rt", expiresAt: Date.now() + 3600_000 });
    const asset = await client.createAssetFromUrl({ name: "image", url: "https://example.com/image.png" });
    assert.equal(asset.id, "asset-url");
    assert.match(calls[0]!, /\/url-asset-uploads$/);
    assert.match(calls[1]!, /\/url-asset-uploads\/url-1$/);
  });

  it("uploads binary asset via octet stream and waits for job", async () => {
    const { client, store } = makeClient(async (url, init) => {
      const u = String(url);
      if (u.endsWith("/asset-uploads") && init?.method === "POST") {
        assert.ok(init.body instanceof Blob);
        assert.equal(await init.body.text(), "<svg/>");
        const headers = init.headers as Record<string, string>;
        assert.equal(headers["Content-Type"], "application/octet-stream");
        assert.equal(JSON.parse(headers["Asset-Upload-Metadata"]!).name_base64, Buffer.from("جدول.svg").toString("base64"));
        return jsonResponse({ job: { id: "up-1", status: "in_progress" } });
      }
      return jsonResponse({
        job: { id: "up-1", status: "success", asset: { id: "asset-1", name: "جدول.svg" } },
      });
    });
    await store.save({ accessToken: "at-1", refreshToken: "rt", expiresAt: Date.now() + 3600_000 });
    const asset = await client.uploadAssetBinary({
      name: "جدول.svg",
      data: Buffer.from("<svg/>"),
      mimeType: "image/svg+xml",
      pollIntervalMs: 1,
    });
    assert.equal(asset.id, "asset-1");
    assert.equal(asset.jobId, "up-1");
  });
});
