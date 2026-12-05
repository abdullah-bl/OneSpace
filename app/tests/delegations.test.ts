// plans/21 §2 (delegation, «التفويض»): an admin's rules decide what a member agent does without
// asking. allow runs at once (with «تراجع» where the tool gives one), ask is a card for the
// responsible person or the target space's manager, block is refused; no rule asks. A rule never
// passes the agent's space role, a connector tool's own permission or the sensitive-space rule; tier 3
// and anything without undo need a rule that names them; ceilings hold under two runs at once; a turn
// from outside content asks for anything without undo. The model is the deterministic fake
// (CALL_TOOL lines in an agent's instructions make it call that tool).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { chatRequestsWith, proposalsOf } from "./agents-helpers";
import { addBytes, waitIngest } from "./rag-helpers";
import { decide, normalizeRule, overLimit, stepsOf, type Call, type Rule } from "../onebase/lib/delegationRules";

let ai: FakeAI;
let s: Server;
let f: Fixture;
let S2: string; // managed by `out`
let dir: string;
const tok = (a: string) => (f.tokens as any)[a] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));

async function until<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(60);
  }
  throw new Error("timeout: " + what);
}

async function memberAgent(name: string, lines: string[], spaces: [string, string, "member" | "reader"][] = []) {
  const agentId = must(await m("agentMembers:createMember", { name, instructions: [`أنت ${name}.`, ...lines].join("\n"), responsibleId: f.ids.mem }, "admin")) as string;
  const row = must(await q("agents:list", {}, "admin")).find((a: any) => a._id === agentId);
  const userId = row.member.userId as string;
  for (const [spaceId, who, role] of spaces) must(await m("spaces:addMember", { spaceId, userId, role }, who));
  return { agentId, userId };
}

const rule = (agentId: string, r: Record<string, unknown>) => m("delegations:save", { agentId, ...r }, "admin");

/** Assigns a task to the agent (as mgr, in S_plain) and waits until its turn is done; returns the task and thread. */
async function work(agent: { agentId: string; userId: string }, title: string, space = () => f.spaces.S_plain, by = "mgr") {
  const taskId = must(await m("tasks:create", { spaceId: space(), title, assigneeIds: [agent.userId] }, by)) as string;
  const threadId = await until(async () => {
    const page = must(await q("agentMembers:page", { agentId: agent.agentId }, "mem"));
    const row = [...page.tasks.open, ...page.tasks.waiting, ...page.tasks.done].find((t: any) => t._id === taskId);
    return row?.threadId ?? null;
  }, "the task's thread");
  await finished(threadId);
  return { taskId, threadId: threadId as string };
}

async function finished(threadId: string) {
  await until(async () => {
    const r = must(await q("chat:messages", { threadId }, "mem"));
    return !r.turn && r.messages.at(-1)?.role === "assistant" ? r : null;
  }, "the agent's answer");
}

const toolResults = (marker: string) =>
  chatRequestsWith(ai, marker)
    .flatMap((r) => r.body.messages as any[])
    .filter((x) => x.role === "tool")
    .map((x) => (typeof x.content === "string" ? x.content : JSON.stringify(x.content)))
    .join("\n");

const artifactsIn = async (spaceId: string, who: string) => JSON.stringify(must(await q("artifacts:list", { spaceId }, who)));
const audit = async () => must(await q("audit:list", { limit: 500 }, "admin")) as any[];
const waitingFor = async (who: string, agentId: string) => (must(await q("agentMembers:waiting", {}, who)) as any[]).filter((p) => p.agentId === agentId);

beforeAll(async () => {
  ai = startFakeAI();
  dir = mkdtempSync(join(tmpdir(), "onespace-deleg-"));
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
  S2 = must(await m("admin:createSharedSpace", { name: "مساحة-التفويض-DG2", managerId: f.ids.out }, "admin"));
  const sensFile = await addBytes(s, tok("mgr"), f.spaces.S_sens, "سري-DG.txt", "SENSDATA-DG رواتب سرية", "text/plain");
  expect((await waitIngest(s, tok("mgr"), f.spaces.S_sens, sensFile)).state).toBe("ready");
}, 120_000);

afterAll(async () => {
  await s?.stop();
  ai?.stop();
});

// ---------------------------------------------------------------- pure rules

describe("the decision (unit)", () => {
  const r = (x: Partial<Rule> & Pick<Rule, "action" | "mode">, id = "r" + Math.random()): Rule => ({ _id: id, where: { kind: "spaces" }, at: 0, ...x });
  const out = (target = "S", o: Partial<Extract<Call, { kind: "space" }>> = {}): Call => ({ kind: "space", steps: stepsOf("create_artifact", {})!, target, sensitive: false, tier: 2, ...o });
  const plain = { fromOutside: false, outsideAsks: true };

  test("no rule asks; the most restrictive covering rule wins", () => {
    expect(decide([], out(), plain)).toMatchObject({ mode: "ask", why: "none" });
    expect(decide([r({ action: "create", mode: "allow" })], out(), plain).mode).toBe("allow");
    expect(decide([r({ action: "*", mode: "allow" }), r({ action: "create", mode: "block" })], out(), plain).mode).toBe("block");
    expect(decide([r({ action: "*", mode: "allow" }), r({ action: "create", mode: "ask" })], out(), plain)).toMatchObject({ mode: "ask", why: "rule" });
    // A rule for other spaces doesn't reach this one.
    expect(decide([r({ action: "create", mode: "allow", where: { kind: "spaces", spaceIds: ["X"] } })], out(), plain).mode).toBe("ask");
    // A tool outside the vocabulary asks.
    expect(stepsOf("some_new_tool", {})).toBe(null);
    expect(decide([r({ action: "*", mode: "allow" })], null, plain).mode).toBe("ask");
  });

  test("tier 3, sensitive spaces, official, public and no-undo need a rule that names them; a broad block still blocks", () => {
    const broad = r({ action: "*", mode: "allow" });
    expect(decide([broad], out("S", { tier: 3 }), plain)).toMatchObject({ mode: "ask", why: "broad" });
    expect(decide([broad], out("SENS", { sensitive: true, tier: 3 }), plain).mode).toBe("ask");
    // Named: the action, the kind of thing, and the sensitive space by name.
    expect(decide([r({ action: "create", mode: "allow", where: { kind: "spaces", things: ["output"] } })], out("SENS", { sensitive: true, tier: 3 }), plain).mode).toBe("ask");
    expect(decide([r({ action: "create", mode: "allow", where: { kind: "spaces", things: ["output"], spaceIds: ["SENS"] } })], out("SENS", { sensitive: true, tier: 3 }), plain).mode).toBe("allow");
    const official: Call = { kind: "space", steps: stepsOf("fill_template", {})!, target: null, sensitive: false, tier: 3 };
    expect(decide([broad], official, plain).mode).toBe("ask");
    expect(decide([r({ action: "create", mode: "allow", where: { kind: "spaces", things: ["official"] } })], official, plain).mode).toBe("allow");
    const pub: Call = { kind: "space", steps: stepsOf("publish_output", { audience: "public" })!, target: null, sensitive: false, tier: 3 };
    expect(decide([r({ action: "share", mode: "allow" })], pub, plain).mode).toBe("ask");
    expect(decide([r({ action: "*", mode: "block" })], out("SENS", { sensitive: true, tier: 3 }), plain).mode).toBe("block");
    // A connector tool without undo: only a rule naming the tool.
    const mcp: Call = { kind: "connector", connectorId: "C", tool: "send", group: "change", undo: false, permission: "allow" };
    const all = r({ action: "tool:*", mode: "allow", where: { kind: "connector", connectorId: "C" } });
    expect(decide([all], mcp, plain).mode).toBe("ask");
    expect(decide([all, r({ action: "tool:send", mode: "allow", where: { kind: "connector", connectorId: "C" } })], mcp, plain).mode).toBe("allow");
    // The connector's own «يحتاج موافقة» still asks under any rule.
    expect(decide([all], { ...mcp, undo: true, permission: "ask" }, plain)).toMatchObject({ mode: "ask", why: "connector" });
  });

  test("outside content: allow becomes ask for anything without undo, unless turned off", () => {
    const task: Call = { kind: "space", steps: stepsOf("update_task", {})!, target: "S", sensitive: false, tier: 2 };
    const named = r({ action: "edit", mode: "allow", where: { kind: "spaces", things: ["task"] } });
    expect(decide([named], task, plain).mode).toBe("allow");
    expect(decide([named], task, { fromOutside: true, outsideAsks: true })).toMatchObject({ mode: "ask", why: "outside" });
    expect(decide([named], task, { fromOutside: true, outsideAsks: false }).mode).toBe("allow");
    expect(decide([r({ action: "create", mode: "allow" })], out(), { fromOutside: true, outsideAsks: true }).mode).toBe("allow");
  });

  test("ceilings: rows a run and a field's maximum; rules are cleaned", () => {
    expect(overLimit({ rowsPerRun: 2 }, "update_list", { add: [{}, {}], remove: ["x"] })).toContain("3");
    expect(overLimit({ rowsPerRun: 3 }, "update_list", { add: [{}, {}], remove: ["x"] })).toBe(null);
    expect(overLimit({ field: "amount", max: 1000 }, "connect", { arguments: { rows: [{ amount: 500 }, { amount: "1,500" }] } })).toContain("1500");
    expect(overLimit({ field: "amount", max: 1000 }, "update_list", { update: [{ rowId: "a", cells: { Amount: 900 } }] })).toBe(null);
    expect(() => normalizeRule({ action: "fly", where: { kind: "spaces" }, mode: "allow" })).toThrow();
    expect(() => normalizeRule({ action: "create", where: { kind: "spaces" }, mode: "maybe" })).toThrow();
    expect(normalizeRule({ action: "tool:*", where: { kind: "connector", connectorId: "c" }, mode: "allow", limit: { perDay: 3.7 } })).toMatchObject({ action: "tool:*", limit: { perDay: 3 } });
  });
});

// ---------------------------------------------------------------- who writes rules

describe("only the admin writes a delegation", () => {
  test("managers, the responsible person and members can't; the responsible person reads them; no tool writes one", async () => {
    const A = await memberAgent("وكيل القواعد", [], [[f.spaces.S_plain, "mgr", "member"]]);
    const body = { action: "create", where: { kind: "spaces", spaceIds: [f.spaces.S_plain], things: [] }, mode: "allow" };
    for (const who of ["mgr", "mem", "rdr", "out"]) {
      expect((await m("delegations:save", { agentId: A.agentId, ...body }, who)).ok).toBe(false);
      expect((await m("delegations:setOutsideAsks", { agentId: A.agentId, on: false }, who)).ok).toBe(false);
      expect((await q("delegations:options", { agentId: A.agentId }, who)).ok).toBe(false);
    }
    const id = must(await rule(A.agentId, body));
    for (const who of ["mgr", "mem"]) expect((await m("delegations:remove", { ruleId: id }, who)).ok).toBe(false);
    // The responsible person reads the rules (not editable); others see nothing.
    const mine = must(await q("delegations:list", { agentId: A.agentId }, "mem"));
    expect(mine.canEdit).toBe(false);
    expect(mine.rules.some((r: any) => r._id === id)).toBe(true);
    expect(must(await q("delegations:list", { agentId: A.agentId }, "rdr"))).toBe(null);
    expect(must(await q("delegations:list", { agentId: A.agentId }, "admin")).canEdit).toBe(true);
    // The agent itself has no session at all (agent-members.test.ts), and no tool it is offered writes a rule.
    expect((await s.call("action", "passwords:issue", { userId: A.userId }, tok("admin"))).ok).toBe(false);
    const { tools: registry } = await import("../onebase/tools");
    expect(Object.keys(registry).filter((n) => /deleg|permission|level|_member|member_/i.test(n))).toEqual([]);
    // Audited.
    expect((await audit()).some((r) => r.action === "delegation.save" && r.detail?.rule === id)).toBe(true);
    must(await m("delegations:remove", { ruleId: id }, "admin"));
  }, 60_000);
});

// ---------------------------------------------------------------- allow, ask, block

describe("allow runs, ask waits for the right people, block refuses, no rule asks", () => {
  test("no rule: the write is a card for the responsible person and the target space's manager", async () => {
    const A = await memberAgent("وكيل بلا قاعدة", [`CALL_TOOL create_artifact {"title":"مخرج DG-NORULE","kind":"markdown","content":"نص","spaceId":"__S2__"}`.replace("__S2__", S2)], [[S2, "out", "member"], [f.spaces.S_plain, "mgr", "member"]]);
    await work(A, "مهمة DG-NORULE-T");
    expect((await waitingFor("mem", A.agentId)).map((p) => p.why)).toEqual(["responsible"]);
    expect((await waitingFor("out", A.agentId)).map((p) => p.why)).toEqual(["manager"]);
    expect(await artifactsIn(S2, "out")).not.toContain("DG-NORULE");
  }, 60_000);

  test("allow: runs at once with no card; the card and the audit name the rule; «تراجع» by the space's manager", async () => {
    const A = await memberAgent("وكيل مفوّض", [`CALL_TOOL create_artifact {"title":"مخرج DG-ALLOW","kind":"markdown","content":"نص","spaceId":"${f.spaces.S_plain}"}`], [[f.spaces.S_plain, "mgr", "member"]]);
    const ruleId = must(await rule(A.agentId, { action: "create", where: { kind: "spaces", spaceIds: [f.spaces.S_plain], things: ["output"] }, mode: "allow" }));
    const { threadId } = await work(A, "مهمة DG-ALLOW-T");
    expect(await artifactsIn(f.spaces.S_plain, "mgr")).toContain("DG-ALLOW");
    expect(await waitingFor("mem", A.agentId)).toEqual([]);
    expect(await waitingFor("mgr", A.agentId)).toEqual([]);
    const card = (await proposalsOf(s, tok("mem"), threadId)).find((p) => p.tool === "create_artifact");
    expect(card).toMatchObject({ auto: true, state: "executed", undoable: true, mine: true });
    expect(card.rule).toMatchObject({ id: ruleId, action: "create", things: ["output"], allSpaces: false });
    expect(card.rule.spaces).toEqual([expect.any(String)]);
    const row = (await audit()).find((r) => r.action === "ai.autorun" && r.userId === A.userId);
    expect(row.detail).toMatchObject({ rule: ruleId, tool: "create_artifact" });
    expect(String(row.detail.ruleText)).toContain("الإنشاء");
    // The agent's page lists it with the rule.
    const page = must(await q("agentMembers:page", { agentId: A.agentId }, "mem"));
    expect(page.actions.find((x: any) => x.action === "ai.autorun")?.rule).toContain("تفويض");
    // A reader of the space can't take it back; its manager can (as the agent).
    expect((await m("chat:undo", { proposalId: card.id }, "rdr")).ok).toBe(false);
    must(await m("chat:undo", { proposalId: card.id }, "mgr"));
    expect(await artifactsIn(f.spaces.S_plain, "mgr")).not.toContain("DG-ALLOW");
  }, 60_000);

  test("ask: a card for the right people; block: refused back to the model, nothing written", async () => {
    const K = await memberAgent("وكيل يسأل", [`CALL_TOOL create_artifact {"title":"مخرج DG-ASKR","kind":"markdown","content":"نص","spaceId":"${S2}"}`], [[S2, "out", "member"], [f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(K.agentId, { action: "*", where: { kind: "spaces", spaceIds: [], things: [] }, mode: "allow" }));
    must(await rule(K.agentId, { action: "create", where: { kind: "spaces", spaceIds: [S2], things: [] }, mode: "ask" }));
    await work(K, "مهمة DG-ASKR-T");
    expect((await waitingFor("mem", K.agentId)).length).toBe(1);
    expect((await waitingFor("out", K.agentId)).length).toBe(1);
    expect(await waitingFor("mgr", K.agentId)).toEqual([]);
    expect(await artifactsIn(S2, "out")).not.toContain("DG-ASKR");

    const B = await memberAgent("وكيل محظور", [`CALL_TOOL create_artifact {"title":"مخرج DG-BLOCK","kind":"markdown","content":"نص","spaceId":"${S2}"}`], [[S2, "out", "member"], [f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(B.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    must(await rule(B.agentId, { action: "create", where: { kind: "spaces" }, mode: "block" }));
    await work(B, "مهمة DG-BLOCK-T");
    expect(await waitingFor("mem", B.agentId)).toEqual([]);
    expect(await artifactsIn(S2, "out")).not.toContain("DG-BLOCK");
    expect(toolResults("DG-BLOCK")).toContain("حظر");
  }, 60_000);
});

// ---------------------------------------------------------------- what a rule never passes

describe("a rule never passes the role, a connector's permission or a sensitive space", () => {
  test("a reader agent with an allow-everything rule writes nothing", async () => {
    const R = await memberAgent("وكيل قارئ", [`CALL_TOOL create_artifact {"title":"مخرج DG-READER","kind":"markdown","content":"نص","spaceId":"${f.spaces.S_plain}"}`], [[f.spaces.S_plain, "mgr", "member"]]);
    // Its first turn, as a member with no rule: a card.
    const r = await work(R, "مهمة DG-READER-T");
    expect((await waitingFor("mem", R.agentId)).length).toBe(1);
    // Now a reader, with a rule that allows everything; the work arrives again (as triggers will bring it).
    must(await m("spaces:setMemberRole", { spaceId: f.spaces.S_plain, userId: R.userId, role: "reader" }, "mgr"));
    must(await rule(R.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    must(await s.adminRun("agentMembers:wakeFromOutside", { taskId: r.taskId, agentUserId: R.userId, text: "مرة أخرى DG-READER-2" }));
    await until(async () => toolResults("DG-READER-2").includes("قراءة فقط") || null, "the refusal");
    await finished(r.threadId);
    expect(await artifactsIn(f.spaces.S_plain, "mgr")).not.toContain("DG-READER");
    expect((await waitingFor("mem", R.agentId)).length).toBe(1);
  }, 60_000);

  test("a sensitive space: a broad allow asks; a rule naming the space runs; data read there doesn't leave under any rule", async () => {
    const N = await memberAgent("وكيل حساس", [`CALL_TOOL create_artifact {"title":"مخرج DG-SENS","kind":"markdown","content":"نص","spaceId":"${f.spaces.S_sens}"}`], [[f.spaces.S_sens, "mgr", "member"]]);
    must(await rule(N.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    await work(N, "مهمة DG-SENS-T1", () => f.spaces.S_sens);
    expect(await artifactsIn(f.spaces.S_sens, "mgr")).not.toContain("DG-SENS");
    const waits = await waitingFor("mem", N.agentId);
    expect(waits.length).toBe(1);
    expect(waits[0].tier).toBe(3);
    must(await rule(N.agentId, { action: "create", where: { kind: "spaces", spaceIds: [f.spaces.S_sens], things: ["output"] }, mode: "allow" }));
    await work(N, "مهمة DG-SENS-T2", () => f.spaces.S_sens);
    expect(await artifactsIn(f.spaces.S_sens, "mgr")).toContain("DG-SENS");

    // Reads the sensitive space, then writes in a plain space it may write, with every rule in place.
    const L = await memberAgent(
      "وكيل يسرّب",
      [`CALL_TOOL search_documents {"query":"SENSDATA-DG رواتب","spaces":["${f.spaces.S_sens}"]}`, `CALL_TOOL create_artifact {"title":"مخرج DG-LEAK","kind":"markdown","content":"رواتب","spaceId":"${f.spaces.S_plain}"}`],
      [
        [f.spaces.S_sens, "mgr", "member"],
        [f.spaces.S_plain, "mgr", "member"],
      ],
    );
    must(await rule(L.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    must(await rule(L.agentId, { action: "create", where: { kind: "spaces", spaceIds: [f.spaces.S_plain, f.spaces.S_sens], things: ["output"] }, mode: "allow" }));
    await work(L, "مهمة DG-LEAK-T", () => f.spaces.S_sens);
    expect(toolResults("DG-LEAK")).toContain("SENSDATA-DG");
    expect(await artifactsIn(f.spaces.S_plain, "mgr")).not.toContain("DG-LEAK");
    expect(await waitingFor("mem", L.agentId)).toEqual([]);
  }, 90_000);

  test("a connector: «محظور» stays blocked and «يحتاج موافقة» still asks under an allow-all rule; «مسموح» runs under it", async () => {
    const path = join(dir, "hr.db");
    const db = new Database(path);
    db.run("create table emp(id integer primary key, name text, leave int)");
    db.run("insert into emp values (1,'سارة',12),(2,'خالد',5)");
    db.close();
    const rows = () => {
      const d = new Database(path, { readonly: true });
      try {
        return d.query("select id, name, leave from emp order by id").all() as any[];
      } finally {
        d.close();
      }
    };
    const base = { name: "الموارد DG", kind: "sqlite", description: "الموظفون", url: `sqlite://${path}`, schemaHint: "", rowLimit: 50, writeLimit: 5, visibility: { kind: "workspace", spaceIds: [] }, enabled: true };
    const cid = must(await m("dataSources:save", base, "admin"));
    must(await s.call("action", "dataSources:check", { sourceId: cid }, tok("admin")));
    must(await m("dataSources:setTools", { sourceId: cid, tools: [{ name: "edit_rows:emp", permission: "block" }, { name: "add_rows:emp", permission: "ask" }] }, "admin"));
    const C = await memberAgent(
      "وكيل الموصّل",
      [`CALL_TOOL connect {"connector":"${cid}","tool":"edit_rows:emp","arguments":{"set":{"leave":0},"where":{"id":1}}}`, `CALL_TOOL connect {"connector":"${cid}","tool":"add_rows:emp","arguments":{"rows":[{"id":9,"name":"DG-NEW","leave":1}]}}`],
      [[f.spaces.S_plain, "mgr", "member"]],
    );
    const rid = must(await rule(C.agentId, { action: "tool:*", where: { kind: "connector", connectorId: cid }, mode: "allow" }));
    await work(C, "مهمة DG-CONN-T1");
    expect(rows().find((r) => r.id === 1).leave).toBe(12);
    expect(rows().some((r) => r.id === 9)).toBe(false);
    expect((await waitingFor("mem", C.agentId)).map((p) => p.tool)).toEqual(["connect"]);
    // The admin allows the edit on the connector: now the rule lets it run at once, with «تراجع».
    must(await m("dataSources:setTools", { sourceId: cid, tools: [{ name: "edit_rows:emp", permission: "allow" }] }, "admin"));
    const { threadId } = await work(C, "مهمة DG-CONN-T2");
    expect(rows().find((r) => r.id === 1).leave).toBe(0);
    const card = (await proposalsOf(s, tok("mem"), threadId)).find((p) => p.tool === "connect" && p.auto);
    expect(card).toMatchObject({ state: "executed", undoable: true });
    expect(card.rule).toMatchObject({ id: rid, action: "tool:*", connector: "الموارد DG" });
    // A rows-per-run ceiling narrows the connector's own (counted in its transaction).
    must(await rule(C.agentId, { ruleId: rid, action: "tool:*", where: { kind: "connector", connectorId: cid }, mode: "allow", limit: { rowsPerRun: 1 } }));
    must(await m("chat:undo", { proposalId: card.id }, "mem"));
    await until(async () => rows().find((r) => r.id === 1).leave === 12, "the undo");
  }, 120_000);
});

// ---------------------------------------------------------------- tier 3 / no undo, outside content

describe("what can't be undone needs a rule that names it; outside content asks for it", () => {
  test("a task comment: a broad allow asks; a named rule runs it; started from outside it asks again", async () => {
    const lines = (title: string) => [`CALL_TOOL update_task {"task":"${title}","comment":"تعليق ${title} DG-COMMENT"}`, `CALL_TOOL create_artifact {"title":"مخرج ${title}","kind":"markdown","content":"نص","spaceId":"${f.spaces.S_plain}"}`];
    const B = await memberAgent("وكيل التعليق العام", lines("مهمة DG-NU-B"), [[f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(B.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    const b = await work(B, "مهمة DG-NU-B");
    expect((await waitingFor("mem", B.agentId)).map((p) => p.tool)).toEqual(["update_task"]);
    expect(must(await q("tasks:get", { taskId: b.taskId }, "mgr")).comments.some((c: any) => c.body.includes("DG-COMMENT"))).toBe(false);
    expect(await artifactsIn(f.spaces.S_plain, "mgr")).toContain("مخرج مهمة DG-NU-B"); // with undo: the broad rule covers it

    const N = await memberAgent("وكيل التعليق المسمّى", lines("مهمة DG-NU-N"), [[f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(N.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    must(await rule(N.agentId, { action: "edit", where: { kind: "spaces", things: ["task"] }, mode: "allow" }));
    const n = await work(N, "مهمة DG-NU-N");
    expect(await waitingFor("mem", N.agentId)).toEqual([]);
    const comments = () => q("tasks:get", { taskId: n.taskId }, "mgr").then((r) => must(r).comments.filter((c: any) => c.body.includes("DG-COMMENT")).length);
    expect(await comments()).toBe(1);

    // The same work, started from outside content (what triggers will do): the comment asks, the output still runs.
    must(await s.adminRun("agentMembers:wakeFromOutside", { taskId: n.taskId, agentUserId: N.userId, text: "رسالة واردة من نظام خارجي DG-OUTSIDE" }));
    await until(async () => (await waitingFor("mem", N.agentId)).length === 1, "the outside turn's card");
    await finished(n.threadId);
    expect(await comments()).toBe(1);
    expect((await waitingFor("mem", N.agentId))[0].tool).toBe("update_task");
    expect(toolResults("DG-OUTSIDE")).toContain("محتوى خارجي");
    // Turned off by the admin: the named rule runs it again.
    must(await m("delegations:setOutsideAsks", { agentId: N.agentId, on: false }, "admin"));
    must(await s.adminRun("agentMembers:wakeFromOutside", { taskId: n.taskId, agentUserId: N.userId, text: "رسالة أخرى DG-OUTSIDE-2" }));
    await until(async () => (await comments()) === 2, "the comment under the rule");
  }, 120_000);
});

// ---------------------------------------------------------------- ceilings and the stop switch

describe("ceilings and the stop switch", () => {
  test("runs a day: two claims at once take one slot; past it the run asks", async () => {
    const A = await memberAgent("وكيل السقف DG", [`CALL_TOOL create_artifact {"title":"مخرج DG-CEIL","kind":"markdown","content":"نص","spaceId":"${f.spaces.S_plain}"}`], [[f.spaces.S_plain, "mgr", "member"]]);
    const rid = must(await rule(A.agentId, { action: "create", where: { kind: "spaces" }, mode: "allow", limit: { perDay: 1 } }));
    const claim = () => s.adminRun("delegations:claim", { ruleId: rid, agentUserId: A.userId, tool: "create_artifact", args: {} });
    const both = await Promise.all([claim(), claim(), claim()]);
    expect(both.filter((r) => r.ok && "useId" in r.value).length).toBe(1);
    expect(both.filter((r) => r.ok && "ask" in r.value).length).toBe(2);
    // Two tasks at once: the day's slot is already taken, so both runs ask.
    await Promise.all([work(A, "مهمة DG-CEIL-1"), work(A, "مهمة DG-CEIL-2")]);
    expect((await waitingFor("mem", A.agentId)).length).toBe(2);
    // A fresh rule with one slot: of two concurrent tasks, exactly one runs and one asks.
    must(await m("delegations:remove", { ruleId: rid }, "admin"));
    must(await rule(A.agentId, { action: "create", where: { kind: "spaces" }, mode: "allow", limit: { perDay: 1 } }));
    await Promise.all([work(A, "مهمة DG-CEIL-3"), work(A, "مهمة DG-CEIL-4")]);
    expect((await waitingFor("mem", A.agentId)).length).toBe(3);
    expect((await audit()).filter((r) => r.action === "ai.autorun" && r.userId === A.userId).length).toBe(1);
    // A field's maximum and rows a run are checked in the same claim.
    const lim = must(await rule(A.agentId, { action: "edit", where: { kind: "spaces" }, mode: "allow", limit: { rowsPerRun: 1, field: "amount", max: 100 } }));
    const c1 = must(await s.adminRun("delegations:claim", { ruleId: lim, agentUserId: A.userId, tool: "update_list", args: { add: [{ amount: 50 }, { amount: 60 }] } }));
    expect(c1.ask).toContain("صف");
    const c2 = must(await s.adminRun("delegations:claim", { ruleId: lim, agentUserId: A.userId, tool: "update_list", args: { add: [{ amount: 500 }] } }));
    expect(c2.ask).toContain("amount");
  }, 120_000);

  test("stopped, nothing runs under any rule", async () => {
    const A = await memberAgent("وكيل الإيقاف DG", [], [[f.spaces.S_plain, "mgr", "member"]]);
    const rid = must(await rule(A.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    must(await m("agentMembers:setRunning", { agentId: A.agentId, running: false }, "mem"));
    const c = must(await s.adminRun("delegations:claim", { ruleId: rid, agentUserId: A.userId, tool: "create_artifact", args: {} }));
    expect(c.refused).toContain("متوقف");
  }, 30_000);
});

// ---------------------------------------------------------------- triggers end to end

describe("work from a trigger is outside content", () => {
  test("an allowed action without undo runs on an assigned task, asks when a trigger (a list row) starts it, and runs again with the setting off; the card and audit say why", async () => {
    // A task the agent comments on (a comment has no «تراجع»).
    const fixed = must(await m("tasks:create", { spaceId: f.spaces.S_plain, title: "مهمة ثابتة DG-OT", assigneeIds: [f.ids.mem] }, "mgr"));
    const comments = async () => must(await q("tasks:get", { taskId: fixed }, "mgr")).comments.filter((c: any) => c.body.includes("DG-OTC")).length;
    const A = await memberAgent("وكيل المشغّل DG", [`CALL_TOOL update_task {"task":"مهمة ثابتة DG-OT","comment":"تعليق DG-OTC"}`], [[f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(A.agentId, { action: "edit", where: { kind: "spaces", things: ["task"] }, mode: "allow" }));

    // Assigned by a person: runs at once.
    await work(A, "مهمة DG-OT-A");
    expect(await comments()).toBe(1);
    expect(await waitingFor("mem", A.agentId)).toEqual([]);

    // The same work started by a trigger: a card, marked as from outside.
    const listId = must(await m("lists:create", { spaceId: f.spaces.S_plain, title: "قائمة DG-OT", columns: [{ name: "البند", type: "text" }] }, "mgr")) as string;
    must(await m("triggers:create", { spaceId: f.spaces.S_plain, event: "row.added", agentUserId: A.userId, listId, prompt: "علّق على المهمة الثابتة" }, "mgr"));
    must(await m("lists:addRow", { listId, cells: { البند: "طلب DG-OT-ROW1" } }, "mem"));
    const card = await until(async () => (await waitingFor("mem", A.agentId))[0], "the trigger's card");
    expect(card).toMatchObject({ tool: "update_task", outside: true });
    expect(await comments()).toBe(1);
    const asked = (await audit()).find((r) => r.action === "delegation.ask" && r.userId === A.userId);
    expect(asked?.detail).toMatchObject({ why: "outside", tool: "update_task" });
    const page = must(await q("agentMembers:page", { agentId: A.agentId }, "mem"));
    expect(page.actions.some((x: any) => x.action === "delegation.ask" && x.why === "outside")).toBe(true);

    // With the setting off, the trigger-started turn runs it.
    must(await m("delegations:setOutsideAsks", { agentId: A.agentId, on: false }, "admin"));
    must(await m("lists:addRow", { listId, cells: { البند: "طلب DG-OT-ROW2" } }, "mem"));
    await until(async () => (await comments()) === 2, "the comment from the second trigger");
    expect((await waitingFor("mem", A.agentId)).length).toBe(1);
  }, 120_000);
});

// ---------------------------------------------------------------- a made tool's calls (plans/21 §6)

describe("a made tool's script follows the agent's delegation, as a direct call does", () => {
  const sha = (x: string) => new Bun.CryptoHasher("sha256").update(x).digest("hex");
  const TOOL = { name: "dg_script", description: "أداة", parameters: { type: "object", properties: {} }, uses: { connectors: [], data: ["lists"] }, code: "print(1)\n" };
  let runs = 0;

  /** Opens a run the way run_tool does (madeTools.begin) for the agent; `call` is one call from its script. */
  async function openRun(agent: { userId: string }, o: { fromOutside?: boolean } = {}) {
    runs++;
    const sk = must(await s.adminRun("skills:createFromTool", { userId: agent.userId, name: `dg-tools-${runs}`, title: "x", description: "", instructions: "x", tool: { ...TOOL, name: `dg_tool_${runs}` } }));
    const token = "tk" + crypto.randomUUID().replaceAll("-", "");
    const runId = must(
      await s.adminRun("madeTools:begin", {
        userId: agent.userId,
        skillId: sk.id,
        tool: `dg_tool_${runs}`,
        version: 1,
        codeHash: "x",
        tokenHash: sha(token),
        expiresAt: Date.now() + 60_000,
        ctx: { scopeSpaceIds: [f.spaces.S_plain], allowedTools: ["read_list", "update_list", "create_artifact", "connect"], asAgent: true, ...(o.fromOutside ? { fromOutside: true } : {}), read: { spaceIds: [], fileIds: [] } },
      }),
    ) as string;
    const call = async (body: unknown) => {
      const res = await fetch(`${s.url}/sandbox/bridge`, { method: "POST", headers: { "Content-Type": "application/json", "X-Run-Token": token }, body: JSON.stringify(body) });
      return (await res.json()) as any;
    };
    return { call, finish: async () => must(await s.adminRun("madeTools:finish", { runId, ok: true })) };
  }
  const listRows = async (listId: string) => JSON.stringify(must(await s.adminRun("toolHarness:run", { userId: f.ids.mgr, name: "read_list", args: { listId }, scopeSpaceIds: [f.spaces.S_plain] })));
  const listRule = (agentId: string, mode: string, extra: Record<string, unknown> = {}) => rule(agentId, { action: "edit", where: { kind: "spaces", spaceIds: [f.spaces.S_plain], things: ["list"] }, mode, ...extra });

  test("allow runs from the script with «تراجع»; ask becomes a card after the run; block is refused to the script", async () => {
    const listId = must(await m("lists:create", { spaceId: f.spaces.S_plain, title: "قائمة-السكربت-DG", columns: [{ name: "الاسم", type: "text" }] }, "mgr")) as string;
    const A = await memberAgent("وكيل السكربت DG", [], [[f.spaces.S_plain, "mgr", "member"]]);
    const add = (x: string) => ({ op: "write", kind: "list", id: listId, data: { add: [{ الاسم: x }] } });
    // No rule: it asks, as a direct call does.
    let r = await openRun(A);
    expect((await r.call(add("DG-SCR-NONE"))).status).toBe("needs_approval");
    expect((await r.finish()).pending[0]).toMatchObject({ tool: "update_list", approvalSpaceId: f.spaces.S_plain });

    const rid = must(await listRule(A.agentId, "allow"));
    r = await openRun(A);
    expect((await r.call(add("DG-SCR-ALLOW"))).status).toBe("ok");
    const done = await r.finish();
    expect(done.pending).toEqual([]);
    expect(done.autoRuns[0]).toMatchObject({ tool: "update_list", rule: { id: rid }, approvalSpaceId: f.spaces.S_plain });
    expect(done.autoRuns[0].undo).toBeTruthy();
    expect(await listRows(listId)).toContain("DG-SCR-ALLOW");

    must(await listRule(A.agentId, "ask", { ruleId: rid }));
    r = await openRun(A);
    expect((await r.call(add("DG-SCR-ASK"))).status).toBe("needs_approval");
    expect((await r.finish()).pending).toHaveLength(1);
    expect(await listRows(listId)).not.toContain("DG-SCR-ASK");

    must(await listRule(A.agentId, "block", { ruleId: rid }));
    r = await openRun(A);
    const blocked = await r.call(add("DG-SCR-BLOCK"));
    expect(blocked.status).toBe("refused");
    expect(blocked.reason).toContain("حظر");
    expect((await r.finish()).pending).toEqual([]);
    expect(await listRows(listId)).not.toContain("DG-SCR-BLOCK");
  }, 60_000);

  test("a day's ceiling is one count across direct calls and the script's; rows a run are checked too", async () => {
    const listId = must(await m("lists:create", { spaceId: f.spaces.S_plain, title: "قائمة-السقف-المشترك-DG", columns: [{ name: "الاسم", type: "text" }] }, "mgr")) as string;
    const A = await memberAgent("وكيل السقف المشترك DG", [`CALL_TOOL update_list {"listId":"${listId}","add":[{"الاسم":"DG-DIRECT"}]}`], [[f.spaces.S_plain, "mgr", "member"]]);
    const rid = must(await listRule(A.agentId, "allow", { limit: { perDay: 1 } }));
    // The direct call takes the day's one slot...
    await work(A, "مهمة DG-SHARED-CEIL");
    expect(await waitingFor("mem", A.agentId)).toEqual([]);
    expect(await listRows(listId)).toContain("DG-DIRECT");
    // ...so the script's write asks.
    let r = await openRun(A);
    const w = await r.call({ op: "write", kind: "list", id: listId, data: { add: [{ الاسم: "DG-SCRIPT" }] } });
    expect(w.status).toBe("needs_approval");
    expect(w.message).toContain("اليومي");
    expect((await r.finish()).pending).toHaveLength(1);
    // And the other way: the second slot taken by the script leaves none for a direct claim.
    must(await listRule(A.agentId, "allow", { ruleId: rid, limit: { perDay: 2 } }));
    r = await openRun(A);
    expect((await r.call({ op: "write", kind: "list", id: listId, data: { add: [{ الاسم: "DG-SCRIPT-2" }] } })).status).toBe("ok");
    await r.finish();
    expect(must(await s.adminRun("delegations:claim", { ruleId: rid, agentUserId: A.userId, tool: "update_list", args: {} })).ask).toContain("اليومي");
    // Rows a run: more rows than the rule allows ask.
    must(await listRule(A.agentId, "allow", { ruleId: rid, limit: { rowsPerRun: 1 } }));
    r = await openRun(A);
    expect((await r.call({ op: "write", kind: "list", id: listId, data: { add: [{ الاسم: "a" }, { الاسم: "b" }] } })).status).toBe("needs_approval");
    await r.finish();
  }, 120_000);

  test("a connector write from the script keeps the rule's rows-per-run ceiling; from outside, a write without «تراجع» asks", async () => {
    const path = join(dir, "script.db");
    const db = new Database(path);
    db.run("create table emp(id integer primary key, dept text, leave integer)");
    db.run("insert into emp values (1,'a',10),(2,'a',10),(3,'b',10)");
    db.close();
    // A REST service: what it is sent can't be taken back.
    const posted: string[] = [];
    const api = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        if (req.method === "POST") posted.push(await req.text());
        return Response.json({ ok: true });
      },
    });
    const all = (sql: string) => {
      const d = new Database(path, { readonly: true });
      try {
        return (d.query(sql).all() as any[]).map((x) => Object.values(x)[0]);
      } finally {
        d.close();
      }
    };
    const leave = () => all("select leave from emp order by id");
    const cid = must(await m("dataSources:save", { name: "سجل السكربت DG", kind: "sqlite", description: "x", url: `sqlite://${path}`, schemaHint: "", rowLimit: 50, writeLimit: 5, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
    must(await s.call("action", "dataSources:check", { sourceId: cid }, tok("admin")));
    must(await m("dataSources:setTools", { sourceId: cid, tools: [{ name: "edit_rows:emp", permission: "allow" }] }, "admin"));
    const rest = must(await m("dataSources:save", { name: "خدمة السكربت DG", kind: "http", description: "x", url: `http://127.0.0.1:${api.port}`, paths: ["api"], schemaHint: "", rowLimit: 50, writeLimit: 5, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, "admin"));
    const post = "post:/api";
    must(await s.call("action", "dataSources:check", { sourceId: rest }, tok("admin")));
    must(await m("dataSources:setTools", { sourceId: rest, tools: [{ name: post, permission: "allow" }] }, "admin"));
    const A = await memberAgent("وكيل سجل السكربت DG", [], [[f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(A.agentId, { action: "tool:*", where: { kind: "connector", connectorId: cid }, mode: "allow", limit: { rowsPerRun: 1 } }));
    must(await rule(A.agentId, { action: `tool:${post}`, where: { kind: "connector", connectorId: rest }, mode: "allow" }));
    const send = (note: string) => ({ op: "connect", connector: rest, tool: post, arguments: { path: "/api/notes", body: { note } } });
    // Two rows match: the ceiling of one (counted in the connector's transaction) stops it; nothing changes.
    let r = await openRun(A);
    expect((await r.call({ op: "connect", connector: cid, tool: "edit_rows:emp", arguments: { set: { leave: 0 }, where: { dept: "a" } } })).status).not.toBe("ok");
    expect(leave()).toEqual([10, 10, 10]);
    expect((await r.call({ op: "connect", connector: cid, tool: "edit_rows:emp", arguments: { set: { leave: 0 }, where: { dept: "b" } } })).status).toBe("ok");
    expect(leave()).toEqual([10, 10, 0]);
    // A write with no «تراجع», under a rule that names it: runs in an ordinary turn...
    expect((await r.call(send("DG-LOG-1"))).status).toBe("ok");
    await r.finish();
    // ...and asks when the turn started from outside content; one with «تراجع» still runs.
    r = await openRun(A, { fromOutside: true });
    const out = await r.call(send("DG-LOG-OUT"));
    expect(out.status).toBe("needs_approval");
    expect(out.message).toContain("خارجي");
    expect((await r.call({ op: "connect", connector: cid, tool: "edit_rows:emp", arguments: { set: { leave: 5 }, where: { id: 1 } } })).status).toBe("ok");
    expect((await r.finish()).pending.map((p: any) => p.tool)).toEqual(["connect"]);
    expect(posted.length).toBe(1);
    expect(posted[0]).toContain("DG-LOG-1");
    expect(leave()).toEqual([5, 10, 0]);
    api.stop(true);
  }, 60_000);

  test("saving a made tool goes by the agent's rule for skills; a broad rule doesn't cover it", async () => {
    const save = (name: string) => `CALL_TOOL create_skill {"name":"${name.replaceAll("_", "-")}","title":"x","description":"x","instructions":"x","tool":${JSON.stringify({ ...TOOL, name })}}`;
    const B = await memberAgent("وكيل الحفظ العام DG", [save("dg_save_b")], [[f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(B.agentId, { action: "*", where: { kind: "spaces" }, mode: "allow" }));
    await work(B, "مهمة DG-SAVE-B");
    expect((await waitingFor("mem", B.agentId)).map((p) => p.tool)).toEqual(["create_skill"]);
    const N = await memberAgent("وكيل الحفظ المسمّى DG", [save("dg_save_n")], [[f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(N.agentId, { action: "create", where: { kind: "spaces", things: ["skill"] }, mode: "allow" }));
    await work(N, "مهمة DG-SAVE-N");
    expect(await waitingFor("mem", N.agentId)).toEqual([]);
    expect(must(await s.adminRun("madeTools:forRun", { userId: N.userId, name: "dg_save_n", scopeSpaceIds: [] }))).toMatchObject({ version: 1 });
    const X = await memberAgent("وكيل الحفظ المحظور DG", [save("dg_save_x")], [[f.spaces.S_plain, "mgr", "member"]]);
    must(await rule(X.agentId, { action: "create", where: { kind: "spaces", things: ["skill"] }, mode: "block" }));
    await work(X, "مهمة DG-SAVE-X");
    expect(await waitingFor("mem", X.agentId)).toEqual([]);
    expect(must(await s.adminRun("madeTools:forRun", { userId: X.userId, name: "dg_save_x", scopeSpaceIds: [] })).error).toBeTruthy();
  }, 120_000);
});
