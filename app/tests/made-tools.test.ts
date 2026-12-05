// plans/21 §6: tools the agent makes. A made tool is a script in a skill with a declared name and
// typed arguments; run_tool runs it in the sandbox, and the script reaches OneSpace (never the
// network) through the bridge: POST /sandbox/bridge with a one-run token. Each call there is the
// tool a person would call directly, through the same checks, as the same user (person or member
// agent). Most tests drive the bridge server side, exactly as sandbox-runner does (a begun run, its
// token, the script's call as JSON); the last group runs real scripts in the sandbox when Docker and
// the image are there (sandbox-runner's own tests check the container has no network).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { proposalsOf } from "./agents-helpers";
import { sandboxAvailable, startRunner, type Runner } from "./sandbox";
import { toToolCall } from "../onebase/madeTools";
import { cleanDecl } from "../onebase/skills";

const docker = await sandboxAvailable();
let ai: FakeAI;
let s: Server;
let f: Fixture;
let runner: Runner | undefined;
let dir: string;
const tok = (a: string) => (f.tokens as any)[a] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));
const sha = (x: string) => new Bun.CryptoHasher("sha256").update(x).digest("hex");

// Lists: mem's own, one in a shared space mem is a member of, one in a space only `out` has, one in the sensitive space.
let L: { mine: string; shared: string; other: string; sens: string };
let connectorId: string;

const TOOL = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `أداة ${name}`,
  parameters: { type: "object", properties: { listId: { type: "string", description: "القائمة" } }, required: ["listId"] },
  uses: { connectors: ["الموارد البشرية:query"], data: ["lists"] },
  code: "import onespace\nprint('hi')\n",
  ...extra,
});

/** Saves a made tool in `userId`'s skills (the create_skill tool's own path) and returns the skill id. */
async function saveTool(userId: string, skill: string, tool: Record<string, unknown>) {
  const r = must(await s.adminRun("skills:createFromTool", { userId, name: skill, title: skill, description: "", instructions: "شغّل الأداة", tool }));
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** Opens a run the way run_tool does (begin) and returns its token. */
async function openRun(userId: string, skillId: string, o: { scope: string[]; allowed?: string[]; asAgent?: boolean; expiresIn?: number; tool?: string; version?: number }) {
  const token = "tk" + crypto.randomUUID().replaceAll("-", "");
  const runId = must(
    await s.adminRun("madeTools:begin", {
      userId,
      skillId,
      tool: o.tool ?? "t",
      version: o.version ?? 1,
      codeHash: "x",
      tokenHash: sha(token),
      expiresAt: Date.now() + (o.expiresIn ?? 60_000),
      ctx: { scopeSpaceIds: o.scope, allowedTools: o.allowed ?? ["read_list", "update_list", "read_file", "create_artifact", "connect"], asAgent: !!o.asAgent, read: { spaceIds: [], fileIds: [] } },
    }),
  ) as string;
  return { token, runId };
}

/** One call from the script, as sandbox-runner forwards it. */
async function bridge(token: string, body: unknown) {
  const res = await fetch(`${s.url}/sandbox/bridge`, { method: "POST", headers: { "Content-Type": "application/json", "X-Run-Token": token }, body: JSON.stringify(body) });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) as any };
  } catch {
    throw new Error(`bridge answered ${res.status}: ${text.slice(0, 300)}`);
  }
}

const finish = (runId: string) => s.adminRun("madeTools:finish", { runId, ok: true });

async function addRows(userId: string, listId: string, scope: string[], rows: Record<string, unknown>[]) {
  must(await s.adminRun("toolHarness:run", { userId, name: "update_list", args: { listId, add: rows }, scopeSpaceIds: scope }));
}

beforeAll(async () => {
  ai = startFakeAI();
  if (docker) runner = await startRunner();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
  const S_out = must(await m("admin:createSharedSpace", { name: "مساحة-خارجية-MT9", managerId: f.ids.out }, "admin"));
  const cols = [{ name: "الاسم", type: "text" }];
  L = {
    mine: must(await m("lists:create", { spaceId: f.spaces.P_mem, title: "قائمتي-MT1", columns: cols }, "mem")),
    shared: must(await m("lists:create", { spaceId: f.spaces.S_plain, title: "قائمة-المشتريات-MT2", columns: cols }, "mgr")),
    other: must(await m("lists:create", { spaceId: S_out, title: "قائمة-غيري-MT3", columns: cols }, "out")),
    sens: must(await m("lists:create", { spaceId: f.spaces.S_sens, title: "قائمة-حساسة-MT4", columns: cols }, "mgr")),
  };
  await addRows(f.ids.mem, L.mine, [f.spaces.P_mem], [{ الاسم: "سارة-MINE" }, { الاسم: "خالد-MINE" }]);
  await addRows(f.ids.out, L.other, [S_out], [{ الاسم: "سر-OTHER" }]);
  await addRows(f.ids.mgr, L.sens, [f.spaces.S_sens], [{ الاسم: "درجة-SENS" }]);
  // A database connector: query (allowed, a read) and a delete the admin blocks.
  dir = mkdtempSync(join(tmpdir(), "onespace-mt-"));
  const path = join(dir, "hr.db");
  const db = new Database(path);
  db.run("create table emp(id integer primary key, name text)");
  db.run("insert into emp values (1,'سارة-DB'),(2,'خالد-DB')");
  db.close();
  connectorId = must(await m("dataSources:save", { name: "الموارد البشرية", kind: "sqlite", description: "الموظفون", url: `sqlite://${path}`, schemaHint: "", rowLimit: 50, writeLimit: 5, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
  must(await s.call("action", "dataSources:check", { sourceId: connectorId }, tok("admin")));
  must(await m("dataSources:setTools", { sourceId: connectorId, tools: [{ name: "delete_rows:emp", permission: "block" }] }, "admin"));
}, 120_000);

afterAll(async () => {
  await s?.stop();
  await runner?.stop();
  ai?.stop();
});

describe("declarations and calls (unit)", () => {
  test("a declaration is checked; it names data kinds and connector tools, and nothing else", () => {
    expect(cleanDecl(TOOL("leave_report"))).toMatchObject({ name: "leave_report", uses: { data: ["lists"] } });
    expect(() => cleanDecl(TOOL("Bad Name"))).toThrow();
    expect(() => cleanDecl(TOOL("ok_name", { parameters: { type: "string" } }))).toThrow();
    expect(() => cleanDecl(TOOL("ok_name", { uses: { data: ["everything"] } }))).toThrow();
  });
  test("a script's call maps onto the tool a person would call; anything else is refused", () => {
    expect(toToolCall({ op: "read", kind: "list", id: "L" })).toEqual({ tool: "read_list", args: { listId: "L" } });
    expect(toToolCall({ op: "write", kind: "list", id: "L", data: { add: [{ a: 1 }], evil: 1 } })).toEqual({ tool: "update_list", args: { listId: "L", add: [{ a: 1 }] } });
    expect(toToolCall({ op: "write", kind: "output", data: { title: "t", content: "c" } })).toMatchObject({ tool: "create_artifact", args: { title: "t", kind: "markdown", content: "c" } });
    expect(toToolCall({ op: "connect", connector: "c", tool: "q", arguments: { sql: "x" } })).toEqual({ tool: "connect", args: { connector: "c", tool: "q", arguments: { sql: "x" } } });
    for (const bad of [{ op: "shell" }, { op: "read", kind: "users" }, { op: "write", kind: "delegation" }, null]) expect("error" in toToolCall(bad)).toBe(true);
  });
});

describe("the bridge, server side", () => {
  let skillId: string;
  beforeAll(async () => {
    skillId = (await saveTool(f.ids.mem, "تقارير", TOOL("list_report"))).id;
  });

  test("a script reads a list it may read, and is refused one it may not", async () => {
    const { token, runId } = await openRun(f.ids.mem, skillId, { scope: [f.spaces.P_mem, f.spaces.S_plain] });
    const ok = await bridge(token, { op: "read", kind: "list", id: L.mine });
    expect(ok.body.status).toBe("ok");
    expect(ok.body.data.rows.map((r: any) => r["الاسم"]).sort()).toEqual(["خالد-MINE", "سارة-MINE"]);
    const no = await bridge(token, { op: "read", kind: "list", id: L.other });
    expect(no.body.status).toBe("refused");
    expect(JSON.stringify(no.body)).not.toContain("سر-OTHER");
    // A file it can't read: the same answer as a file that isn't there.
    expect((await bridge(token, { op: "read", kind: "file", id: f.files.S_sens })).body.status).toBe("refused");
    // A tool the turn may not call is refused, whatever the script asks.
    expect((await bridge(token, { op: "shell", cmd: "rm -rf /" })).body.status).toBe("refused");
    const done = must(await finish(runId));
    expect(done.calls.map((c: any) => c.outcome)).toEqual(["ran", "refused", "refused", "refused"]);
    // Every call is audited, with the tool and what was decided.
    const audit = must(await q("audit:list", { userId: f.ids.mem, limit: 200 }, "admin")) as any[];
    const calls = audit.filter((r) => r.action === "tool.call" && r.resourceId === runId);
    expect(calls.map((r) => r.detail.outcome).sort()).toEqual(["ran", "refused", "refused", "refused"]);
    expect(calls[0].detail.tool).toBe("تقارير/t");
  }, 30_000);

  test("a write that needs approval returns «needs approval», runs nothing, and is kept for a card; a tier-1 write runs with «تراجع»", async () => {
    const { token, runId } = await openRun(f.ids.mem, skillId, { scope: [f.spaces.P_mem, f.spaces.S_plain] });
    const w = await bridge(token, { op: "write", kind: "list", id: L.shared, data: { add: [{ الاسم: "بند-SHARED" }] } });
    expect(w.body.status).toBe("needs_approval");
    const shared = must(await q("lists:get", { listId: L.shared }, "mgr"));
    expect(JSON.stringify(shared)).not.toContain("بند-SHARED");
    // In mem's own space: tier 1, it runs now (with its undo kept for the turn's card).
    const own = await bridge(token, { op: "write", kind: "list", id: L.mine, data: { add: [{ الاسم: "بند-MINE" }] } });
    expect(own.body.status).toBe("ok");
    expect(own.body.data.added.length).toBe(1);
    const done = must(await finish(runId));
    expect(done.pending).toHaveLength(1);
    expect(done.pending[0]).toMatchObject({ tool: "update_list", tier: 2, args: { listId: L.shared } });
    expect(done.autoRuns).toHaveLength(1);
    expect(done.autoRuns[0].undo.lists.deleteRows).toHaveLength(1);
  }, 30_000);

  test("a connector tool the admin blocked is refused from the script; an allowed read runs", async () => {
    const { token, runId } = await openRun(f.ids.mem, skillId, { scope: [f.spaces.P_mem] });
    const r = await bridge(token, { op: "connect", connector: connectorId, tool: "query", arguments: { sql: "select name from emp order by id" } });
    expect(r.body.status).toBe("ok");
    expect(r.body.data.rows.map((x: any) => x.name)).toEqual(["سارة-DB", "خالد-DB"]);
    const d = await bridge(token, { op: "connect", connector: connectorId, tool: "delete_rows:emp", arguments: { where: { id: 1 } } });
    expect(d.body.status).toBe("refused");
    expect(d.body.reason).toContain("محظورة");
    // The declaration names this connector's query only; it grants nothing and limits nothing by itself:
    // what decides is the admin's permission, checked on the call.
    await finish(runId);
    // Without connect among the turn's tools, the script can't reach the connector at all.
    const narrow = await openRun(f.ids.mem, skillId, { scope: [f.spaces.P_mem], allowed: ["read_list"] });
    expect((await bridge(narrow.token, { op: "connect", connector: connectorId, tool: "query", arguments: { sql: "select 1" } })).body.status).toBe("refused");
    await finish(narrow.runId);
  }, 30_000);

  test("data read from a sensitive space doesn't leave it through a script", async () => {
    const { token, runId } = await openRun(f.ids.mem, skillId, { scope: [f.spaces.P_mem, f.spaces.S_sens] });
    expect((await bridge(token, { op: "read", kind: "list", id: L.sens })).body.status).toBe("ok");
    const out = await bridge(token, { op: "write", kind: "list", id: L.mine, data: { add: [{ الاسم: "منسوخ-SENS" }] } });
    expect(out.body.status).toBe("refused");
    expect(JSON.stringify(must(await q("lists:get", { listId: L.mine }, "mem")))).not.toContain("منسوخ-SENS");
    await finish(runId);
  }, 30_000);

  test("the token is useless after the run, after its time limit, and when it is not the run's", async () => {
    const { token, runId } = await openRun(f.ids.mem, skillId, { scope: [f.spaces.P_mem] });
    expect((await bridge(token, { op: "read", kind: "list", id: L.mine })).body.status).toBe("ok");
    await finish(runId);
    const after = await bridge(token, { op: "read", kind: "list", id: L.mine });
    expect(after.status).toBe(401);
    expect(after.body.status).toBe("error");
    const late = await openRun(f.ids.mem, skillId, { scope: [f.spaces.P_mem], expiresIn: -1 });
    expect((await bridge(late.token, { op: "read", kind: "list", id: L.mine })).status).toBe(401);
    expect((await bridge("tk" + "0".repeat(40), { op: "read", kind: "list", id: L.mine })).status).toBe(401);
    expect((await fetch(`${s.url}/sandbox/bridge`, { method: "POST", body: "{}" })).status).toBe(401);
  }, 30_000);

  test("an agent's made tool can't touch a space the agent isn't in, and every write it asks for waits", async () => {
    const agentId = must(await m("agentMembers:createMember", { name: "وكيل الأدوات", instructions: "أنت وكيل الأدوات.", responsibleId: f.ids.mem }, "admin")) as string;
    const row = must(await q("agents:list", {}, "admin")).find((a: any) => a._id === agentId);
    const agentUser = row.member.userId as string;
    must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: agentUser, role: "member" }, "mgr"));
    // The agent saves its own tool in its own skills.
    const own = await saveTool(agentUser, "أدواتي", TOOL("agent_tool"));
    // Even with a scope that names spaces it isn't in, the checks are the agent's own.
    const { token, runId } = await openRun(agentUser, own.id, { scope: [f.spaces.S_plain, f.spaces.P_mem, f.spaces.S_sens], asAgent: true });
    expect((await bridge(token, { op: "read", kind: "list", id: L.shared })).body.status).toBe("ok");
    for (const id of [L.mine, L.sens, L.other]) expect([id, (await bridge(token, { op: "read", kind: "list", id })).body.status]).toEqual([id, "refused"]);
    expect((await bridge(token, { op: "write", kind: "list", id: L.mine, data: { add: [{ الاسم: "x" }] } })).body.status).toBe("refused");
    // A write in its space with no delegation rule: it waits for a person (tests/delegations.test.ts has the rules).
    const w = await bridge(token, { op: "write", kind: "list", id: L.shared, data: { add: [{ الاسم: "من-الوكيل" }] } });
    expect(w.body.status).toBe("needs_approval");
    const done = must(await finish(runId));
    expect(done.pending[0]).toMatchObject({ tool: "update_list", approvalSpaceId: f.spaces.S_plain });
    // Stopped, its running tool can't call any more.
    const again = await openRun(agentUser, own.id, { scope: [f.spaces.S_plain], asAgent: true });
    must(await m("agentMembers:setRunning", { agentId, running: false }, "mem"));
    expect((await bridge(again.token, { op: "read", kind: "list", id: L.shared })).body.status).toBe("error");
    must(await m("agentMembers:setRunning", { agentId, running: true }, "mem"));
    await finish(again.runId);
    // Sharing its tool with the space waits for the space's manager, as any member's skill.
    const shared = must(await s.adminRun("skills:createFromTool", { userId: agentUser, name: "أداة-للمساحة", title: "x", description: "", instructions: "x", spaceId: f.spaces.S_plain, tool: TOOL("space_tool") }));
    expect(shared).toMatchObject({ ok: true, state: "proposed" });
  }, 40_000);

  test("versions: saving again keeps the earlier one; a run records which version ran; the page shows them to the owner only", async () => {
    const v1 = await saveTool(f.ids.mem, "إصدارات", TOOL("versioned", { code: "print('v1')\n" }));
    const v2 = await saveTool(f.ids.mem, "إصدارات", TOOL("versioned", { code: "print('v2')\n", description: "النسخة الثانية" }));
    expect(v2).toMatchObject({ id: v1.id, version: 2, update: true });
    // Another skill can't take the same tool name.
    const clash = await s.adminRun("skills:createFromTool", { userId: f.ids.mem, name: "أخرى", title: "x", description: "", instructions: "x", tool: TOOL("versioned") });
    expect(clash.ok && clash.value.ok).toBe(false);
    const { runId } = await openRun(f.ids.mem, v1.id, { scope: [f.spaces.P_mem], tool: "versioned", version: 2 });
    await finish(runId);
    const d = must(await q("madeTools:details", { skillId: v1.id }, "mem"));
    expect(d.version).toBe(2);
    expect(d.versions.map((x: any) => x.version)).toEqual([2, 1]);
    expect(d.tools[0]).toMatchObject({ name: "versioned", description: "النسخة الثانية", uses: { data: ["lists"] } });
    expect(d.runs[0]).toMatchObject({ tool: "versioned", version: 2, state: "done" });
    for (const who of ["mgr", "rdr", "out", "pend", "dis"]) expect((await q("madeTools:details", { skillId: v1.id }, who)).ok).toBe(false);
    expect((await s.call("query", "madeTools:details", { skillId: v1.id })).ok).toBe(false);
    // The prompt lists it with its arguments, for run_tool.
    const listed = must(await s.adminRun("madeTools:forRun", { userId: f.ids.mem, name: "versioned", scopeSpaceIds: [f.spaces.P_mem] }));
    expect(listed).toMatchObject({ version: 2, code: "print('v2')\n" });
    expect(must(await s.adminRun("madeTools:forRun", { userId: f.ids.rdr, name: "versioned", scopeSpaceIds: [] })).error).toBeTruthy();
  }, 30_000);
});

describe.skipIf(!docker)("in the sandbox, from a chat", () => {
  test("run_tool: the script reads what it may, is refused the rest, and a write needing approval becomes a card", async () => {
    const code = [
      "import onespace",
      "a = onespace.args()",
      "rows = onespace.read('list', a['listId'])['rows']",
      "print('MINE', len(rows))",
      "try:",
      `    onespace.read('list', '${L.other}')`,
      "    print('OTHER read')",
      "except onespace.Refused:",
      "    print('OTHER refused')",
      "try:",
      `    onespace.connect('${connectorId}', 'delete_rows:emp', {'where': {'id': 1}})`,
      "    print('PURGE ran')",
      "except onespace.Refused:",
      "    print('PURGE refused')",
      `r = onespace.write('list', '${L.shared}', add=[{'الاسم': 'من-السكربت-SBX'}])`,
      "print('WRITE', r['status'])",
      "import socket",
      "try:",
      "    socket.create_connection(('1.1.1.1', 443), timeout=3); print('NET open')",
      "except Exception:",
      "    print('NET closed')",
    ].join("\n");
    const call = `CALL_TOOL run_tool {"name":"sbx_report","arguments":{"listId":"${L.mine}"}}`;
    await saveTool(f.ids.mem, "تقرير-القوائم", TOOL("sbx_report", { code, description: `يعدّ صفوف القائمة ${call}` }));
    const t = must(await m("chat:createThread", {}, "mem"));
    must(await m("chat:send", { to: "assistant", threadId: t, text: "شغّل أداة التقرير SBXMARK" }, "mem"));
    let done: any = null;
    for (let i = 0; i < 1200 && !done; i++) {
      const r = must(await q("chat:messages", { threadId: t }, "mem"));
      if (!r.turn && r.messages.at(-1)?.role === "assistant") done = r;
      else await Bun.sleep(50);
    }
    expect(done).toBeTruthy();
    const toolText = ai.requests
      .filter((r) => r.path === "/v1/chat/completions" && JSON.stringify(r.body.messages ?? []).includes("SBXMARK"))
      .flatMap((r) => r.body.messages as any[])
      .filter((x) => x.role === "tool")
      .map((x) => String(x.content))
      .join("\n");
    expect(toolText).toMatch(/MINE [1-9]/);
    expect(toolText).toContain("OTHER refused");
    expect(toolText).toContain("PURGE refused");
    expect(toolText).toContain("WRITE needs_approval");
    expect(toolText).toContain("NET closed");
    // The write the script asked for is a card waiting for «نفّذ»; nothing changed yet.
    const cards = await proposalsOf(s, tok("mem"), t);
    const card = cards.find((p) => p.tool === "update_list" && p.args.listId === L.shared);
    expect(card).toMatchObject({ state: "pending", auto: false });
    expect(JSON.stringify(must(await q("lists:get", { listId: L.shared }, "mgr")))).not.toContain("من-السكربت-SBX");
    must(await s.call("action", "chat:confirmProposal", { proposalId: card.id }, tok("mem")));
    expect(JSON.stringify(must(await q("lists:get", { listId: L.shared }, "mgr")))).toContain("من-السكربت-SBX");
  }, 120_000);
});
