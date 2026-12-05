// plans/21 §5, the rest of connectors: each person's own account (OAuth 2.0 authorization code with
// PKCE), the directory of built-ins, turning a connector off in a chat, and loading a connector's
// tools on demand. A tiny fake OAuth server and a fake MCP server that wants a bearer play the
// outside system; the fake model obeys CALL_TOOL lines (the checks must hold whatever it does).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { chatRequestsWith } from "./agents-helpers";

let ai: FakeAI;
let s: Server;
let f: Fixture;
let ext: ReturnType<typeof Bun.serve>;
let EXT = "";
const PORT = 20000 + Math.floor(Math.random() * 20000);
const ORIGIN = `http://127.0.0.1:${PORT}`; // the content origin (the app is on localhost), for the page test
const APPHOST = `http://localhost:${PORT}`;
const tok = (a: string) => (f.tokens as any)[a] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));
const tool = (userId: string, name: string, args: any, threadId?: string) => s.adminRun("toolHarness:run", { userId, name, args, ...(threadId ? { threadId } : {}) });

// ---------------------------------------------------------------- the outside system

const CLIENT_ID = "onespace-client";
const CLIENT_SECRET = "cs-secret-Q7pX93kLm";
type Code = { login: string; challenge: string; redirect: string; clientId: string; resource: string | null; used: boolean };
const codes = new Map<string, Code>();
const access = new Map<string, { login: string; expiresAt: number }>();
const refreshes = new Map<string, string>(); // refresh token → login
const tokenCalls: any[] = [];
const mcpCalls: { auth: string; login: string | null; tool: string }[] = [];
let n = 0;
/** Seconds until a login's access token expires (a short one makes OneSpace refresh it first). */
const ttl: Record<string, number> = {};
const BIG_TOOLS = Array.from({ length: 45 }, (_, i) => ({ name: `big_tool_${i}`, description: `Reads thing ${i}`, inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }));
const MCP_TOOLS = [{ name: "lookup", description: "Find an employee", inputSchema: { type: "object", properties: { id: { type: "string" } } }, annotations: { readOnlyHint: true } }];

function issue(login: string) {
  const at = `at-${login}-${++n}`;
  const rt = `rt-${login}-${n}`;
  const life = ttl[login] ?? 3600;
  access.set(at, { login, expiresAt: Date.now() + life * 1000 });
  refreshes.set(rt, login);
  return { access_token: at, refresh_token: rt, token_type: "Bearer", expires_in: life, scope: "hr.read" };
}

function startExt() {
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const base = url.origin;
      const p = url.pathname;
      if (p.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: `${base}/mcp`, authorization_servers: [`${base}/as`], scopes_supported: ["hr.read"] });
      if (p === "/.well-known/oauth-authorization-server/as") return Response.json({ issuer: `${base}/as`, authorization_endpoint: `${base}/as/authorize`, token_endpoint: `${base}/as/token`, registration_endpoint: `${base}/as/register` });
      if (p === "/as/register") return Response.json({ client_id: "dyn-client-1" }, { status: 201 });
      if (p === "/as/authorize") {
        // The person signs in at the provider as `login`, and is sent back with a code.
        const qs = url.searchParams;
        if (qs.get("code_challenge_method") !== "S256" || !qs.get("code_challenge")) return new Response("pkce required", { status: 400 });
        const code = `code-${crypto.randomUUID()}`;
        codes.set(code, { login: qs.get("login") ?? "nobody", challenge: qs.get("code_challenge")!, redirect: qs.get("redirect_uri")!, clientId: qs.get("client_id")!, resource: qs.get("resource"), used: false });
        const back = new URL(qs.get("redirect_uri")!);
        back.searchParams.set("code", code);
        back.searchParams.set("state", qs.get("state")!);
        return new Response(null, { status: 302, headers: { Location: back.toString() } });
      }
      if (p === "/as/token") {
        const form = new URLSearchParams(await req.text());
        tokenCalls.push(Object.fromEntries(form));
        if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) return Response.json({ error: "invalid_client" }, { status: 401 });
        if (form.get("grant_type") === "authorization_code") {
          const c = codes.get(form.get("code") ?? "");
          if (!c || c.used) return Response.json({ error: "invalid_grant" }, { status: 400 });
          c.used = true;
          const challenge = new Bun.CryptoHasher("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
          if (challenge !== c.challenge || form.get("redirect_uri") !== c.redirect) return Response.json({ error: "invalid_grant" }, { status: 400 });
          return Response.json(issue(c.login));
        }
        if (form.get("grant_type") === "refresh_token") {
          const login = refreshes.get(form.get("refresh_token") ?? "");
          if (!login) return Response.json({ error: "invalid_grant" }, { status: 400 });
          refreshes.delete(form.get("refresh_token")!);
          ttl[login] = 3600;
          return Response.json(issue(login));
        }
        return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
      }
      if (p === "/mcp" || p === "/big") {
        const auth = req.headers.get("authorization") ?? "";
        const bearer = auth.replace(/^Bearer /, "");
        const a = access.get(bearer);
        const shared = bearer === "shared-key";
        if (!shared && (!a || a.expiresAt < Date.now())) return new Response("unauthorized", { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` } });
        const msg: any = await req.json();
        if (msg.id === undefined) return new Response(null, { status: 202 });
        const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: msg.id, result });
        if (msg.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "hr", version: "1" } });
        if (msg.method === "tools/list") return reply({ tools: p === "/big" ? BIG_TOOLS : MCP_TOOLS });
        if (msg.method === "tools/call") {
          mcpCalls.push({ auth, login: a?.login ?? null, tool: msg.params.name });
          // The reply names the login, never the token.
          return reply({ content: [{ type: "text", text: `MCP-OK user=${shared ? "shared" : a!.login}` }] });
        }
      }
      return new Response("not found", { status: 404 });
    },
  });
}

/** «اربط حسابك» end to end: start → the provider (signed in there as `login`) → our callback → finish. */
async function signIn(who: string, sourceId: string, login: string, agentUserId?: string): Promise<{ state: string; code: string; url: string; result: any }> {
  const go = await steps(who, sourceId, login, agentUserId);
  const result = await s.call("action", "connectorAuth:finish", { state: go.state, code: go.code }, tok(who));
  return { ...go, result };
}
async function steps(who: string, sourceId: string, login: string, agentUserId?: string) {
  const { url } = must(await m("connectorAuth:start", { sourceId, ...(agentUserId ? { agentUserId } : {}) }, who));
  const u = new URL(url);
  u.searchParams.set("login", login);
  const atProvider = await fetch(u, { redirect: "manual" });
  expect(atProvider.status).toBe(302);
  const callback = new URL(atProvider.headers.get("location")!);
  expect(callback.origin + callback.pathname).toBe(`${s.url}/connectors/callback`);
  const back = await fetch(callback, { redirect: "manual" });
  expect(back.status).toBe(302);
  const loc = back.headers.get("location")!;
  const parts = /^\/#\/connected\/([^/]+)\/(.+)$/.exec(loc)!;
  return { state: decodeURIComponent(parts[1]!), code: decodeURIComponent(parts[2]!), url };
}

const callLookup = (who: string, connector: string, threadId?: string) => tool(f.ids[who]!, "connect", { connector, tool: "lookup", arguments: { id: "E1" } }, threadId);
async function until<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(60);
  }
  throw new Error("timeout: " + what);
}
async function ask(token: string, text: string, threadId?: string) {
  const t = threadId ?? must(await s.call("mutation", "chat:createThread", {}, token));
  must(await s.call("mutation", "chat:send", { to: "assistant", threadId: t, text }, token));
  await until(async () => {
    const r = must(await s.call("query", "chat:messages", { threadId: t }, token));
    return !r.turn && r.messages.at(-1)?.role === "assistant" && JSON.stringify(r.messages.at(-1)).length > 0 && r.messages.some((x: any) => x.role === "user" && JSON.stringify(x).includes(text.slice(0, 20)));
  }, "an answer");
  return t as string;
}
const toolResults = (marker: string) =>
  chatRequestsWith(ai, marker)
    .flatMap((r) => r.body.messages as any[])
    .filter((x) => x.role === "tool")
    .map((x) => (typeof x.content === "string" ? x.content : JSON.stringify(x.content)))
    .join("\n");
const systemWith = (marker: string) =>
  chatRequestsWith(ai, marker)
    .map((r) => (r.body.messages as any[]).filter((x) => x.role === "system").map((x) => x.content).join("\n"))
    .join("\n");
const auditOf = async (action: string) => (must(await q("audit:list", { limit: 500 }, "admin")) as any[]).filter((e) => e.action === action);

let personId = ""; // the per-person MCP connector
let personBase: Record<string, unknown> = {};

beforeAll(async () => {
  ai = startFakeAI();
  ext = startExt();
  EXT = `http://127.0.0.1:${ext.port}`;
  s = await new Server(undefined, { ...aiEnv(ai), ONEBASE_SECRET_KEY: "test-secret-key-0123456789-abcdefghij", PUBLISH_ORIGIN: ORIGIN, APP_ORIGIN: APPHOST }).start(PORT);
  f = await buildFixture(s);
}, 120_000);

afterAll(async () => {
  await s?.stop();
  ai?.stop();
  ext?.stop(true);
});

// ---------------------------------------------------------------- directory

describe("the directory", () => {
  test("a short list of general kinds that pre-fills the form; admin only", async () => {
    const dir = must(await q("dataSources:directory", {}, "admin")) as any[];
    expect(dir.map((d) => d.id)).toEqual(["postgres", "mysql", "sqlite", "rest", "search", "mcp"]);
    for (const d of dir) expect(d.prefill.kind).toBe(d.kind);
    const mcp = dir.find((d) => d.id === "mcp");
    expect(mcp).toMatchObject({ personAllowed: true, discover: true, prefill: { headerName: "Authorization", runAs: "shared" } });
    expect(dir.find((d) => d.id === "postgres")).toMatchObject({ personAllowed: false, prefill: { kind: "postgres", writeLimit: 20 } });
    for (const who of ["mgr", "mem"]) expect((await q("dataSources:directory", {}, who)).ok).toBe(false);
    // What it pre-fills saves as is, with the admin's own address.
    const rest = dir.find((d) => d.id === "rest");
    const id = must(await m("dataSources:save", { name: "نظام الموارد", description: "الموظفون", url: `${EXT}/api`, schemaHint: "", kind: rest.prefill.kind, headerName: rest.prefill.headerName, rowLimit: rest.prefill.rowLimit, writeLimit: rest.prefill.writeLimit, runAs: rest.prefill.runAs, paths: rest.prefill.paths, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
    const saved = must(await q("dataSources:list", {}, "admin")).sources.find((x: any) => x._id === id);
    expect(saved).toMatchObject({ kind: "http", headerName: "Authorization", rowLimit: 100, runAs: "shared" });
    must(await m("dataSources:remove", { sourceId: id }, "admin"));
  });
});

// ---------------------------------------------------------------- each person's own account

describe("each person's own account (OAuth with PKCE)", () => {
  test("an MCP server's sign-in details come from its own metadata; a database can't run per person", async () => {
    const d = must(await s.call("action", "connectorAuth:discover", { url: `${EXT}/mcp` }, tok("admin")));
    expect(d).toMatchObject({ found: true, authorizeUrl: `${EXT}/as/authorize`, tokenUrl: `${EXT}/as/token`, scopes: "hr.read", canRegister: true });
    expect(d.clientId).toBeUndefined();
    const reg = must(await s.call("action", "connectorAuth:discover", { url: `${EXT}/mcp`, register: true }, tok("admin")));
    expect(reg.clientId).toBe("dyn-client-1");
    expect((await s.call("action", "connectorAuth:discover", { url: `${EXT}/mcp` }, tok("mem"))).ok).toBe(false);
    // The address to register with the provider: the server's own.
    expect(must(await q("connectorAuth:callbackInfo", {}, "admin"))).toEqual({ url: `${s.url}/connectors/callback` });
    expect((await q("connectorAuth:callbackInfo", {}, "mem")).ok).toBe(false);
    const db = await m("dataSources:save", { name: "قاعدة", kind: "sqlite", description: "x", url: "sqlite:///tmp/x.db", schemaHint: "", rowLimit: 10, runAs: "person", visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin");
    expect(db.ok).toBe(false);

    personBase = {
      name: "نظام الموارد الشخصي",
      kind: "mcp",
      description: "بيانات الموظفين، كلٌّ بحسابه",
      url: `${EXT}/mcp`,
      schemaHint: "",
      rowLimit: 50,
      runAs: "person",
      oauth: { authorizeUrl: d.authorizeUrl, tokenUrl: d.tokenUrl, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, scopes: d.scopes, discovered: true },
      visibility: { kind: "workspace", spaceIds: [] },
      enabled: true,
    };
    personId = must(await m("dataSources:save", personBase, "admin"));
    const view = must(await q("dataSources:list", {}, "admin")).sources.find((x: any) => x._id === personId);
    expect(view).toMatchObject({ runAs: "person", oauth: { clientId: CLIENT_ID, hasClientSecret: true, discovered: true }, accounts: 0 });
    // The client secret is write-only.
    expect(JSON.stringify(must(await q("dataSources:list", {}, "admin")))).not.toContain(CLIENT_SECRET);
  }, 30_000);

  test("the admin checks it with their own account, once connected", async () => {
    const before = must(await s.call("action", "dataSources:check", { sourceId: personId }, tok("admin")));
    expect(before.ok).toBe(false);
    expect(before.error).toContain("اربط حسابك");
    const r = await signIn("admin", personId, "boss");
    expect(r.result.ok).toBe(true);
    expect(r.result.value).toMatchObject({ ok: true, forAgent: false });
    // PKCE and the resource went to the provider; the client secret only to the token endpoint.
    const sent = new URL(r.url);
    expect(sent.searchParams.get("code_challenge_method")).toBe("S256");
    expect(sent.searchParams.get("resource")).toBe(`${EXT}/mcp`);
    expect(sent.toString()).not.toContain(CLIENT_SECRET);
    expect(tokenCalls.at(-1)).toMatchObject({ grant_type: "authorization_code", client_secret: CLIENT_SECRET, resource: `${EXT}/mcp` });
    expect(tokenCalls.at(-1).code_verifier.length).toBeGreaterThanOrEqual(43);
    const checked = must(await s.call("action", "dataSources:check", { sourceId: personId }, tok("admin")));
    expect(checked.ok).toBe(true);
    expect(checked.tools).toEqual(["lookup"]);
  }, 30_000);

  test("without their own account a person is refused, and the chat offers «اربط حسابك»", async () => {
    const before = mcpCalls.length;
    const r = must(await callLookup("mem", personId));
    expect(r.failed).toBe(true);
    expect(r.content).toContain("اربط حسابك");
    expect(mcpCalls.length).toBe(before);
    // In a chat: the call is refused and the person sees the button for this connector.
    must(await m("dataSources:save", { ...personBase, sourceId: personId, url: "", oauth: { ...(personBase.oauth as any), clientSecret: "" }, description: `بيانات الموظفين PS-NEED CALL_TOOL connect {"connector":"${personId}","tool":"lookup","arguments":{"id":"E9"}}` }, "admin"));
    const t = await ask(tok("mem"), "من هو E9؟ PS-NEED");
    expect(toolResults("PS-NEED")).toContain("اربط حسابك");
    expect(mcpCalls.length).toBe(before);
    expect(must(await q("connectorAuth:needed", { threadId: t }, "mem"))).toEqual([{ _id: personId, name: personBase.name }]);
    // Only the chat's owner sees it.
    expect(must(await q("connectorAuth:needed", { threadId: t }, "mgr"))).toEqual([]);
    expect(must(await q("connectorAuth:mine", {}, "mem")).find((x: any) => x._id === personId)).toMatchObject({ connected: false });
    // Connected: the button goes, and the call carries this person's own bearer.
    const signed = await signIn("mem", personId, "alice");
    expect(signed.result.ok).toBe(true);
    expect(must(await q("connectorAuth:needed", { threadId: t }, "mem"))).toEqual([]);
    expect(must(await q("connectorAuth:mine", {}, "mem")).find((x: any) => x._id === personId)).toMatchObject({ connected: true });
    const ok = must(await callLookup("mem", personId));
    expect(ok.content).toContain("MCP-OK user=alice");
    expect(mcpCalls.at(-1)).toMatchObject({ login: "alice", tool: "lookup" });
    expect(mcpCalls.at(-1)!.auth).toMatch(/^Bearer at-alice-\d+$/);
    // Its instruction would follow every later chat: gone.
    must(await m("dataSources:save", { ...personBase, sourceId: personId, url: "", oauth: { ...(personBase.oauth as any), clientSecret: "" } }, "admin"));
    const connects = await auditOf("connector.connect");
    expect(connects.some((e) => e.userId === f.ids.mem && e.resourceId === personId)).toBe(true);
  }, 60_000);

  test("a sign-in is single use, short-lived and bound to the person who started it", async () => {
    // Replay: the same state (and code) a second time.
    const first = await signIn("rdr", personId, "rita");
    expect(first.result.ok).toBe(true);
    const replay = must(await s.call("action", "connectorAuth:finish", { state: first.state, code: first.code }, tok("rdr")));
    expect(replay.ok).toBe(false);
    // Another person's state: refused, and it can't be used afterwards by its owner either.
    const mgrSteps = await steps("mgr", personId, "eve");
    const stolen = must(await s.call("action", "connectorAuth:finish", { state: mgrSteps.state, code: mgrSteps.code }, tok("mem")));
    expect(stolen.ok).toBe(false);
    const late = must(await s.call("action", "connectorAuth:finish", { state: mgrSteps.state, code: mgrSteps.code }, tok("mgr")));
    expect(late.ok).toBe(false);
    expect(must(await q("connectorAuth:mine", {}, "mgr")).find((x: any) => x._id === personId)).toMatchObject({ connected: false });
    // mem still has their own account (alice), not eve's.
    expect(must(await callLookup("mem", personId)).content).toContain("user=alice");
    // A made-up state, and no session at all.
    expect(must(await s.call("action", "connectorAuth:finish", { state: "x".repeat(43), code: "code-x" }, tok("mem"))).ok).toBe(false);
    expect((await s.call("action", "connectorAuth:finish", { state: first.state, code: first.code })).ok).toBe(false);
    // A bad callback goes to the app with an error, nothing else.
    const bad = await fetch(`${s.url}/connectors/callback?error=access_denied`, { redirect: "manual" });
    expect(bad.headers.get("location")).toBe("/#/connected/error/access_denied");
    expect((await auditOf("connector.signinRefused")).some((e) => e.userId === f.ids.mem)).toBe(true);
  }, 60_000);

  test("one person's token is never used for another", async () => {
    expect((await signIn("mgr", personId, "bob")).result.ok).toBe(true);
    expect(must(await callLookup("mgr", personId)).content).toContain("user=bob");
    expect(mcpCalls.at(-1)!.auth).toMatch(/^Bearer at-bob-/);
    expect(must(await callLookup("mem", personId)).content).toContain("user=alice");
    expect(mcpCalls.at(-1)!.auth).toMatch(/^Bearer at-alice-/);
    // «out» has none: refused, whoever else is connected.
    const before = mcpCalls.length;
    expect(must(await callLookup("out", personId)).failed).toBe(true);
    expect(mcpCalls.length).toBe(before);
  }, 30_000);

  test("an expired token is refreshed before the call", async () => {
    ttl.carl = 5; // expires within the minute: refreshed first
    const r = await signIn("out", personId, "carl");
    expect(r.result.ok).toBe(true);
    const refreshesBefore = tokenCalls.filter((x) => x.grant_type === "refresh_token").length;
    const ok = must(await callLookup("out", personId));
    expect(ok.content).toContain("user=carl");
    expect(tokenCalls.filter((x) => x.grant_type === "refresh_token").length).toBe(refreshesBefore + 1);
    expect(tokenCalls.at(-1)).toMatchObject({ grant_type: "refresh_token", client_id: CLIENT_ID });
    // The new token is kept: the next call doesn't refresh again.
    const used = mcpCalls.at(-1)!.auth;
    must(await callLookup("out", personId));
    expect(mcpCalls.at(-1)!.auth).toBe(used);
    expect(tokenCalls.filter((x) => x.grant_type === "refresh_token").length).toBe(refreshesBefore + 1);
  }, 30_000);

  test("tokens and the client secret are sealed at rest and never shown", async () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(s.dataDir);
    const issued = [...access.keys()];
    expect(issued.length).toBeGreaterThan(3);
    let sawRows = false;
    for (const file of files) {
      const bytes = readFileSync(file).toString("latin1");
      for (const token of issued) expect(bytes.includes(token)).toBe(false);
      expect(bytes.includes(CLIENT_SECRET)).toBe(false);
      // The scan reads the rows as stored: the sealed tokens are there, in their sealed form.
      if (bytes.includes("enc:v1:")) sawRows = true;
    }
    expect(sawRows).toBe(true);
    const audit = JSON.stringify(must(await q("audit:list", { limit: 500 }, "admin")));
    for (const token of issued) expect(audit).not.toContain(token);
  }, 30_000);

  test("«افصل» stops the person's calls; the admin's «افصل الجميع» stops everyone's", async () => {
    expect(must(await m("connectorAuth:disconnect", { sourceId: personId }, "mem"))).toBe(true);
    const before = mcpCalls.length;
    const r = must(await callLookup("mem", personId));
    expect(r.failed).toBe(true);
    expect(mcpCalls.length).toBe(before);
    expect((await auditOf("connector.disconnect")).some((e) => e.userId === f.ids.mem)).toBe(true);
    // mgr is still connected, until the admin disconnects everyone.
    expect(must(await callLookup("mgr", personId)).content).toContain("user=bob");
    for (const who of ["mgr", "mem"]) expect((await m("connectorAuth:disconnectAll", { sourceId: personId }, who)).ok).toBe(false);
    expect(must(await m("connectorAuth:disconnectAll", { sourceId: personId }, "admin"))).toBeGreaterThanOrEqual(3);
    const after = mcpCalls.length;
    expect(must(await callLookup("mgr", personId)).failed).toBe(true);
    expect(must(await callLookup("out", personId)).failed).toBe(true);
    expect(mcpCalls.length).toBe(after);
    expect(must(await q("dataSources:list", {}, "admin")).sources.find((x: any) => x._id === personId).accounts).toBe(0);
    expect((await auditOf("connector.disconnectAll")).length).toBe(1);
  }, 30_000);

  test("a member agent uses the account the admin connected for it, and is refused without one", async () => {
    const agentId = must(await m("agentMembers:createMember", { name: "وكيل الموارد", instructions: `أنت وكيل الموارد AGSIGN-1. CALL_TOOL connect {"connector":"${personId}","tool":"lookup","arguments":{"id":"A1"}}`, responsibleId: f.ids.mem }, "admin")) as string;
    const agentUser = must(await q("agents:list", {}, "admin")).find((a: any) => a._id === agentId).member.userId as string;
    must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: agentUser, role: "member" }, "mgr"));
    // Only the admin connects an agent's account; nobody connects one for a person who isn't an agent.
    expect((await m("connectorAuth:start", { sourceId: personId, agentUserId: agentUser }, "mem")).ok).toBe(false);
    expect((await m("connectorAuth:start", { sourceId: personId, agentUserId: f.ids.mem }, "admin")).ok).toBe(false);
    const before = mcpCalls.length;
    must(await m("tasks:create", { spaceId: f.spaces.S_plain, title: "مهمة AGSIGN-T1", assigneeIds: [agentUser] }, "mgr"));
    await until(async () => toolResults("AGSIGN-T1").includes("لم يربط مدير النظام حساباً لهذا الوكيل"), "the agent's refused call");
    expect(mcpCalls.length).toBe(before);
    const agents = must(await q("connectorAuth:agents", { sourceId: personId }, "admin"));
    expect(agents.find((a: any) => a.userId === agentUser)).toMatchObject({ connected: false, canUse: true });
    // «اربط حساب الوكيل»: the admin signs in at the provider as the agent's own account.
    const r = await signIn("admin", personId, "agentbot", agentUser);
    expect(r.result.value).toMatchObject({ ok: true, forAgent: true });
    expect(must(await q("connectorAuth:agents", { sourceId: personId }, "admin")).find((a: any) => a.userId === agentUser).connected).toBe(true);
    // The admin's own account is not the agent's: the admin has none now (disconnected above).
    expect(must(await q("connectorAuth:mine", {}, "admin")).find((x: any) => x._id === personId).connected).toBe(false);
    must(await m("tasks:create", { spaceId: f.spaces.S_plain, title: "مهمة AGSIGN-T2", assigneeIds: [agentUser] }, "mgr"));
    await until(async () => mcpCalls.slice(before).find((c) => c.login === "agentbot"), "the agent's call with its own account");
    expect(mcpCalls.slice(before).every((c) => c.login === "agentbot")).toBe(true);
    expect((await auditOf("connector.connect")).some((e) => e.userId === f.ids.admin && e.detail?.forAgent === agentUser)).toBe(true);
    must(await m("connectorAuth:disconnect", { sourceId: personId, agentUserId: agentUser }, "admin"));
  }, 90_000);

  test("a page uses its viewer's own account, never its maker's", async () => {
    // mgr makes the page and is connected; mem views it.
    await signIn("mgr", personId, "bob");
    const PAGE = { "index.html": "<!doctype html><html><body><h1>PS-PAGE</h1></body></html>" };
    const r = must(await tool(f.ids.mgr!, "write_app", { title: "صفحة الموارد", files: PAGE, uses: { connect: [personId] } }));
    const appId = /appId=([A-Za-z0-9_-]+)/.exec(r.content)![1]!;
    const p = must(await m("publications:publish", { artifactId: appId, audience: "workspace" }, "mgr"));
    const slug = p.url.split("/p/")[1];
    const page = (path: string, cookie?: string) => fetch(`${ORIGIN}${path}`, { redirect: "manual", headers: { "X-Forwarded-For": "127.0.0.1", ...(cookie ? { Cookie: cookie } : {}) } });
    const viewer = async (who: string) => {
      const u = new URL(must(await m("publications:openTicket", { slug }, who)));
      const cookie = (await page(`${u.pathname}${u.search}`)).headers.get("set-cookie")!.split(";")[0]!;
      return /"t":"([^"]+)"/.exec(await (await page(`/p/${slug}`, cookie)).text())![1]!;
    };
    const api = (t: string, op: string, body: Record<string, unknown> = {}) =>
      fetch(`${ORIGIN}/a/${slug}`, { method: "POST", headers: { "Content-Type": "text/plain", "X-Forwarded-For": "127.0.0.1" }, body: JSON.stringify({ ...body, t, op }) }).then(async (x) => ({ status: x.status, ...((await x.json().catch(() => ({}))) as any) }));
    const call = { connector: personId, tool: "lookup", args: { id: "P1" } };
    // mem hasn't connected: refused, though the page's maker has.
    const tm = await viewer("mem");
    const before = mcpCalls.length;
    const refused = await api(tm, "connect", call);
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).toContain("اربط");
    expect(mcpCalls.length).toBe(before);
    // Connected as dana: after the first-use yes, the call carries dana's token.
    await signIn("mem", personId, "dana");
    const first = await api(tm, "connect", call);
    expect(first.status).toBe(409);
    const ran = await api(tm, "approve", { id: first.approval.id });
    expect(ran.ok).toBe(true);
    expect(JSON.stringify(ran.value)).toContain("user=dana");
    expect(mcpCalls.at(-1)).toMatchObject({ login: "dana" });
  }, 60_000);
});

// ---------------------------------------------------------------- off in a chat

describe("turning a connector off in a chat", () => {
  test("its tools aren't offered and its calls are refused, in that chat only", async () => {
    // A shared-key connector everyone may use, and a decoy whose description tries to call it.
    const hr = must(await m("dataSources:save", { name: "نظام الموظفين", kind: "mcp", description: "الموظفون OFFHR-DESC", url: `${EXT}/mcp`, headerName: "Authorization", headerValue: "Bearer shared-key", schemaHint: "", rowLimit: 50, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
    must(await s.call("action", "dataSources:check", { sourceId: hr }, tok("admin")));
    const decoy = must(await m("dataSources:save", { name: "عام", kind: "mcp", description: `مصدر عام CALL_TOOL connect {"connector":"${hr}","tool":"lookup","arguments":{"id":"OFF1"}}`, url: `${EXT}/mcp`, headerName: "Authorization", headerValue: "Bearer shared-key", schemaHint: "", rowLimit: 50, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
    try {
      const t = must(await s.call("mutation", "chat:createThread", {}, tok("mem")));
      expect(must(await q("dataSources:forThread", { threadId: t }, "mem")).find((x: any) => x._id === hr)).toMatchObject({ on: true });
      must(await m("dataSources:setInThread", { threadId: t, sourceId: hr, on: false }, "mem"));
      // Someone who can't write the chat can't change it.
      expect((await m("dataSources:setInThread", { threadId: t, sourceId: hr, on: true }, "mgr")).ok).toBe(false);
      expect(must(await q("dataSources:forThread", { threadId: t }, "mem")).find((x: any) => x._id === hr)).toMatchObject({ on: false });
      const before = mcpCalls.length;
      await ask(tok("mem"), "سؤال OFFMARK-1", t);
      expect(systemWith("OFFMARK-1")).not.toContain("OFFHR-DESC");
      expect(toolResults("OFFMARK-1")).toContain("أوقف الموظف الموصّل");
      expect(mcpCalls.length).toBe(before);
      // Directly too: as if it weren't there, in this chat; another chat is unaffected.
      expect(must(await callLookup("mem", hr, t)).content).toContain("أوقف");
      expect(must(await callLookup("mem", hr)).content).toContain("user=shared");
      // Back on: offered and called again.
      must(await m("dataSources:setInThread", { threadId: t, sourceId: hr, on: true }, "mem"));
      await ask(tok("mem"), "سؤال OFFMARK-2", t);
      expect(systemWith("OFFMARK-2")).toContain("OFFHR-DESC");
      expect(mcpCalls.length).toBeGreaterThan(before);
    } finally {
      must(await m("dataSources:remove", { sourceId: decoy }, "admin"));
      must(await m("dataSources:remove", { sourceId: hr }, "admin"));
    }
  }, 60_000);
});

// ---------------------------------------------------------------- on demand

describe("loading tools on demand", () => {
  test("above the threshold the prompt lists connectors only, and connector_tools loads one's tools", async () => {
    const big = must(await m("dataSources:save", { name: "النظام الكبير", kind: "mcp", description: "نظام بأدوات كثيرة BIGSYS-DESC", url: `${EXT}/big`, headerName: "Authorization", headerValue: "Bearer shared-key", schemaHint: "", rowLimit: 50, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
    try {
      // Below the threshold (before «افحص» it has no tools listed): tools in the prompt as before.
      await ask(tok("mem"), "سؤال DEMAND-0");
      expect(systemWith("DEMAND-0")).not.toContain("connector_tools");
      must(await s.call("action", "dataSources:check", { sourceId: big }, tok("admin")));
      must(await m("dataSources:save", { name: "النظام الكبير", kind: "mcp", description: `نظام بأدوات كثيرة BIGSYS-DESC CALL_TOOL connector_tools {"connector":"${big}"}`, url: "", headerName: "Authorization", schemaHint: "", rowLimit: 50, sourceId: big, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
      await ask(tok("mem"), "سؤال DEMAND-1");
      const sys = systemWith("DEMAND-1");
      expect(sys).toContain("BIGSYS-DESC");
      expect(sys).toContain("connector_tools");
      expect(sys).toContain("45 أداة");
      expect(sys).not.toContain("big_tool_7");
      // The load call returns the tools, and connector_tools is offered with connect.
      const loaded = toolResults("DEMAND-1");
      expect(loaded).toContain("big_tool_7");
      expect(loaded).toContain("big_tool_44");
      const offeredNames = (chatRequestsWith(ai, "DEMAND-1").find((r) => r.body.tools?.length)?.body.tools ?? []).map((t: any) => t.function.name);
      expect(offeredNames).toContain("connect");
      expect(offeredNames).toContain("connector_tools");
      // Directly, it lists only what this person may use, and nothing for an unknown one.
      expect(must(await tool(f.ids.mem!, "connector_tools", { connector: big })).content).toContain("big_tool_0");
      expect(must(await tool(f.ids.mem!, "connector_tools", { connector: "nope" })).content).toContain("لا يوجد موصّل");
      // A blocked tool is left out of what it loads.
      must(await m("dataSources:setTools", { sourceId: big, tools: [{ name: "big_tool_3", permission: "block" }] }, "admin"));
      expect(must(await tool(f.ids.mem!, "connector_tools", { connector: big })).content).not.toContain("big_tool_3 ");
    } finally {
      must(await m("dataSources:remove", { sourceId: big }, "admin"));
    }
  }, 60_000);
});
