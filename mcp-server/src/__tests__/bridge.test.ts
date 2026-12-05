import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { loadConfig } from "../config.js";
import { TokenStore } from "../canva/token-store.js";
import { PayloadStore } from "../payload-store.js";
import { createBridgeServer } from "../bridge/server.js";

describe("Bridge HTTP API", () => {
  let server: Server;
  let baseUrl = "";

  before(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arena-canva-bridge-"));
    const config = loadConfig({
      ...process.env,
      CANVA_CLIENT_ID: "",
      CANVA_CLIENT_SECRET: "",
      BRIDGE_TOKEN: "",
      TOKEN_STORE_PATH: path.join(dir, "tokens.json"),
      PAYLOAD_STORE_PATH: path.join(dir, "payloads.json"),
    } as NodeJS.ProcessEnv);
    const tokenStore = TokenStore.forCanva(config.tokenStorePath, {
      tokenUrl: config.canva.tokenUrl,
      clientId: "",
      clientSecret: "",
    });
    const payloadStore = new PayloadStore(config.payloadStorePath);
    const bridge = createBridgeServer({
      config,
      payloadStore,
      tokenStore,
      canvaClient: null,
      logger: { info() {}, warn() {}, error() {} },
    });
    server = bridge.app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    baseUrl = `http://127.0.0.1:${(addr as { port: number }).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("health reports not-configured canva", async () => {
    const res = await fetch(`${baseUrl}/health`);
    const body = (await res.json()) as { ok: boolean; canvaConfigured: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.canvaConfigured, false);
  });

  it("accepts a valid payload and lists it pending", async () => {
    const res = await fetch(`${baseUrl}/api/payloads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version: 1,
        payload: { kind: "table", title: "مبيعات", table: { headers: ["الشهر"], rows: [["يناير"]] } },
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { ok: boolean; item: { payload: { id: string } } };
    assert.equal(body.ok, true);

    const listRes = await fetch(`${baseUrl}/api/payloads?status=pending`);
    const list = (await listRes.json()) as { items: unknown[] };
    assert.equal(list.items.length, 1);

    // render.svg
    const svgRes = await fetch(`${baseUrl}/api/payloads/${body.item.payload.id}/render.svg`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get("content-type") ?? "", /image\/svg\+xml/);
    assert.match(await svgRes.text(), /يناير/);

    // ack inserted
    const ackRes = await fetch(`${baseUrl}/api/payloads/${body.item.payload.id}/ack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "inserted" }),
    });
    const ack = (await ackRes.json()) as { item: { status: string } };
    assert.equal(ack.item.status, "inserted");
  });

  it("rejects invalid payloads with 400 and errors list", async () => {
    const res = await fetch(`${baseUrl}/api/payloads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload: { kind: "svg", svg: "not-svg" } }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { ok: boolean; errors: string[] };
    assert.equal(body.ok, false);
    assert.ok(body.errors.length > 0);
  });

  it("canva proxy returns 503 when not configured", async () => {
    const res = await fetch(`${baseUrl}/api/canva/designs`);
    assert.equal(res.status, 503);
  });

  it("oauth start returns 503 without credentials", async () => {
    const res = await fetch(`${baseUrl}/oauth/canva/start`, { redirect: "manual" });
    assert.equal(res.status, 503);
  });
});

describe("Bridge origin and WebSocket protection", () => {
  it("rejects spoofed origins and requires the token on WebSocket upgrades", async () => {
    const { WebSocket } = await import("ws");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arena-canva-ws-"));
    const config = loadConfig({ ...process.env, BRIDGE_TOKEN: "test-secret", TOKEN_STORE_PATH: path.join(dir, "tokens"), PAYLOAD_STORE_PATH: path.join(dir, "payloads") });
    const tokenStore = TokenStore.forCanva(config.tokenStorePath, { tokenUrl: config.canva.tokenUrl, clientId: "", clientSecret: "" });
    const bridge = createBridgeServer({ config, tokenStore, payloadStore: new PayloadStore(config.payloadStorePath), canvaClient: null });
    const server = bridge.app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const wsServer = bridge.attachWebSocket(server);
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const badOrigin = await fetch(`${base}/health`, { headers: { Origin: "https://canva.com.evil.example" } });
      assert.equal(badOrigin.headers.get("access-control-allow-origin"), null);
      const goodOrigin = await fetch(`${base}/health`, { headers: { Origin: "https://www.canva.com" } });
      assert.equal(goodOrigin.headers.get("access-control-allow-origin"), "https://www.canva.com");
      const forbidden = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
      assert.equal(forbidden.status, 401);
      const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      const client = new Client({ name: "remote-test", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: "Bearer test-secret" } } });
      await client.connect(transport);
      const tools = await client.listTools();
      assert.ok(tools.tools.some((tool) => tool.name === "arena_enqueue_payload"));
      const call = await client.callTool({ name: "arena_enqueue_payload", arguments: { payload: { kind: "text", text: "remote" } } });
      assert.notEqual(call.isError, true);
      const response = await fetch(`${base}/api/payloads?status=pending`, { headers: { "x-bridge-token": "test-secret" } });
      assert.equal(((await response.json()) as { items: unknown[] }).items.length, 1);
      await client.close();
      const connect = (options: { origin: string; headers?: Record<string, string> }) => new Promise<boolean>((resolve) => {
        const ws = new WebSocket(base.replace("http:", "ws:") + "/ws", options);
        ws.once("open", () => { ws.close(); resolve(true); });
        ws.once("error", () => resolve(false));
      });
      assert.equal(await connect({ origin: "https://www.canva.com" }), false);
      assert.equal(await connect({ origin: "https://canva.com.evil.example", headers: { "x-bridge-token": "test-secret" } }), false);
      assert.equal(await connect({ origin: "https://www.canva.com", headers: { "x-bridge-token": "test-secret" } }), true);
    } finally {
      for (const client of wsServer.clients) client.terminate();
      await new Promise<void>((resolve) => wsServer.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
