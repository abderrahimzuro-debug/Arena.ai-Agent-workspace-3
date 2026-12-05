import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildAuthorizeUrl,
  createPkcePair,
  exchangeCodeForTokens,
  refreshAccessToken,
  verifyPkce,
} from "../canva/auth.js";

describe("PKCE", () => {
  it("creates a matching S256 pair", () => {
    const { codeVerifier, codeChallenge } = createPkcePair();
    assert.equal(verifyPkce(codeVerifier, codeChallenge), true);
    assert.equal(verifyPkce("wrong", codeChallenge), false);
    assert.match(codeVerifier, /^[A-Za-z0-9_-]+$/);
    assert.equal(codeChallenge.length, 43); // base64url(sha256) بلا حشو
  });

  it("builds authorize URL with all required params", () => {
    const { codeChallenge } = createPkcePair();
    const url = new URL(
      buildAuthorizeUrl({
        authorizeUrl: "https://www.canva.com/api/oauth/authorize",
        clientId: "cid123",
        redirectUri: "http://localhost:8787/oauth/canva/callback",
        scopes: ["asset:read", "asset:write"],
        codeChallenge,
        state: "state-xyz",
      }),
    );
    assert.equal(url.searchParams.get("response_type"), "code");
    assert.equal(url.searchParams.get("client_id"), "cid123");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("code_challenge"), codeChallenge);
    assert.equal(url.searchParams.get("state"), "state-xyz");
    assert.match(url.searchParams.get("scope") ?? "", /asset:write/);
  });
});

describe("token endpoints", () => {
  it("exchanges code with Basic auth + form body", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody = "";
    const fakeFetch = (async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      seenUrl = String(url);
      seenAuth = init?.headers?.["Authorization"] ?? "";
      seenBody = init?.body ?? "";
      return new Response(
        JSON.stringify({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const tokens = await exchangeCodeForTokens(
      {
        tokenUrl: "https://api.canva.com/rest/v1/oauth/token",
        clientId: "cid",
        clientSecret: "sec",
        code: "code-1",
        codeVerifier: "verifier-1",
        redirectUri: "http://localhost:8787/oauth/canva/callback",
      },
      fakeFetch,
    );
    assert.equal(tokens.accessToken, "at-1");
    assert.equal(seenUrl, "https://api.canva.com/rest/v1/oauth/token");
    assert.equal(seenAuth, `Basic ${Buffer.from("cid:sec").toString("base64")}`);
    assert.match(seenBody, /grant_type=authorization_code/);
    assert.match(seenBody, /code_verifier=verifier-1/);
    assert.ok(tokens.expiresAt > Date.now());
  });

  it("refresh keeps previous refresh_token when Canva omits a new one", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ access_token: "at-2", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const tokens = await refreshAccessToken(
      {
        tokenUrl: "https://api.canva.com/rest/v1/oauth/token",
        clientId: "cid",
        clientSecret: "sec",
        refreshToken: "rt-old",
      },
      fakeFetch,
      { accessToken: "at-1", refreshToken: "rt-old", expiresAt: 0 },
    );
    assert.equal(tokens.accessToken, "at-2");
    assert.equal(tokens.refreshToken, "rt-old");
  });
});
