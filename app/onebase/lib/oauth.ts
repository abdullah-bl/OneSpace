// OAuth 2.0 for a connector that runs as each person's own account (plans/21 §5): authorization
// code with PKCE (RFC 7636, S256), refresh, and for an MCP server the discovery the MCP
// authorization spec describes: the protected resource's metadata (RFC 9728) names its authorization
// server, whose metadata (RFC 8414, or OpenID discovery) gives the endpoints; a server that offers
// dynamic client registration (RFC 7591) gives a client id. The `resource` parameter (RFC 8707)
// names the MCP server on every request. Server code only: tokens never reach a browser or a log.

import { TIMEOUT_MS } from "./sourceQuery";

export type OAuthConfig = { authorizeUrl: string; tokenUrl: string; clientId: string; clientSecret?: string; scopes: string; resource?: string };
export type Tokens = { access: string; refresh?: string; expiresAt?: number; scope?: string };

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** A random value for `state` or the PKCE verifier (43+ characters, RFC 7636 §4.1). */
export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** S256: base64url(sha256(verifier)). */
export function challengeOf(verifier: string): string {
  return new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
}

export function hashState(state: string): string {
  return new Bun.CryptoHasher("sha256").update(`connector-state|${state}`).digest("hex");
}

/** The address the person's browser is sent to. */
export function authorizeUrl(c: Pick<OAuthConfig, "authorizeUrl" | "clientId" | "scopes" | "resource">, a: { redirectUri: string; state: string; verifier: string }): string {
  const u = new URL(c.authorizeUrl);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", c.clientId);
  u.searchParams.set("redirect_uri", a.redirectUri);
  if (c.scopes.trim()) u.searchParams.set("scope", c.scopes.trim());
  u.searchParams.set("state", a.state);
  u.searchParams.set("code_challenge", challengeOf(a.verifier));
  u.searchParams.set("code_challenge_method", "S256");
  if (c.resource) u.searchParams.set("resource", c.resource);
  return u.toString();
}

async function tokenCall(c: OAuthConfig, body: Record<string, string>): Promise<Tokens> {
  const form = new URLSearchParams({ ...body, client_id: c.clientId, ...(c.resource ? { resource: c.resource } : {}) });
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  // A confidential client sends its secret (client_secret_post: what most servers accept).
  if (c.clientSecret) form.set("client_secret", c.clientSecret);
  const res = await fetch(c.tokenUrl, { method: "POST", headers, body: form.toString(), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    // Some old servers answer form-encoded.
    j = Object.fromEntries(new URLSearchParams(text));
  }
  if (!res.ok || !j?.access_token) {
    // The provider's error code only (never the body: it may echo what was sent).
    const code = typeof j?.error === "string" ? j.error.replace(/[^\w.-]/g, "").slice(0, 60) : `HTTP ${res.status}`;
    throw new OAuthError(code);
  }
  const ttl = Number(j.expires_in);
  return {
    access: String(j.access_token),
    ...(j.refresh_token ? { refresh: String(j.refresh_token) } : {}),
    ...(Number.isFinite(ttl) && ttl > 0 ? { expiresAt: Date.now() + ttl * 1000 } : {}),
    ...(typeof j.scope === "string" ? { scope: j.scope.slice(0, 500) } : {}),
  };
}

export class OAuthError extends Error {
  constructor(public code: string) {
    super(`رفض نظام الدخول الطلب (${code})`);
  }
}

export function exchangeCode(c: OAuthConfig, a: { code: string; verifier: string; redirectUri: string }): Promise<Tokens> {
  return tokenCall(c, { grant_type: "authorization_code", code: a.code, code_verifier: a.verifier, redirect_uri: a.redirectUri });
}

export function refreshTokens(c: OAuthConfig, refresh: string): Promise<Tokens> {
  return tokenCall(c, { grant_type: "refresh_token", refresh_token: refresh });
}

// ---------------------------------------------------------------- MCP discovery

async function getJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, { headers: { Accept: "application/json", "MCP-Protocol-Version": "2025-06-18" }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** The well-known addresses for `name` under an issuer or resource URL (path-inserted first, then root). */
function wellKnown(base: string, name: string): string[] {
  const u = new URL(base);
  const path = u.pathname.replace(/\/+$/, "");
  return [...new Set([`${u.origin}/.well-known/${name}${path}`, `${u.origin}/.well-known/${name}`])];
}

export type Discovered = { authorizeUrl: string; tokenUrl: string; scopes: string; resource: string; registrationUrl?: string };

/**
 * What an MCP server advertises about signing in: its protected-resource metadata (from the
 * `WWW-Authenticate` header of a 401, or the well-known address), then its authorization server's.
 * Null when it advertises nothing.
 */
export async function discoverMcp(serverUrl: string): Promise<Discovered | null> {
  let resourceMeta: any = null;
  try {
    const probe = await fetch(serverUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "onespace", version: "1" } } }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const m = /resource_metadata="([^"]+)"/i.exec(probe.headers.get("www-authenticate") ?? "");
    if (m) resourceMeta = await getJson(new URL(m[1]!, serverUrl).toString());
  } catch {}
  if (!resourceMeta) for (const u of wellKnown(serverUrl, "oauth-protected-resource")) if ((resourceMeta = await getJson(u))) break;
  const issuer: string | undefined = Array.isArray(resourceMeta?.authorization_servers) ? resourceMeta.authorization_servers[0] : undefined;
  // A server without resource metadata: its own origin as the authorization server (the 2025-03-26 spec's fallback).
  const as = issuer ?? new URL(serverUrl).origin;
  let meta: any = null;
  for (const u of [...wellKnown(as, "oauth-authorization-server"), ...wellKnown(as, "openid-configuration")]) if ((meta = await getJson(u))) break;
  if (!meta?.authorization_endpoint || !meta?.token_endpoint) return null;
  const scopes: string[] = Array.isArray(resourceMeta?.scopes_supported) ? resourceMeta.scopes_supported : Array.isArray(meta.scopes_supported) ? meta.scopes_supported : [];
  return {
    authorizeUrl: String(meta.authorization_endpoint),
    tokenUrl: String(meta.token_endpoint),
    scopes: scopes.filter((s) => typeof s === "string").slice(0, 30).join(" "),
    resource: typeof resourceMeta?.resource === "string" ? resourceMeta.resource : serverUrl,
    ...(typeof meta.registration_endpoint === "string" ? { registrationUrl: meta.registration_endpoint } : {}),
  };
}

/** Dynamic client registration (RFC 7591): a public client that uses PKCE, for this callback. */
export async function registerClient(registrationUrl: string, redirectUri: string): Promise<{ clientId: string; clientSecret?: string }> {
  const res = await fetch(registrationUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_name: "OneSpace", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const j: any = await res.json().catch(() => null);
  if (!res.ok || !j?.client_id) throw new OAuthError(`registration ${res.status}`);
  return { clientId: String(j.client_id), ...(j.client_secret ? { clientSecret: String(j.client_secret) } : {}) };
}

/**
 * Where providers send the person back: the app's own address + /connectors/callback. The server's
 * ONEBASE_URL or APP_ORIGIN; else the address the browser says it is on (a dev setup).
 */
export function callbackUrl(browserOrigin?: string): string | null {
  const base = (process.env.ONEBASE_URL ?? process.env.APP_ORIGIN)?.trim().replace(/\/+$/, "");
  if (base) return `${base}/connectors/callback`;
  try {
    return browserOrigin ? `${new URL(browserOrigin).origin}/connectors/callback` : null;
  } catch {
    return null;
  }
}
