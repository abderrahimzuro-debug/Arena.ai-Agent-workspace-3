import path from "node:path";
import { fileURLToPath } from "node:url";

export interface AppConfig {
  canva: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    apiBaseUrl: string;
    authorizeUrl: string;
    tokenUrl: string;
    scopes: string[];
  };
  bridge: {
    port: number;
    host: string;
    token: string;
    allowedOrigins: string[];
  };
  tokenStorePath: string;
  payloadStorePath: string;
  /** أسماء المتغيرات الناقصة — لرسائل خطأ واضحة بدل الفشل الصامت. */
  missingCanvaVars: string[];
}

const DEFAULT_SCOPES = [
  "asset:read",
  "asset:write",
  "design:content:read",
  "design:content:write",
  "design:meta:read",
];

function resolvePath(p: string): string {
  if (path.isAbsolute(p)) return p;
  // نسبي إلى جذر المشروع (المجلد الأب لـ mcp-server) ما لم يوجد المسار محلياً.
  const fromCwd = path.resolve(process.cwd(), p);
  return fromCwd;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const clientId = env["CANVA_CLIENT_ID"] ?? "";
  const clientSecret = env["CANVA_CLIENT_SECRET"] ?? "";
  const missingCanvaVars: string[] = [];
  if (!clientId) missingCanvaVars.push("CANVA_CLIENT_ID");
  if (!clientSecret) missingCanvaVars.push("CANVA_CLIENT_SECRET");

  const apiBaseUrl = (env["CANVA_API_BASE_URL"] ?? "https://api.canva.com/rest/v1").replace(
    /\/$/,
    "",
  );
  const scopesRaw = env["CANVA_SCOPES"] ?? "";
  const scopes = scopesRaw
    ? scopesRaw.split(/[,\s]+/).filter(Boolean)
    : [...DEFAULT_SCOPES];

  return {
    canva: {
      clientId,
      clientSecret,
      redirectUri: env["CANVA_REDIRECT_URI"] ?? "http://localhost:8787/oauth/canva/callback",
      apiBaseUrl,
      authorizeUrl: "https://www.canva.com/api/oauth/authorize",
      tokenUrl: `${apiBaseUrl}/oauth/token`,
      scopes,
    },
    bridge: {
      port: Number(env["PORT"] ?? env["BRIDGE_PORT"] ?? 8787),
      host: env["BRIDGE_HOST"] ?? "127.0.0.1",
      token: env["BRIDGE_TOKEN"] ?? "",
      allowedOrigins: (env["BRIDGE_ALLOWED_ORIGINS"] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
    tokenStorePath: resolvePath(env["TOKEN_STORE_PATH"] ?? "data/tokens.json"),
    payloadStorePath: resolvePath(env["PAYLOAD_STORE_PATH"] ?? "data/payloads.json"),
    missingCanvaVars,
  };
}

/** جذر المستودع (للبحث عن .env عند التشغيل من أي مجلد). */
export function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url)); // .../mcp-server/dist
  return path.resolve(here, "..", "..");
}

// ملحوظة: تحميل ملفات .env يتم في index.ts (loadEnvFiles) قبل استدعاء loadConfig.

/** Refuse accidental public exposure without an independently generated secret. */
export function validateBridgeDeployment(config: AppConfig): void {
  const local = ["127.0.0.1", "localhost", "::1"].includes(config.bridge.host);
  if (!Number.isInteger(config.bridge.port) || config.bridge.port < 1 || config.bridge.port > 65535) {
    throw new Error("PORT/BRIDGE_PORT must be a valid TCP port");
  }
  if (!local) {
    if (config.bridge.token.length < 32) throw new Error("A BRIDGE_TOKEN of at least 32 characters is required for a non-loopback host");
    const redirect = new URL(config.canva.redirectUri);
    if (redirect.protocol !== "https:") throw new Error("A public deployment requires an HTTPS CANVA_REDIRECT_URI");
  }
}
