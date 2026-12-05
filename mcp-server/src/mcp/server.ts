import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  payloadToSvg,
  validateArenaPayload,
  type ArenaPayload,
  type CanvaAssetRef,
} from "@arena-canva/shared";
import type { AppConfig } from "../config.js";
import { buildAuthorizeUrl, createPkcePair, exchangeCodeForTokens } from "../canva/auth.js";
import type { CanvaClient } from "../canva/client.js";
import type { TokenStore } from "../canva/token-store.js";
import type { PayloadStore } from "../payload-store.js";

export interface McpDeps {
  config: AppConfig;
  tokenStore: TokenStore;
  canvaClient: CanvaClient | null;
  payloadStore: PayloadStore;
}

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text" as const, text: `خطأ: ${message}` }],
  };
}

const payloadSchema = z
  .object({
    id: z.string().optional(),
    kind: z
      .enum(["text", "richtext", "table", "image", "svg", "json", "code", "mixed"])
      .optional(),
    title: z.string().optional(),
    text: z.string().optional(),
    richText: z
      .array(
        z
          .object({
            type: z.enum(["paragraph", "heading", "list-item", "quote", "code"]).optional(),
            text: z.string(),
            level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
            ordered: z.boolean().optional(),
          })
          .passthrough(),
      )
      .optional(),
    table: z
      .object({
        caption: z.string().optional(),
        headers: z.array(z.string()),
        rows: z.array(z.array(z.string())),
      })
      .passthrough()
      .optional(),
    imageUrl: z.string().optional(),
    imageDataUrl: z.string().optional(),
    imageAlt: z.string().optional(),
    svg: z.string().optional(),
    json: z.unknown().optional(),
    code: z.object({ language: z.string().optional(), code: z.string() }).optional(),
  })
  .passthrough();

/** رفع حمولة Arena إلى Canva كأصل: صورة برابط عام ← من URL، وإلا SVG/بيانات ثنائية. */
async function uploadPayloadToCanva(
  client: CanvaClient,
  payload: ArenaPayload,
): Promise<CanvaAssetRef & { jobId?: string }> {
  if (payload.kind === "image" && payload.imageUrl && !payload.imageDataUrl) {
    return client.createAssetFromUrl({ name: payload.title, url: payload.imageUrl });
  }
  if (payload.kind === "image" && payload.imageDataUrl) {
    const match = /^data:([^;]+);base64,(.*)$/s.exec(payload.imageDataUrl);
    if (!match) throw new Error("imageDataUrl ليس data URL بصيغة base64 صالحة");
    return client.uploadAssetBinary({
      name: `${payload.title || payload.id}.img`,
      data: Buffer.from(match[2] as string, "base64"),
      mimeType: match[1] as string,
    });
  }
  const svg = payloadToSvg(payload);
  const safeName = payload.title.replace(/[^\w\- ]+/g, "").trim() || payload.id;
  return client.uploadAssetBinary({
    name: `${safeName}.svg`,
    data: Buffer.from(svg, "utf-8"),
    mimeType: "image/svg+xml",
  });
}

/**
 * خادم MCP بأدوات Arena ↔ Canva.
 *
 * الأدوات مقسومة إلى ثلاث عائلات:
 *  - canva_* : Canva Connect API (تصاميم، أصول، تصدير، OAuth)
 *  - arena_* : قائمة انتظار الجسر (حمولات قادمة من إضافة Chrome)
 *  - تحويل محلي يعمل دون اتصال: arena_payload_to_svg
 */
export function createMcpServer(deps: McpDeps): McpServer {
  const { config, tokenStore, canvaClient, payloadStore } = deps;
  const server = new McpServer({
    name: "arena-canva-bridge",
    version: "1.0.0",
  });

  const requireClient = (): CanvaClient => {
    if (!canvaClient) {
      throw new Error(
        "Canva غير مهيأ: املأ CANVA_CLIENT_ID و CANVA_CLIENT_SECRET في .env ثم أعد تشغيل الخادم",
      );
    }
    return canvaClient;
  };

  server.registerTool(
    "canva_health",
    {
      title: "Canva connection health",
      description:
        "فحص حالة الاتصال بـ Canva Connect API والجسر المحلي: هل البيانات مهيأة؟ هل الرموز محفوظة؟ كم حمولة بانتظار الإدراج؟",
      inputSchema: {},
    },
    async () => {
      try {
        const [tokenStatus, counts] = await Promise.all([
          tokenStore.status(),
          payloadStore.counts(),
        ]);
        return ok({
          configured: config.canva.clientId.length > 0 && config.canva.clientSecret.length > 0,
          missingVars: config.missingCanvaVars,
          connected: tokenStatus.connected,
          tokenExpiresAt: tokenStatus.expiresAt ?? null,
          hasRefreshToken: tokenStatus.hasRefreshToken,
          redirectUri: config.canva.redirectUri,
          scopes: config.canva.scopes,
          bridgePayloads: counts,
          hint: tokenStatus.connected
            ? "متصل — الرموز ستُجدَّد تلقائياً عند الحاجة."
            : "غير متصل بعد: افتح http://localhost:8787/oauth/canva/start في المتصفح لإتمام OAuth مرة واحدة.",
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_get_auth_url",
    {
      title: "Build Canva OAuth authorize URL (PKCE)",
      description:
        "بناء رابط تفويض Canva (OAuth 2.0 + PKCE S256). افتح الرابط في المتصفح، وافق، ثم انسخ قيمة code من redirect_uri ومرّرها مع codeVerifier إلى canva_exchange_code. ملاحظة: codeVerifier سرّي — استخدمه محلياً فقط ولا تشاركه.",
      inputSchema: {
        redirectUri: z.string().url().optional().describe("افتراضياً CANVA_REDIRECT_URI من .env"),
      },
    },
    async ({ redirectUri }) => {
      try {
        if (!config.canva.clientId) {
          throw new Error("CANVA_CLIENT_ID غير معيّن في .env");
        }
        const redirect = redirectUri ?? config.canva.redirectUri;
        const { codeVerifier, codeChallenge } = createPkcePair();
        const state = crypto.randomBytes(16).toString("hex");
        const authorizeUrl = buildAuthorizeUrl({
          authorizeUrl: config.canva.authorizeUrl,
          clientId: config.canva.clientId,
          redirectUri: redirect,
          scopes: config.canva.scopes,
          codeChallenge,
          state,
        });
        return ok({
          authorizeUrl,
          codeVerifier,
          state,
          redirectUri: redirect,
          instructions:
            "1) افتح authorizeUrl ووافق على الأذونات. 2) سيحوّلك المتصفح إلى redirectUri وفيه ?code=...&state=... 3) استدعِ canva_exchange_code بالقيمتين.",
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_exchange_code",
    {
      title: "Exchange Canva OAuth code for tokens",
      description:
        "استبدال authorization code (من canva_get_auth_url) بـ access/refresh token وحفظهما محلياً مع تجديد تلقائي لاحق.",
      inputSchema: {
        code: z.string().min(1).describe("قيمة code من رابط إعادة التوجيه"),
        codeVerifier: z.string().min(1).describe("codeVerifier المرجع من canva_get_auth_url"),
        redirectUri: z.string().url().optional(),
      },
    },
    async ({ code, codeVerifier, redirectUri }) => {
      try {
        if (!config.canva.clientSecret) throw new Error("CANVA_CLIENT_SECRET غير معيّن في .env");
        const tokens = await exchangeCodeForTokens({
          tokenUrl: config.canva.tokenUrl,
          clientId: config.canva.clientId,
          clientSecret: config.canva.clientSecret,
          code,
          codeVerifier,
          redirectUri: redirectUri ?? config.canva.redirectUri,
        });
        await tokenStore.save(tokens);
        return ok({
          connected: true,
          expiresAt: new Date(tokens.expiresAt).toISOString(),
          hasRefreshToken: Boolean(tokens.refreshToken),
          scope: tokens.scope ?? null,
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_search_designs",
    {
      title: "Search Canva designs",
      description: "بحث في تصاميم مستخدم Canva عبر Connect API (GET /designs).",
      inputSchema: {
        query: z.string().optional().describe("كلمة بحث؛ اتركها فارغة لأحدث التصاميم"),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ query, limit }) => {
      try {
        return ok(await requireClient().searchDesigns({ query, limit }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_get_design",
    {
      title: "Get a Canva design",
      description: "جلب بيانات تصميم واحد بالمعرّف (GET /designs/{id}).",
      inputSchema: { designId: z.string().min(1) },
    },
    async ({ designId }) => {
      try {
        return ok(await requireClient().getDesign(designId));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_create_design",
    {
      title: "Create a Canva design",
      description:
        "إنشاء تصميم جديد: إما من preset جاهز (مثل instagram_post) أو بأبعاد مخصصة width×height.",
      inputSchema: {
        preset: z.string().optional(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        title: z.string().optional(),
      },
    },
    async (args) => {
      try {
        return ok(await requireClient().createDesign(args));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_upload_asset_from_url",
    {
      title: "Upload Canva asset from public URL",
      description:
        "رفع أصل إلى Canva من رابط HTTPS عام (POST /assets). Canva سيجلب الملف من الرابط — يجب أن يكون عاماً وقابلاً للوصول دون مصادقة.",
      inputSchema: {
        name: z.string().min(1),
        url: z.string().url(),
      },
    },
    async ({ name, url }) => {
      try {
        return ok(await requireClient().createAssetFromUrl({ name, url }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_get_asset",
    {
      title: "Get a Canva asset",
      description: "جلب بيانات أصل مرفوع سابقاً (GET /assets/{id}).",
      inputSchema: { assetId: z.string().min(1) },
    },
    async ({ assetId }) => {
      try {
        return ok(await requireClient().getAsset(assetId));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_upload_payload",
    {
      title: "Upload an Arena payload to Canva as an asset",
      description:
        "تحويل حمولة Arena (نص/جدول/SVG/صورة/JSON) ورفعها إلى Canva كأصل جاهز للإدراج: الجداول والنصوص تتحول إلى SVG، والصور برابط عام تُرفع من رابطها، والـ data URL تُرفع ثنائياً. مرّر payloadId (من قائمة الجسر) أو payload مباشرة.",
      inputSchema: {
        payloadId: z.string().optional().describe("معرّف حمولة في قائمة الجسر"),
        payload: payloadSchema.optional().describe("حمولة Arena كاملة عند غياب payloadId"),
      },
    },
    async ({ payloadId, payload }) => {
      try {
        const client = requireClient();
        let resolved: ArenaPayload;
        if (payloadId) {
          const queued = await payloadStore.get(payloadId);
          if (!queued) throw new Error(`الحمولة ${payloadId} غير موجودة في الجسر`);
          resolved = queued.payload;
        } else if (payload) {
          const result = validateArenaPayload(payload);
          if (!result.ok) throw new Error(`حمولة غير صالحة: ${result.errors.join("؛ ")}`);
          resolved = result.value;
          await payloadStore.add(resolved);
        } else {
          throw new Error("مرّر payloadId أو payload");
        }
        const asset = await uploadPayloadToCanva(client, resolved);
        return ok({ payloadId: resolved.id, kind: resolved.kind, asset });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_export_design",
    {
      title: "Export a Canva design",
      description:
        "تصدير تصميم إلى PNG/JPG/PDF/SVG/GIF/MP4 عبر Connect API. عند wait=true ينتظر اكتمال المهمة ويعيد روابط التنزيل.",
      inputSchema: {
        designId: z.string().min(1),
        format: z.enum(["png", "jpg", "pdf", "svg", "gif", "mp4"]),
        quality: z.number().int().min(1).max(100).optional().describe("لـ png/jpg فقط"),
        pages: z.array(z.number().int().min(0)).optional().describe("أرقام صفحات محددة (اختياري)"),
        wait: z.boolean().optional().describe("انتظار الاكتمال (افتراضي true)"),
      },
    },
    async ({ designId, format, quality, pages, wait }) => {
      try {
        const client = requireClient();
        if (wait === false) {
          return ok(await client.exportDesign({ designId, format, quality, pages }));
        }
        return ok(await client.exportAndWait({ designId, format, quality, pages }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "canva_get_export",
    {
      title: "Get export job status",
      description: "حالة مهمة تصدير سابقة (GET /exports/{jobId}) وروابط التنزيل عند الاكتمال.",
      inputSchema: { jobId: z.string().min(1) },
    },
    async ({ jobId }) => {
      try {
        return ok(await requireClient().getExport(jobId));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "arena_list_pending_payloads",
    {
      title: "List pending Arena payloads in the bridge",
      description:
        "عرض الحمولات التي التقطتها إضافة Chrome من محادثات Arena وتنتظر الإدراج في Canva (أو التي أرسلتها أدوات أخرى إلى الجسر).",
      inputSchema: {
        status: z.enum(["pending", "inserted", "failed", "archived"]).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
    },
    async ({ status, limit }) => {
      try {
        const items = await payloadStore.list(status, limit ?? 100);
        return ok({ count: items.length, items });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "arena_enqueue_payload",
    {
      title: "Enqueue an Arena payload into the bridge",
      description:
        "إضافة حمولة جديدة (نص منسق/جدول/صورة/SVG/JSON) إلى قائمة الجسر ليلتقطها تطبيق Canva أو تُرفع بأداة canva_upload_payload.",
      inputSchema: { payload: payloadSchema },
    },
    async ({ payload }) => {
      try {
        const result = validateArenaPayload(payload);
        if (!result.ok) throw new Error(`حمولة غير صالحة: ${result.errors.join("؛ ")}`);
        const queued = await payloadStore.add(result.value);
        return ok({ queued });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "arena_ack_payload",
    {
      title: "Acknowledge a bridge payload",
      description:
        "تأكيد إدراج حمولة في التصميم (inserted) أو تسجيل فشلها (failed — تُعاد إلى الانتظار حتى 5 محاولات) أو أرشفتها.",
      inputSchema: {
        payloadId: z.string().min(1),
        status: z.enum(["inserted", "failed", "archived"]),
        error: z.string().optional(),
      },
    },
    async ({ payloadId, status, error }) => {
      try {
        const item = await payloadStore.ack(payloadId, status, error);
        if (!item) throw new Error(`الحمولة ${payloadId} غير موجودة`);
        return ok({ item });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "arena_payload_to_svg",
    {
      title: "Convert an Arena payload to SVG (offline)",
      description:
        "تحويل محلي فوري لأي حمولة إلى SVG (جدول ← شبكة، نص منسق ← كتل، JSON/كود ← نص) دون أي اتصال بـ Canva. مفيد للمعاينة والتصحيح قبل الرفع.",
      inputSchema: { payload: payloadSchema },
    },
    async ({ payload }) => {
      try {
        const result = validateArenaPayload(payload);
        if (!result.ok) throw new Error(`حمولة غير صالحة: ${result.errors.join("؛ ")}`);
        return ok({ svg: payloadToSvg(result.value), kind: result.value.kind });
      } catch (err) {
        return fail(err);
      }
    },
  );

  return server;
}
