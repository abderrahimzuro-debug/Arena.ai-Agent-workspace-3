#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { loadConfig, repoRoot, validateBridgeDeployment } from "./config.js";
import { CanvaClient } from "./canva/client.js";
import { TokenStore } from "./canva/token-store.js";
import { PayloadStore } from "./payload-store.js";
import { createBridgeServer } from "./bridge/server.js";
import { createMcpServer } from "./mcp/server.js";

/**
 * نقطة الدخول الموحدة:
 *  --stdio   خادم MCP عبر stdio فقط (لعميل MCP مثل Claude Desktop)
 *  --http    جسر HTTP/WS + OAuth فقط (لإضافة Chrome وتطبيق Canva)
 *  --both    الاثنان معاً (الافتراضي) — الجسر على BRIDGE_PORT وMCP على stdio
 *
 * تنبيه: عند تشغيل MCP عبر stdio يجب ألا يُكتب أي شيء إلى stdout
 * (ذلك البروتوكول نفسه) — كل السجلات هنا تذهب إلى stderr.
 */
function log(...args: unknown[]): void {
  console.error(...args);
}

function loadEnvFiles(): void {
  const candidates = [
    path.join(process.cwd(), ".env"),
    path.join(repoRoot(), ".env"),
    path.join(repoRoot(), "mcp-server", ".env"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate });
      log(`[env] تم تحميل ${candidate}`);
      return;
    }
  }
  log("[env] لم يُعثر على ملف .env — ستُستخدم متغيرات البيئة الحالية فقط (راجع .env.example)");
}

async function main(): Promise<void> {
  loadEnvFiles();
  const config = loadConfig();
  const args = process.argv.slice(2);
  const transportEnv = process.env["MCP_TRANSPORT"];
  const mode =
    args.includes("--stdio") || transportEnv === "stdio"
      ? "stdio"
      : args.includes("--http") || transportEnv === "http"
        ? "http"
        : "both";

  if (config.missingCanvaVars.length > 0) {
    log(
      `[config] تنبيه: متغيرات Canva الناقصة: ${config.missingCanvaVars.join(", ")} — ` +
        "الجسر سيعمل كقائمة انتظار، وأدوات Canva ستعيد خطأ واضحاً حتى تُكمل .env",
    );
  }

  const tokenStore = TokenStore.forCanva(config.tokenStorePath, {
    tokenUrl: config.canva.tokenUrl,
    clientId: config.canva.clientId,
    clientSecret: config.canva.clientSecret,
  });
  const canvaClient =
    config.canva.clientId && config.canva.clientSecret
      ? new CanvaClient({ apiBaseUrl: config.canva.apiBaseUrl, tokenStore })
      : null;
  const payloadStore = new PayloadStore(config.payloadStorePath);

  let httpServer: import("node:http").Server | null = null;
  let mcpServer: ReturnType<typeof createMcpServer> | null = null;

  if (mode === "http" || mode === "both") {
    validateBridgeDeployment(config);
    const bridge = createBridgeServer({
      config,
      payloadStore,
      tokenStore,
      canvaClient,
      logger: { info: (...a: unknown[]) => log(...a), warn: (...a: unknown[]) => log(...a), error: (...a: unknown[]) => log(...a) },
    });
    httpServer = bridge.app.listen(config.bridge.port, config.bridge.host, () => {
      log(`[bridge] يستمع على http://${config.bridge.host}:${config.bridge.port}`);
      log(`[bridge] الصحة: http://localhost:${config.bridge.port}/health`);
      log(`[bridge] OAuth:  http://localhost:${config.bridge.port}/oauth/canva/start`);
      log(`[bridge] WebSocket: ws://localhost:${config.bridge.port}/ws`);
    });
    bridge.attachWebSocket(httpServer);
  }

  if (mode === "stdio" || mode === "both") {
    const { StdioServerTransport } = await import(
      "@modelcontextprotocol/sdk/server/stdio.js"
    );
    mcpServer = createMcpServer({ config, tokenStore, canvaClient, payloadStore });
    await mcpServer.connect(new StdioServerTransport());
    log("[mcp] خادم MCP جاهز على stdio (الأدوات: canva_* / arena_*)");
  }

  const shutdown = async (signal: string) => {
    log(`\n[${signal}] إيقاف نظيف...`);
    try {
      await mcpServer?.close();
    } catch { /* تجاهل */ }
    httpServer?.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    log("[fatal]", err);
    process.exit(1);
  });
}
