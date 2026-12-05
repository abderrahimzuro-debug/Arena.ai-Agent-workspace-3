import crypto from "node:crypto";
import type { Server } from "node:http";
import "express-async-errors";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "../mcp/server.js";
import {
  payloadToSvg,
  validateArenaPayload,
  type ArenaPayload,
  type PayloadStatus,
} from "@arena-canva/shared";
import type { AppConfig } from "../config.js";
import { buildAuthorizeUrl, createPkcePair, exchangeCodeForTokens } from "../canva/auth.js";
import type { CanvaClient } from "../canva/client.js";
import type { TokenStore } from "../canva/token-store.js";
import { PayloadStore } from "../payload-store.js";

export interface BridgeDeps {
  config: AppConfig;
  payloadStore: PayloadStore;
  tokenStore: TokenStore;
  /** عميل Canva — قد يكون null عند غياب بيانات الاعتماد (يعمل الجسر كقائمة انتظار فقط). */
  canvaClient: CanvaClient | null;
  logger?: Pick<Console, "info" | "warn" | "error">;
}

interface PendingOAuth {
  verifier: string;
  redirectUri: string;
  expiresAt: number;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function htmlPage(title: string, body: string): string {
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<title>${title}</title><body style="font-family:system-ui;padding:2rem;line-height:1.8">${body}</body></html>`;
}

/**
 * جسر HTTP/WebSocket المحلي:
 *  - إضافة Chrome: POST /api/payloads
 *  - تطبيق Canva: GET /api/payloads?status=pending ثم ack بعد الإدراج
 *  - المتصفح: GET /oauth/canva/start لإتمام OAuth (PKCE) مرة واحدة
 *  - أي عميل: WS /ws لبث الحمولات الجديدة فوراً (push) بدل الانتظار الدوري
 */
export function createBridgeServer(deps: BridgeDeps): {
  app: express.Express;
  attachWebSocket: (server: Server) => WebSocketServer;
  broadcast: (data: unknown) => void;
} {
  const { config, payloadStore, tokenStore, canvaClient } = deps;
  const logger = deps.logger ?? console;
  const app = express();
  const sockets = new Set<WebSocket>();
  const pendingOAuth = new Map<string, PendingOAuth>();

  const allowed = new Set(config.bridge.allowedOrigins);
  const originAllowed = (origin: string | undefined): boolean => {
    if (!origin) return true; // non-browser clients must still authenticate
    if (allowed.has(origin)) return true;
    try {
      const url = new URL(origin);
      if (url.protocol === "chrome-extension:") return /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
      if (url.origin !== origin) return false;
      if ((url.protocol === "http:" || url.protocol === "https:") &&
          (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return true;
      return url.protocol === "https:" && (url.hostname === "canva.com" || url.hostname.endsWith(".canva.com"));
    } catch {
      return false;
    }
  };
  app.use(cors({ origin: (origin, cb) => cb(null, originAllowed(origin)) }));
  app.use((req, res, next) => {
    if (!originAllowed(req.header("origin"))) {
      res.status(403).json({ ok: false, error: "Origin not allowed" });
      return;
    }
    next();
  });
  app.use(express.json({ limit: "25mb" }));

  // حماية اختيارية بالرمز — عند تعيين BRIDGE_TOKEN يجب إرساله كـ x-bridge-token
  // (يُعفى مسار OAuth callback لأنه تحويل من متصفح Canva بدون ترويسات مخصصة).
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!config.bridge.token) return next();
    if (req.path === "/oauth/canva/callback") return next();
    if (req.path === "/health") return next();
    const authorization = req.header("authorization");
    const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
    const provided = req.header("x-bridge-token") ?? bearer ?? (req.path === "/oauth/canva/start" ? req.query["token"] : undefined);
    if (provided === config.bridge.token) return next();
    res.status(401).json({ ok: false, error: "bridge token مطلوب أو غير صحيح (x-bridge-token)" });
  });

  const broadcast = (data: unknown) => {
    const msg = JSON.stringify(data);
    for (const ws of sockets) {
      if (ws.readyState === ws.OPEN) ws.send(msg);
    }
  };

  app.get("/health", async (_req, res) => {
    const counts = await payloadStore.counts();
    const tokenStatus = await tokenStore
      .status()
      .catch((): { connected: boolean; expiresAt?: number; hasRefreshToken: boolean } => ({
        connected: false,
        hasRefreshToken: false,
      }));
    res.json({
      ok: true,
      service: "arena-canva-bridge",
      canvaConfigured: config.canva.clientId.length > 0 && config.canva.clientSecret.length > 0,
      canvaConnected: tokenStatus.connected,
      tokenExpiresAt: tokenStatus.expiresAt ?? null,
      payloads: counts,
      time: new Date().toISOString(),
    });
  });

  // ── Payload API ────────────────────────────────────────────────────────────

  app.get("/api/payloads", async (req, res) => {
    const status = typeof req.query["status"] === "string" ? (req.query["status"] as PayloadStatus) : undefined;
    const limit = Number(req.query["limit"] ?? 100) || 100;
    const items = await payloadStore.list(status, Math.min(limit, 500));
    res.json({ ok: true, items });
  });

  app.post("/api/payloads", async (req, res) => {
    const body = (req.body ?? {}) as { payload?: unknown; version?: unknown } & Partial<ArenaPayload>;
    const candidate = (body as { payload?: unknown }).payload ?? body;
    const result = validateArenaPayload(candidate);
    if (!result.ok) {
      res.status(400).json({ ok: false, errors: result.errors });
      return;
    }
    const queued = await payloadStore.add(result.value);
    broadcast({ type: "payload:new", payload: queued.payload });
    res.status(201).json({ ok: true, item: queued });
  });

  app.post("/api/payloads/bulk", async (req, res) => {
    const list = (req.body as { payloads?: unknown })?.payloads;
    if (!Array.isArray(list)) {
      res.status(400).json({ ok: false, error: "payloads يجب أن يكون مصفوفة" });
      return;
    }
    const accepted: ArenaPayload[] = [];
    const rejected: { index: number; errors: string[] }[] = [];
    for (const [i, item] of list.entries()) {
      const candidate = ((item as { payload?: unknown })?.payload ?? item) as unknown;
      const result = validateArenaPayload(candidate);
      if (result.ok) {
        await payloadStore.add(result.value);
        accepted.push(result.value);
        broadcast({ type: "payload:new", payload: result.value });
      } else {
        rejected.push({ index: i, errors: result.errors });
      }
    }
    res.status(201).json({ ok: true, accepted: accepted.length, rejected });
  });

  app.get("/api/payloads/:id", async (req, res) => {
    const item = await payloadStore.get(req.params["id"] as string);
    if (!item) {
      res.status(404).json({ ok: false, error: "الحمولة غير موجودة" });
      return;
    }
    res.json({ ok: true, item });
  });

  app.post("/api/payloads/:id/ack", async (req, res) => {
    const status = (req.body as { status?: string })?.status;
    if (status !== "inserted" && status !== "failed" && status !== "archived") {
      res.status(400).json({ ok: false, error: "status يجب أن يكون inserted|failed|archived" });
      return;
    }
    const error = (req.body as { error?: string })?.error;
    const item = await payloadStore.ack(req.params["id"] as string, status, error);
    if (!item) {
      res.status(404).json({ ok: false, error: "الحمولة غير موجودة" });
      return;
    }
    broadcast({ type: "payload:ack", id: item.payload.id, status: item.status });
    res.json({ ok: true, item });
  });

  /** تحويل حمولة إلى SVG جاهز للتنزيل/المعاينة (PNG يتم في متصفح تطبيق Canva). */
  app.get("/api/payloads/:id/render.svg", async (req, res) => {
    const item = await payloadStore.get(req.params["id"] as string);
    if (!item) {
      res.status(404).json({ ok: false, error: "الحمولة غير موجودة" });
      return;
    }
    const svg = payloadToSvg(item.payload);
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Content-Disposition", `inline; filename="${item.payload.id}.svg"`);
    res.send(svg);
  });

  // ── Canva proxy (عند توفر الرموز) ──────────────────────────────────────────

  function requireCanva(res: Response): CanvaClient | null {
    if (!canvaClient) {
      res.status(503).json({
        ok: false,
        code: "canva_not_configured",
        error: "بيانات Canva غير مهيأة. املأ CANVA_CLIENT_ID و CANVA_CLIENT_SECRET في .env",
      });
      return null;
    }
    return canvaClient;
  }

  app.get("/api/canva/designs", async (req, res) => {
    const client = requireCanva(res);
    if (!client) return;
    try {
      const result = await client.searchDesigns({
        query: typeof req.query["query"] === "string" ? req.query["query"] : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  /** رفع حمولة محفوظة إلى Canva كأصل (SVG للجداول/النصوص، أو رابط الصورة كما هو). */
  app.post("/api/canva/assets/from-payload/:id", async (req, res) => {
    const client = requireCanva(res);
    if (!client) return;
    const item = await payloadStore.get(req.params["id"] as string);
    if (!item) {
      res.status(404).json({ ok: false, error: "الحمولة غير موجودة" });
      return;
    }
    try {
      const p = item.payload;
      let asset;
      if ((p.kind === "image") && p.imageUrl && !p.imageDataUrl) {
        asset = await client.createAssetFromUrl({ name: p.title, url: p.imageUrl });
      } else if (p.imageDataUrl && p.kind === "image") {
        const match = /^data:([^;]+);base64,(.*)$/s.exec(p.imageDataUrl);
        if (!match) throw new Error("imageDataUrl ليس data URL base64 صالحاً");
        asset = await client.uploadAssetBinary({
          name: `${p.title}.img`,
          data: Buffer.from(match[2] as string, "base64"),
          mimeType: match[1] as string,
        });
      } else {
        const svg = payloadToSvg(p);
        asset = await client.uploadAssetBinary({
          name: `${p.title.replace(/[^\w\- ]+/g, "").trim() || p.id}.svg`,
          data: Buffer.from(svg, "utf-8"),
          mimeType: "image/svg+xml",
        });
      }
      res.status(201).json({ ok: true, asset });
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ── OAuth (PKCE) ───────────────────────────────────────────────────────────

  app.get("/oauth/canva/status", async (_req, res) => {
    const s = await tokenStore.status();
    res.json({
      ok: true,
      configured: config.canva.clientId.length > 0,
      connected: s.connected,
      expiresAt: s.expiresAt ?? null,
      redirectUri: config.canva.redirectUri,
    });
  });

  app.get("/oauth/canva/start", (req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    if (!config.canva.clientId || !config.canva.clientSecret) {
      res.status(503).send(
        htmlPage(
          "Canva غير مهيأ",
          `<h1>بيانات Canva ناقصة</h1><p>املأ <code>CANVA_CLIENT_ID</code> و<code>CANVA_CLIENT_SECRET</code> في ملف <code>.env</code> ثم أعد تشغيل الجسر.</p>`,
        ),
      );
      return;
    }
    const { codeVerifier, codeChallenge } = createPkcePair();
    const state = crypto.randomBytes(16).toString("hex");
    pendingOAuth.set(state, {
      verifier: codeVerifier,
      redirectUri: config.canva.redirectUri,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const url = buildAuthorizeUrl({
      authorizeUrl: config.canva.authorizeUrl,
      clientId: config.canva.clientId,
      redirectUri: config.canva.redirectUri,
      scopes: config.canva.scopes,
      codeChallenge,
      state,
    });
    logger.info(`[bridge] بدء OAuth — ${url}`);
    res.redirect(url);
  });

  app.get("/oauth/canva/callback", async (req, res) => {
    const code = typeof req.query["code"] === "string" ? req.query["code"] : "";
    const state = typeof req.query["state"] === "string" ? req.query["state"] : "";
    const oauthError = typeof req.query["error"] === "string" ? req.query["error"] : "";
    const pending = pendingOAuth.get(state);
    pendingOAuth.delete(state);
    if (oauthError) {
      res.status(400).send(htmlPage("فشل التفويض", `<h1>رفض Canva التفويض</h1><p><code>${escapeHtml(oauthError)}</code></p>`));
      return;
    }
    if (!code || !pending || pending.expiresAt < Date.now()) {
      res.status(400).send(
        htmlPage("رابط منتهٍ", `<h1>انتهت جلسة OAuth</h1><p>أعد المحاولة من <a href="/oauth/canva/start">/oauth/canva/start</a></p>`),
      );
      return;
    }
    try {
      const tokens = await exchangeCodeForTokens(
        {
          tokenUrl: config.canva.tokenUrl,
          clientId: config.canva.clientId,
          clientSecret: config.canva.clientSecret,
          code,
          codeVerifier: pending.verifier,
          redirectUri: pending.redirectUri,
        },
      );
      await tokenStore.save(tokens);
      logger.info("[bridge] تم الاتصال بـ Canva وحفظ الرموز بنجاح");
      broadcast({ type: "canva:connected" });
      res.send(
        htmlPage(
          "تم الاتصال بـ Canva",
          `<h1>✅ تم الاتصال بـ Canva بنجاح</h1><p>يمكنك الآن إغلاق هذه الصفحة والعودة إلى Arena / تطبيق Canva. الرموز تُجدَّد تلقائياً.</p>`,
        ),
      );
    } catch (err) {
      logger.error("[bridge] فشل تبادل OAuth:", err);
      res.status(502).send(
        htmlPage("خطأ OAuth", `<h1>فشل تبادل الرمز</h1><pre>${escapeHtml(err instanceof Error ? err.message : String(err))}</pre>`),
      );
    }
  });

  // Stateless Streamable HTTP uses the same stores as the bridge. A new MCP
  // server per request avoids session affinity, while long-lived streams are not supported.
  app.post("/mcp", async (req, res) => {
    const server = createMcpServer({ config, payloadStore, tokenStore, canvaClient });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_req, res) => res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logger.error("[bridge] request failed", err);
    res.status(500).json({ ok: false, error: "فشل الخادم أو التخزين الدائم" });
  });

  // 404 JSON موحد
  app.use((_req, res) => {
    res.status(404).json({ ok: false, error: "المسار غير موجود" });
  });

  const attachWebSocket = (server: Server): WebSocketServer => {
    const wss = new WebSocketServer({
      server,
      path: "/ws",
      verifyClient: ({ origin, req }: { origin: string; req: import("node:http").IncomingMessage }) => {
        if (!originAllowed(origin)) return false;
        if (!config.bridge.token) return true;
        // Browser WebSocket cannot set custom headers; query tokens may leak in
        // proxy logs, so prefer the header in non-browser clients.
        const supplied = req.headers["x-bridge-token"] ?? new URL(req.url ?? "/ws", "http://localhost").searchParams.get("token");
        return supplied === config.bridge.token;
      },
    });
    wss.on("connection", (ws) => {
      sockets.add(ws);
      ws.send(JSON.stringify({ type: "bridge:hello", time: new Date().toISOString() }));
      ws.on("close", () => sockets.delete(ws));
      ws.on("message", (data) => {
        try {
          const parsed = JSON.parse(String(data)) as { type?: string };
          if (parsed.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
        } catch {
          /* تجاهل الرسائل غير الصالحة */
        }
      });
    });
    return wss;
  };

  return { app, attachWebSocket, broadcast };
}
