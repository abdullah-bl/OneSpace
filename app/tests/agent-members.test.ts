// plans/21 §1 (the agent is a member): a member agent («وكيل») has its own account that can never
// sign in, is never an admin or a space manager, works on the tasks assigned to it as itself (its
// own config, the spaces it is a member of), and every write it wants waits for its responsible
// person or the target space's manager. The model is the deterministic fake (CALL_TOOL lines in an
// agent's instructions make it call that tool).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { addBytes, waitIngest } from "./rag-helpers";
import { chatRequestsWith, systemOf } from "./agents-helpers";

const CEILING = 3;
let ai: FakeAI;
let s: Server;
let f: Fixture;
let S2: string; // a space managed by `out`, where the agent is also a member
const tok = (a: string) => (f.tokens as any)[a] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));

async function until<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(60);
  }
  throw new Error("timeout: " + what);
}

/** Creates a member agent (admin) with `mem` responsible; returns its agent id and user id. */
async function memberAgent(name: string, instructions: string, responsible = "mem") {
  const agentId = must(await m("agentMembers:createMember", { name, instructions, responsibleId: f.ids[responsible] }, "admin")) as string;
  const row = must(await q("agents:list", {}, "admin")).find((a: any) => a._id === agentId);
  return { agentId, userId: row.member.userId as string };
}

async function auditOf(userId: string) {
  return must(await q("audit:list", { userId, limit: 500 }, "admin")) as any[];
}

beforeAll(async () => {
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai, { AGENT_DAILY_TURNS: String(CEILING) })).start();
  f = await buildFixture(s);
  S2 = must(await m("admin:createSharedSpace", { name: "مساحة-الوكيل-AG2", managerId: f.ids.out }, "admin"));
  const s2File = await addBytes(s, tok("out"), S2, "ملف-AG2.txt", "CONTENT-S2 بيانات مساحة الوكيل الثانية", "text/plain");
  for (const [sp, file, who] of [
    [S2, s2File, "out"],
    [f.spaces.S_every, f.files.S_every, "mgr"],
    [f.spaces.S_plain, f.files.S_plain, "mgr"],
    [f.spaces.S_sens, f.files.S_sens, "mgr"],
    [f.spaces.P_mem, f.files.P_mem, "mem"],
  ] as const) {
    expect((await waitIngest(s, tok(who), sp, file)).state).toBe("ready");
  }
}, 90_000);

afterAll(async () => {
  await s?.stop();
  ai?.stop();
});

describe("a member agent is an account that can't sign in and holds no management role", () => {
  test("only the admin makes one; it is a workspace member but not listed with the employees", async () => {
    expect((await m("agentMembers:createMember", { name: "x", instructions: "x", responsibleId: f.ids.mem }, "mgr")).ok).toBe(false);
    expect((await m("agentMembers:createMember", { name: "x", instructions: "x", responsibleId: f.ids.mem }, "mem")).ok).toBe(false);
    const a = await memberAgent("وكيل الحسابات", "أنت وكيل الحسابات.");
    const users = must(await q("admin:users", {}, "admin"));
    expect(users.some((u: any) => u._id === a.userId)).toBe(false);
    // An existing published agent becomes one with «اجعله عضواً»; not twice, and never the default agent.
    const list = must(await q("agents:list", {}, "admin"));
    const policies = list.find((x: any) => x.key === "policies")._id;
    const def = list.find((x: any) => x.isDefault)._id;
    expect((await m("agentMembers:makeMember", { agentId: policies, responsibleId: f.ids.mem }, "mgr")).ok).toBe(false);
    must(await m("agentMembers:makeMember", { agentId: policies, responsibleId: f.ids.mem }, "admin"));
    expect((await m("agentMembers:makeMember", { agentId: policies, responsibleId: f.ids.mem }, "admin")).ok).toBe(false);
    expect((await m("agentMembers:makeMember", { agentId: def, responsibleId: f.ids.mem }, "admin")).ok).toBe(false);
    // The responsible person is an active employee, never an agent; only the admin changes them.
    expect((await m("agentMembers:setResponsible", { agentId: a.agentId, responsibleId: a.userId }, "admin")).ok).toBe(false);
    expect((await m("agentMembers:setResponsible", { agentId: a.agentId, responsibleId: f.ids.rdr }, "mem")).ok).toBe(false);
    must(await m("agentMembers:setResponsible", { agentId: a.agentId, responsibleId: f.ids.rdr }, "admin"));
    must(await m("agentMembers:setResponsible", { agentId: a.agentId, responsibleId: f.ids.mem }, "admin"));
    // Member agents are not offered as someone's assistant.
    expect(must(await q("agents:available", {}, "mem")).some((x: any) => x._id === a.agentId || x._id === policies)).toBe(false);
  }, 40_000);

  test("no path signs it in: no password can be issued, no email or identifiers can be set, it can't be (re)activated", async () => {
    const a = await memberAgent("وكيل الدخول", "أنت وكيل.");
    // An admin password reset (the only way a password is set for someone else).
    const issued = await s.call("action", "passwords:issue", { userId: a.userId }, tok("admin"));
    expect(issued.ok).toBe(false);
    // SSO links an account by its verified email; the agent has none, and no function can give it identifiers.
    expect((await m("admin:setIdentifiers", { userId: a.userId, employeeNo: "AG-1" }, "admin")).ok).toBe(false);
    expect((await m("admin:activate", { userId: a.userId }, "admin")).ok).toBe(false);
    expect((await m("admin:disable", { userId: a.userId }, "admin")).ok).toBe(false);
  }, 40_000);

  test("it can't be made a workspace admin or a space manager by any path", async () => {
    const a = await memberAgent("وكيل الأدوار", "أنت وكيل.");
    expect((await m("admin:setRole", { userId: a.userId, role: "admin" }, "admin")).ok).toBe(false);
    expect((await m("admin:createSharedSpace", { name: "مساحة يديرها وكيل", managerId: a.userId }, "admin")).ok).toBe(false);
    expect((await m("admin:setSpaceManager", { spaceId: f.spaces.S_plain, userId: a.userId }, "admin")).ok).toBe(false);
    expect((await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: a.userId, role: "manager" }, "mgr")).ok).toBe(false);
    must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: a.userId, role: "reader" }, "mgr"));
    expect((await m("spaces:setMemberRole", { spaceId: f.spaces.S_plain, userId: a.userId, role: "manager" }, "mgr")).ok).toBe(false);
    must(await m("spaces:setMemberRole", { spaceId: f.spaces.S_plain, userId: a.userId, role: "member" }, "mgr"));
    // The members list marks it.
    const members = must(await q("spaces:members", { spaceId: f.spaces.S_plain }, "mgr"));
    expect(members.find((x: any) => x.userId === a.userId)).toMatchObject({ agent: true, role: "member" });
    must(await m("spaces:removeMember", { spaceId: f.spaces.S_plain, userId: a.userId }, "mgr"));
  }, 40_000);
});

describe("assigning a task runs a turn as the agent; its writes wait for the right person", () => {
  let A: { agentId: string; userId: string };
  let taskId: string;
  const TITLE = "راجع الملفات TASKMARK-21 CONTENT-S_plain CONTENT-S2 CONTENT-S_sens CONTENT-S_every PERSONAL-CONTENT-PF55";

  test("the turn runs as the agent, with its own instructions, and reads only the spaces it is a member of", async () => {
    A = await memberAgent(
      "وكيل المشتريات",
      [
        "أنت وكيل المشتريات AGENTMARK-A.",
        // It asks for everything, by name too; it gets only what its spaces hold.
        `CALL_TOOL search_documents {"query":"CONTENT","spaces":["${f.spaces.S_plain}","${f.spaces.S_sens}","${f.spaces.S_every}","${f.spaces.P_mem}"]}`,
        'CALL_TOOL search_documents {"query":"CONTENT بيانات"}',
        `CALL_TOOL create_artifact {"title":"مخرج الوكيل AGOUT-1","kind":"markdown","content":"نص","spaceId":"${S2}"}`,
        `CALL_TOOL create_artifact {"title":"مخرج الوكيل AGOUT-2","kind":"markdown","content":"نص","spaceId":"${S2}"}`,
      ].join("\n"),
    );
    must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: A.userId, role: "member" }, "mgr"));
    must(await m("spaces:addMember", { spaceId: S2, userId: A.userId, role: "member" }, "out"));
    // The assignee list offers it, marked.
    expect(must(await q("tasks:assignees", { spaceId: f.spaces.S_plain }, "mgr")).find((p: any) => p.userId === A.userId)).toMatchObject({ agent: true });

    taskId = must(await m("tasks:create", { spaceId: f.spaces.S_plain, title: TITLE, assigneeIds: [A.userId] }, "mgr"));
    const reqs = await until(async () => {
      const r = chatRequestsWith(ai, "TASKMARK-21");
      return r.length ? r : null;
    }, "the agent's turn");
    expect(systemOf(reqs[0])).toContain("AGENTMARK-A");
    // What its searches returned (the tool results) comes only from its spaces (S_plain, S2), never
    // from an everyone-space, a sensitive space it isn't in, or someone's personal space.
    const results = await until(async () => {
      const r = chatRequestsWith(ai, "TASKMARK-21").flatMap((x) => (x.body.messages as any[]).filter((y) => y.role === "tool"));
      return r.length >= 2 ? r.map((y) => JSON.stringify(y.content)).join("\n") : null;
    }, "the search results");
    expect(results).toContain("CONTENT-S_plain");
    expect(results).toContain("CONTENT-S2");
    expect(results).not.toContain("CONTENT-S_every");
    expect(results).not.toContain("CONTENT-S_sens");
    expect(results).not.toContain("PERSONAL-CONTENT-PF55");
    // The audit names the agent.
    const rows = await auditOf(A.userId);
    expect(rows.some((r: any) => r.action === "agent.wake" && r.userId === A.userId)).toBe(true);
  }, 40_000);

  test("each write becomes a proposal (never auto-run) for the responsible person and the target space's manager, not the task creator", async () => {
    const forMem = await until(async () => {
      const w = must(await q("agentMembers:waiting", {}, "mem"));
      return w.length >= 2 ? w : null;
    }, "two proposals");
    expect(forMem.map((p: any) => p.why)).toEqual(["responsible", "responsible"]);
    expect(forMem.every((p: any) => p.agentId === A.agentId && p.tool === "create_artifact")).toBe(true);
    expect(forMem[0].expiresAt - forMem[0].createdAt).toBeGreaterThan(23 * 3_600_000);
    const forOut = must(await q("agentMembers:waiting", {}, "out"));
    expect(forOut.map((p: any) => p.why)).toEqual(["manager", "manager"]);
    // The task creator manages S_plain, not the target space S2, and isn't responsible: nothing waits for them.
    expect(must(await q("agentMembers:waiting", {}, "mgr"))).toEqual([]);
    // Nothing was written yet.
    const before = JSON.stringify(must(await q("artifacts:list", { spaceId: S2 }, "out")));
    expect(before).not.toContain("AGOUT-");

    const [p1, p2] = forMem;
    for (const who of ["mgr", "rdr"]) {
      expect((await s.call("action", "chat:confirmProposal", { proposalId: p1.id }, tok(who))).ok).toBe(false);
      expect((await m("chat:cancelProposal", { proposalId: p1.id }, who)).ok).toBe(false);
    }
    // The responsible person executes one, the target space's manager the other.
    must(await s.call("action", "chat:confirmProposal", { proposalId: p1.id }, tok("mem")));
    must(await s.call("action", "chat:confirmProposal", { proposalId: p2.id }, tok("out")));
    const after = JSON.stringify(must(await q("artifacts:list", { spaceId: S2 }, "out")));
    expect(after).toContain("AGOUT-1");
    expect(after).toContain("AGOUT-2");
    // Audit: the write is the agent's, and names who approved it.
    const rows = await auditOf(A.userId);
    const approved = rows.filter((r: any) => r.action === "ai.confirm" || r.detail?.approvedBy);
    expect(approved.map((r: any) => r.detail?.approvedBy).sort()).toEqual([f.ids.mem, f.ids.out].sort());
  }, 40_000);

  test("the agent's page shows its spaces, responsible person and task; only the admin or responsible person stops it", async () => {
    const page = must(await q("agentMembers:page", { agentId: A.agentId }, "mem"));
    expect(page.responsible).toMatchObject({ userId: f.ids.mem, me: true });
    expect(page.spaces.map((x: any) => x._id).sort()).toEqual([f.spaces.S_plain, S2].sort());
    expect([...page.tasks.open, ...page.tasks.waiting].some((t: any) => t._id === taskId)).toBe(true);
    expect(page.canStop).toBe(true);
    // A colleague in one of its spaces sees it, only for what they may read, and can't stop it.
    const other = must(await q("agentMembers:page", { agentId: A.agentId }, "out"));
    expect(other.canStop).toBe(false);
    expect(other.turnsToday).toBe(null);
    expect((await q("agentMembers:page", { agentId: A.agentId }, "pend")).ok).toBe(false);
    expect(must(await q("agentMembers:mine", {}, "mem")).some((x: any) => x.agentId === A.agentId && x.responsible)).toBe(true);
    expect(must(await q("agentMembers:mine", {}, "rdr")).some((x: any) => x.agentId === A.agentId)).toBe(true); // reads S_plain
    expect((await m("agentMembers:setRunning", { agentId: A.agentId, running: false }, "mgr")).ok).toBe(false);
    expect((await m("agentMembers:setRunning", { agentId: A.agentId, running: false }, "out")).ok).toBe(false);
  }, 40_000);

  test("stopped, it takes no task, and nothing it asked for runs", async () => {
    // Something left waiting from before the stop.
    const t2 = must(await m("tasks:create", { spaceId: f.spaces.S_plain, title: "مهمة قبل الإيقاف STOPMARK-0", assigneeIds: [A.userId] }, "mgr"));
    const pending = await until(async () => {
      const w = must(await q("agentMembers:waiting", {}, "mem"));
      return w.length ? w : null;
    }, "a proposal before the stop");
    must(await m("agentMembers:setRunning", { agentId: A.agentId, running: false }, "mem"));
    expect((await s.call("action", "chat:confirmProposal", { proposalId: pending[0].id }, tok("mem"))).ok).toBe(false);
    const n = ai.requests.length;
    const t3 = must(await m("tasks:create", { spaceId: f.spaces.S_plain, title: "مهمة بعد الإيقاف STOPMARK-1", assigneeIds: [A.userId] }, "mgr"));
    await Bun.sleep(800);
    expect(chatRequestsWith(ai, "STOPMARK-1")).toEqual([]);
    expect(ai.requests.length).toBeGreaterThanOrEqual(n);
    // The task says why it wasn't started.
    const task = must(await q("tasks:get", { taskId: t3 }, "mgr"));
    expect(task.comments.some((c: any) => c.body.includes("متوقف"))).toBe(true);
    expect(t2).toBeTruthy();
    // Started again by the responsible person.
    must(await m("agentMembers:setRunning", { agentId: A.agentId, running: true }, "mem"));
  }, 40_000);
});

describe("limits", () => {
  test("the daily turn ceiling holds", async () => {
    const C = await memberAgent("وكيل السقف", "أنت وكيل السقف CEILMARK.");
    must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: C.userId, role: "member" }, "mgr"));
    const ids: string[] = [];
    for (let i = 0; i < CEILING + 2; i++) {
      ids.push(must(await m("tasks:create", { spaceId: f.spaces.S_plain, title: `مهمة السقف CEIL-${i}`, assigneeIds: [C.userId] }, "mgr")));
      await until(async () => (await auditOf(C.userId)).filter((r: any) => r.action === "agent.wake" || r.action === "agent.skip").length > i, `wake ${i}`);
    }
    const rows = await auditOf(C.userId);
    expect(rows.filter((r: any) => r.action === "agent.wake").length).toBe(CEILING);
    expect(rows.filter((r: any) => r.action === "agent.skip").length).toBe(2);
    const page = must(await q("agentMembers:page", { agentId: C.agentId }, "mem"));
    expect(page.turnsToday).toBe(CEILING);
    expect(page.dailyTurns).toBe(CEILING);
  }, 40_000);
});

describe("a mention in a shared chat hands the message to the agent", () => {
  test("@agent in a shared chat: the agent answers in the chat as itself", async () => {
    const M = await memberAgent("وكيل الفريق", "أنت وكيل الفريق MENTIONAGENT-M.");
    must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: M.userId, role: "member" }, "mgr"));
    const t = must(await m("chat:createThread", { spaceId: f.spaces.S_plain }, "mem"));
    must(await m("chat:send", { threadId: t, text: "لخص لنا MENTIONMARK-1", people: [M.userId] }, "mem"));
    // The answer is written with the agent's own instructions.
    await until(async () => chatRequestsWith(ai, "MENTIONMARK-1").find((r) => systemOf(r).includes("MENTIONAGENT-M")), "the mention turn");
    const done = await until(async () => {
      const r = must(await q("chat:messages", { threadId: t }, "mem"));
      return !r.turn && r.messages.at(-1)?.role === "assistant" ? r : null;
    }, "the agent's answer");
    expect(done.messages.length).toBeGreaterThanOrEqual(3);
    expect((await auditOf(M.userId)).some((r: any) => r.action === "agent.wake" && r.detail?.source === "mention")).toBe(true);
    // Stopped, a mention is refused with a reason (and nothing is queued).
    must(await m("agents:setEnabled", { agentId: M.agentId, enabled: false }, "admin"));
    expect((await m("chat:send", { threadId: t, text: "مرة أخرى MENTIONMARK-2", people: [M.userId] }, "mem")).ok).toBe(false);
    // A reader agent isn't handed messages to work on.
    must(await m("agents:setEnabled", { agentId: M.agentId, enabled: true }, "admin"));
    must(await m("spaces:setMemberRole", { spaceId: f.spaces.S_plain, userId: M.userId, role: "reader" }, "mgr"));
    expect((await m("chat:send", { threadId: t, text: "مرة ثالثة MENTIONMARK-3", people: [M.userId] }, "mem")).ok).toBe(false);
  }, 40_000);
});
