// Live pages (plans/21 §7): a published app's page asks the model, uses connectors, keeps a small
// private store and takes files, always as whoever is viewing it. The page runs in a sandboxed frame
// without the token; the host frame around it holds the token and asks the viewer where a call needs
// their yes. These tests talk to the data API the way the host frame does.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, must } from "./harness";
import { buildFixture, type ActorKey, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { replaceOnce } from "../onebase/lib/replaceOnce";

let ai: FakeAI;
let s: Server;
let f: Fixture;
const PORT = 20000 + Math.floor(Math.random() * 20000);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const APPHOST = `http://localhost:${PORT}`;
const tok = (a: string) => (f.tokens as any)[a] as string;
const tool = (userId: string, name: string, args: any) => s.adminRun("toolHarness:run", { userId, name, args });

let connector = "";
let appId = "";
let pubId = "";
let slug = "";
let list = "";

const PAGE = { "index.html": '<!doctype html><html><body><h1>LIVEPAGE-7</h1><script src="app.js"></script></body></html>', "app.js": "onespace.rows;" };

beforeAll(async () => {
  ai = startFakeAI();
  const dir = mkdtempSync(join(tmpdir(), "onespace-live-"));
  const db = new Database(join(dir, "hr.db"));
  db.run("create table emp(id integer primary key, name text, leave int)");
  db.run("insert into emp values (1,'سارة',12),(2,'خالد',5)");
  db.close();
  s = await new Server(undefined, { ...aiEnv(ai), PUBLISH_ORIGIN: ORIGIN, APP_ORIGIN: APPHOST }).start(PORT);
  f = await buildFixture(s);
  // A connector for members of S_plain only: the page's author (mgr) has it, «out» doesn't.
  connector = must(await s.call("mutation", "dataSources:save", { name: "الموارد", kind: "sqlite", description: "الموظفون", url: `sqlite://${join(dir, "hr.db")}`, schemaHint: "", rowLimit: 50, writeLimit: 5, visibility: { kind: "spaces", spaceIds: [f.spaces.S_plain] }, enabled: true }, tok("admin")));
  must(await s.call("action", "dataSources:check", { sourceId: connector }, tok("admin")));
  must(await s.call("mutation", "dataSources:setTools", { sourceId: connector, tools: [{ name: "delete_rows:emp", permission: "block" }] }, tok("admin")));
  // The page's space is its list's: S_plain. Its rows are read live, as each viewer.
  list = must(await s.call("mutation", "lists:create", { spaceId: f.spaces.S_plain, title: "طلبات", columns: [{ name: "الطلب", type: "text" }] }, tok("mgr")));
  must(await s.call("mutation", "lists:addRow", { listId: list, cells: { الطلب: "ROW-LIVE-1" } }, tok("mgr")));
  const r = must(await tool(f.ids.mgr!, "write_app", { title: "صفحة حيّة", files: PAGE, data: { orders: { listId: list, write: "none", read: "viewer" } }, uses: { ask: "signedIn", connect: ["الموارد"], store: true, upload: true } }));
  appId = /appId=([A-Za-z0-9_-]+)/.exec(r.content)![1]!;
  const p = must(await s.call("mutation", "publications:publish", { artifactId: appId, audience: "workspace" }, tok("mgr")));
  pubId = p.id;
  slug = p.url.split("/p/")[1];
}, 120_000);

afterAll(async () => {
  await s?.stop();
  ai?.stop();
});

const page = (path: string, cookie?: string, ip = "127.0.0.1") => fetch(`${ORIGIN}${path}`, { redirect: "manual", headers: { "X-Forwarded-For": ip, ...(cookie ? { Cookie: cookie } : {}) } });
const tokenOf = (html: string) => /"t":"([^"]+)"/.exec(html)![1]!;
async function viewer(a: ActorKey, sl = slug): Promise<string> {
  const r = must(await s.call("mutation", "publications:openTicket", { slug: sl }, tok(a)));
  const u = new URL(r);
  const res = await page(`${u.pathname}${u.search}`);
  expect(res.status).toBe(303);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  return tokenOf(await (await page(`/p/${sl}`, cookie)).text());
}
const api = (t: string, op: string, body: Record<string, unknown> = {}, sl = slug, ip = "127.0.0.1") =>
  fetch(`${ORIGIN}/a/${sl}`, { method: "POST", headers: { "Content-Type": "text/plain", "X-Forwarded-For": ip }, body: JSON.stringify({ ...body, t, op }) }).then(async (r) => ({ status: r.status, ...((await r.json().catch(() => ({}))) as any) }));
const auditOf = async (action: string) => (must(await s.call("query", "audit:list", { limit: 500 }, tok("admin"))) as any[]).filter((e) => e.action === action);

describe("the host frame", () => {
  test("the page runs in a sandboxed frame without the token; the host holds it under a strict policy", async () => {
    const r = must(await s.call("mutation", "publications:openTicket", { slug }, tok("mem")));
    const u = new URL(r);
    const cookie = (await page(`${u.pathname}${u.search}`)).headers.get("set-cookie")!.split(";")[0]!;
    const res = await page(`/p/${slug}`, cookie);
    const html = await res.text();
    const csp = res.headers.get("content-security-policy")!;
    const t = tokenOf(html);
    const srcdoc = /srcdoc="([^"]*)"/.exec(html)![1]!;
    expect(srcdoc).toContain("LIVEPAGE-7");
    expect(srcdoc).not.toContain(t);
    expect(srcdoc).toContain("connect-src &amp;#39;none&amp;#39;");
    expect(html).toContain('sandbox="allow-scripts allow-forms"');
    expect(html).toContain('id="os-fresh"');
    expect(csp).toContain(`connect-src ${ORIGIN}/a/${slug}`);
    expect(csp).toContain("sandbox allow-scripts allow-forms");
    expect(csp).toContain("frame-ancestors 'none'");
  });
});

describe("the declaration", () => {
  test("the publish card lists what the page uses, and it is the pinned version's", async () => {
    const mine = must(await s.call("query", "publications:mine", {}, tok("mgr"))).mine.find((p: any) => p._id === pubId);
    const card = mine.appGrants.join("\n");
    expect(card).toContain("يسأل النموذج باسم من يفتح الصفحة");
    expect(card).toContain("«الموارد»");
    expect(card).toContain("خاصة بكل من يفتح الصفحة");
    expect(card).toContain("يرفع ملفات إلى");
    // A member's publication waits for the manager: the approval card shows the same declaration.
    const pend = must(await s.call("mutation", "publications:publish", { artifactId: appId, audience: "workspace" }, tok("mem")));
    expect(pend.state).toBe("pending");
    const box = must(await s.call("query", "publications:mine", {}, tok("mgr")));
    const waiting = (box.pending ?? []).find((p: any) => p._id === pend.id);
    expect(waiting.appGrants).toEqual(mine.appGrants);
    must(await s.call("mutation", "publications:review", { publicationId: pend.id, approve: false }, tok("mgr")));
  });

  test("connectors a page may declare are its writer's; an unknown one is refused", async () => {
    const bad = await tool(f.ids.mem!, "write_app", { title: "x", files: PAGE, uses: { connect: ["غير-موجود"] } });
    expect(bad.ok).toBe(false);
    // «out» isn't in S_plain, so the connector isn't theirs to declare.
    const theirs = await tool(f.ids.out!, "write_app", { title: "y", files: PAGE, uses: { connect: [connector] } });
    expect(theirs.ok).toBe(false);
  });
});

describe("ask", () => {
  test("runs as the viewer, counts against their level, refused at the limit", async () => {
    const lvl = must(await s.call("mutation", "levels:save", { name: "محدود", description: "", model: "main", deep: false, tools: null, subagents: 0, dailyQuestions: 2 }, tok("admin")));
    must(await s.call("mutation", "levels:assign", { userId: f.ids.mem, levelId: lvl }, tok("admin")));
    const t = await viewer("mem");
    const before = must(await s.call("query", "levels:mine", {}, tok("mem"))).usedToday;
    expect(before).toBe(0);
    for (let i = 0; i < 2; i++) {
      const r = await api(t, "ask", { prompt: `سؤال الصفحة ASKQ-${i}` });
      expect(r.ok).toBe(true);
      expect(typeof r.value.text).toBe("string");
    }
    expect(must(await s.call("query", "levels:mine", {}, tok("mem"))).usedToday).toBe(2);
    // The author's level is untouched: the viewer pays.
    expect(must(await s.call("query", "levels:mine", {}, tok("mgr"))).usedToday).toBe(0);
    const third = await api(t, "ask", { prompt: "ثالث" });
    expect(third.status).toBe(429);
    expect(third.error).toContain("حدّ اليوم");
    // No tools offered to the model for a page's question.
    const req = ai.requests.filter((r) => r.path === "/v1/chat/completions" && JSON.stringify(r.body.messages ?? []).includes("ASKQ-0")).at(-1)!;
    expect(req.body.tools ?? []).toEqual([]);
    const log = await auditOf("page.ask");
    expect(log.some((e) => e.userId === f.ids.mem && e.resourceId === pubId && e.detail?.ok === true)).toBe(true);
    must(await s.call("mutation", "levels:assign", { userId: f.ids.mem, levelId: null }, tok("admin")));
  });
});

describe("connect", () => {
  test("a viewer without access is refused even though the page's author has it", async () => {
    const t = await viewer("out");
    const r = await api(t, "connect", { connector, tool: "query", args: { sql: "select name from emp" } });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r)).not.toContain("سارة");
    expect((await auditOf("page.connect")).some((e) => e.userId === f.ids.out && e.detail?.ok === false)).toBe(true);
  });

  test("first use asks the viewer once per version; a declined call runs nothing; then an allowed read runs", async () => {
    const t = await viewer("mem");
    const q = { connector, tool: "query", args: { sql: "select name from emp order by id" } };
    const first = await api(t, "connect", q);
    expect(first.status).toBe(409);
    expect(first.approval.firstUse).toBe(true);
    expect(first.approval.connector).toBe("الموارد");
    expect(first.approval.args).toContain("select name from emp");
    expect((await api(t, "decline", { id: first.approval.id })).ok).toBe(true);
    // A declined (used) approval can't be approved afterwards.
    expect((await api(t, "approve", { id: first.approval.id })).ok).toBe(false);
    const again = await api(t, "connect", q);
    expect(again.status).toBe(409);
    // Someone else can't approve the viewer's call.
    const other = await viewer("rdr");
    expect((await api(other, "approve", { id: again.approval.id })).ok).toBe(false);
    const ran = await api(t, "approve", { id: again.approval.id });
    expect(ran.ok).toBe(true);
    expect(JSON.stringify(ran.value)).toContain("سارة");
    expect(ran.live).toBe(true);
    // Consent holds for this version: the next allowed read runs at once.
    const direct = await api(t, "connect", q);
    expect(direct.ok).toBe(true);
    expect(direct.live).toBe(true);
    // rdr hasn't agreed yet: their first use still asks.
    expect((await api(other, "connect", q)).status).toBe(409);
    const log = await auditOf("page.connect");
    expect(log.some((e) => e.userId === f.ids.mem && e.resourceId === pubId && e.detail?.ok === true)).toBe(true);
  });

  test("a tool that asks waits for the viewer's yes every time; a blocked tool is refused", async () => {
    const t = await viewer("mem");
    const edit = await api(t, "connect", { connector, tool: "edit_rows:emp", args: { rows: [{ id: 2, leave: 6 }] } });
    expect(edit.status).toBe(409);
    expect(edit.approval.firstUse).toBe(false);
    must(await api(t, "decline", { id: edit.approval.id }));
    const blocked = await api(t, "connect", { connector, tool: "delete_rows:emp", args: { ids: [1] } });
    expect(blocked.status).toBe(403);
    expect(blocked.approval).toBeUndefined();
  });
});

describe("store", () => {
  test("private per viewer; keys and sizes are checked", async () => {
    const m = await viewer("mem");
    const r = await viewer("rdr");
    expect((await api(m, "store_set", { key: "draft", value: { n: 1, text: "STORE-MEM" } })).ok).toBe(true);
    expect((await api(m, "store_get", { key: "draft" })).value).toEqual({ n: 1, text: "STORE-MEM" });
    expect((await api(r, "store_get", { key: "draft" })).value).toBeNull();
    expect((await api(r, "store_set", { key: "draft", value: "RDR" })).ok).toBe(true);
    expect((await api(m, "store_get", { key: "draft" })).value).toEqual({ n: 1, text: "STORE-MEM" });
    expect((await api(m, "store_set", { key: "bad key!", value: 1 })).status).toBe(400);
    expect((await api(m, "store_set", { key: "big", value: "x".repeat(9000) })).status).toBe(413);
  });
});

describe("live rows", () => {
  test("a «viewer» grant reads the list's rows as each viewer; someone who can't read the space gets nothing", async () => {
    const m = await api(await viewer("mem"), "rows", { list: "orders" });
    expect(m.ok).toBe(true);
    expect(m.live).toBe(true);
    expect(JSON.stringify(m.value)).toContain("ROW-LIVE-1");
    const o = await api(await viewer("out"), "rows", { list: "orders" });
    expect(o.ok).toBe(false);
    expect(JSON.stringify(o)).not.toContain("ROW-LIVE-1");
  });
});

describe("upload", () => {
  test("refused for a viewer who can't write the page's space; a member's file lands there", async () => {
    const b64 = Buffer.from("ملف من الصفحة UPLOAD-9").toString("base64");
    const r = await api(await viewer("rdr"), "upload", { name: "r.txt", mime: "text/plain", b64 });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
    const m = await api(await viewer("mem"), "upload", { name: "m.txt", mime: "text/plain", b64 });
    expect(m.error).toBeUndefined();
    expect(m.ok).toBe(true);
    const files = must(await s.call("query", "files:list", { spaceId: f.spaces.S_plain }, tok("mgr")));
    expect(JSON.stringify(files)).toContain("m.txt");
    expect(JSON.stringify(files)).not.toContain("r.txt");
    const log = await auditOf("page.upload");
    expect(log.some((e) => e.userId === f.ids.mem && e.detail?.ok === true)).toBe(true);
    expect(log.some((e) => e.userId === f.ids.rdr && e.detail?.ok === false)).toBe(true);
  });
});

describe("a public page, not signed in", () => {
  let pub = "";
  let t = "";
  test("gets none of ask, connect, store or upload by default", async () => {
    must(await s.call("mutation", "publications:setPublicPolicy", { allowed: true }, tok("admin")));
    pub = must(await s.call("mutation", "publications:publish", { artifactId: appId, audience: "public" }, tok("mgr"))).url.split("/p/")[1];
    t = tokenOf(await (await page(`/p/${pub}`, undefined, "10.7.0.1")).text());
    const ip = "10.7.0.1";
    expect((await api(t, "ask", { prompt: "مرحبا" }, pub, ip)).ok).toBe(false);
    expect((await api(t, "connect", { connector, tool: "query", args: { sql: "select 1" } }, pub, ip)).ok).toBe(false);
    expect((await api(t, "store_set", { key: "k", value: 1 }, pub, ip)).ok).toBe(false);
    expect((await api(t, "upload", { name: "a.txt", mime: "text/plain", b64: "eA==" }, pub, ip)).ok).toBe(false);
  });

  test("ask for anyone needs both the page's declaration and the admin's yes; it counts against the publisher", async () => {
    const ip = "10.7.0.2";
    must(await tool(f.ids.mgr!, "write_app", { appId, files: {}, uses: { ask: "anyone", connect: [connector], store: true, upload: true } }));
    const pubRow = must(await s.call("query", "publications:mine", {}, tok("mgr"))).mine.find((p: any) => p.url?.endsWith(pub) || p.slug === pub);
    must(await s.call("mutation", "publications:update", { publicationId: pubRow._id }, tok("mgr")));
    const t2 = tokenOf(await (await page(`/p/${pub}`, undefined, ip)).text());
    expect((await api(t2, "ask", { prompt: "مرحبا" }, pub, ip)).ok).toBe(false); // the admin hasn't allowed it
    must(await s.call("mutation", "publications:setPublicPolicy", { allowed: true, pageAsk: true }, tok("admin")));
    const before = must(await s.call("query", "levels:mine", {}, tok("mgr"))).usedToday;
    const ok = await api(t2, "ask", { prompt: "مرحبا ANON-ASK" }, pub, ip);
    expect(ok.ok).toBe(true);
    expect(must(await s.call("query", "levels:mine", {}, tok("mgr"))).usedToday).toBe(before + 1);
    // Still nothing else for a visitor who isn't signed in.
    expect((await api(t2, "store_get", { key: "k" }, pub, ip)).ok).toBe(false);
    expect((await api(t2, "connect", { connector, tool: "query", args: { sql: "select 1" } }, pub, ip)).ok).toBe(false);
    must(await s.call("mutation", "publications:setPublicPolicy", { allowed: true, pageAsk: false }, tok("admin")));
  });

  test("a publication keeps its version's declaration until it is updated", async () => {
    // The workspace publication is still on version 1 (ask: signed in); the app's version 2 says anyone.
    const mine = must(await s.call("query", "publications:mine", {}, tok("mgr"))).mine.find((p: any) => p._id === pubId);
    expect(mine.appGrants.join("\n")).not.toContain("دون تسجيل دخول");
    const box = must(await s.call("query", "publications:forArtifact", { artifactId: appId }, tok("mgr")));
    expect(box.appGrants.join("\n")).toContain("دون تسجيل دخول");
    // A version that drops the store: the pinned publication keeps it until updated, then refuses it.
    must(await tool(f.ids.mgr!, "write_app", { appId, files: {}, uses: { ask: "signedIn" } }));
    const m = await viewer("mem");
    expect((await api(m, "store_get", { key: "draft" })).ok).toBe(true);
    must(await s.call("mutation", "publications:update", { publicationId: pubId }, tok("mgr")));
    const m2 = await viewer("mem");
    expect((await api(m2, "store_get", { key: "draft" })).ok).toBe(false);
    const after = must(await s.call("query", "publications:mine", {}, tok("mgr"))).mine.find((p: any) => p._id === pubId);
    expect(after.appGrants.join("\n")).not.toContain("«الموارد»");
  });
});

describe("editing a part with the assistant", () => {
  test("replace changes exactly one occurrence, and refuses a missing or repeated one", async () => {
    expect(replaceOnce("أ ب ج", "ب", "د", "x")).toBe("أ د ج");
    expect(() => replaceOnce("أ ب ب", "ب", "د", "x")).toThrow();
    expect(() => replaceOnce("أ ب", "ز", "د", "x")).toThrow();
    const r = must(await tool(f.ids.out!, "create_artifact", { title: "مسودة", kind: "markdown", content: "# عنوان\n\nالفقرة الأولى PART-A.\n\nالفقرة الثانية PART-B." }));
    const id = r.artifactIds[0];
    must(await tool(f.ids.out!, "update_artifact", { artifactId: id, replace: { find: "الفقرة الثانية PART-B.", with: "فقرة جديدة PART-C." } }));
    const now = must(await s.call("mutation", "artifacts:open", { artifactId: id }, tok("out"))).content;
    expect(now).toBe("# عنوان\n\nالفقرة الأولى PART-A.\n\nفقرة جديدة PART-C.");
    expect((await tool(f.ids.out!, "update_artifact", { artifactId: id, replace: { find: "غير موجود", with: "x" } })).ok).toBe(false);
    // An app's file, by part.
    must(await tool(f.ids.mgr!, "write_app", { appId, replace: { path: "index.html", find: "LIVEPAGE-7", with: "LIVEPAGE-8" } }));
    expect(must(await tool(f.ids.mgr!, "read_app", { appId, path: "index.html" })).content).toContain("LIVEPAGE-8");
  });
});
