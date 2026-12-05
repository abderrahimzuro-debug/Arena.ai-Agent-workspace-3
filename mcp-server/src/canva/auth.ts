import crypto from "node:crypto";

/**
 * OAuth 2.0 + PKCE لصالح Canva Connect API.
 *
 * Canva يتطلب PKCE (code_challenge=S256) في تدفق authorization_code:
 *  1. نولّد code_verifier عشوائياً ونحسب challenge = BASE64URL(SHA256(verifier))
 *  2. المستخدم يزور authorizeUrl في المتصفح ويمنح الإذن
 *  3. Canva يعيد توجيهه إلى redirectUri مع ?code=...&state=...
 *  4. نستبدل code (+ verifier) بـ access_token/refresh_token عبر tokenUrl
 */

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** الطابع الزمني (ms) لانتهاء access_token. */
  expiresAt: number;
  scope?: string;
  tokenType?: string;
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

type FetchFn = typeof fetch;

function base64Url(buffer: Buffer): string {
  return buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** إنشاء زوج PKCE جديد (S256). */
export function createPkcePair(randomBytes: (n: number) => Buffer = crypto.randomBytes): PkcePair {
  const codeVerifier = base64Url(randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

/** التحقق أن challenge يطابق verifier (للاختبارات والتدقيق). */
export function verifyPkce(codeVerifier: string, codeChallenge: string): boolean {
  const computed = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  return computed === codeChallenge;
}

export function buildAuthorizeUrl(params: {
  authorizeUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge: string;
  state: string;
}): string {
  const url = new URL(params.authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.scopes.join(" "));
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", params.state);
  return url.toString();
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

function toTokenSet(raw: RawTokenResponse, previous?: TokenSet): TokenSet {
  if (!raw.access_token) {
    throw new Error(
      `Canva OAuth: رد غير صالح بدون access_token (${raw.error ?? "unknown"}: ${raw.error_description ?? ""})`,
    );
  }
  const expiresInMs = (raw.expires_in ?? 3600) * 1000;
  return {
    accessToken: raw.access_token,
    // Canva قد لا يعيد refresh_token جديداً في كل مرة — احتفظ بالقديم.
    refreshToken: raw.refresh_token ?? previous?.refreshToken,
    expiresAt: Date.now() + expiresInMs,
    scope: raw.scope ?? previous?.scope,
    tokenType: raw.token_type ?? "Bearer",
  };
}

async function postToken(
  tokenUrl: string,
  clientId: string,
  clientSecret: string,
  body: URLSearchParams,
  fetchFn: FetchFn,
  previous?: TokenSet,
): Promise<TokenSet> {
  const res = await fetchFn(tokenUrl, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(clientId, clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  const raw = (await res.json().catch(() => ({}))) as RawTokenResponse;
  if (!res.ok) {
    throw new Error(
      `Canva OAuth token endpoint فشل (${res.status}): ${raw.error_description ?? raw.error ?? res.statusText}`,
    );
  }
  return toTokenSet(raw, previous);
}

/** استبدال authorization code (+ PKCE verifier) برموز وصول. */
export function exchangeCodeForTokens(
  params: {
    tokenUrl: string;
    clientId: string;
    clientSecret: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  },
  fetchFn: FetchFn = fetch,
): Promise<TokenSet> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });
  return postToken(params.tokenUrl, params.clientId, params.clientSecret, body, fetchFn);
}

/** تجديد access_token من refresh_token. */
export function refreshAccessToken(
  params: { tokenUrl: string; clientId: string; clientSecret: string; refreshToken: string },
  fetchFn: FetchFn = fetch,
  previous?: TokenSet,
): Promise<TokenSet> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: params.refreshToken,
  });
  return postToken(params.tokenUrl, params.clientId, params.clientSecret, body, fetchFn, previous);
}
