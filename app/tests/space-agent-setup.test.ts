// «وكيل لهذه المساحة» (onebase/spaceAgent.ts): one sentence in a space's «المشغّلات» drafts an agent
// and its trigger; one mutation makes the agent (admin only) or reuses one of the space's, adds it to
// the space, and makes the trigger — all or nothing, each part audited as its own path does. A file
// added afterwards wakes the agent like any trigger (triggers.test.ts).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { chatRequestsWith, systemOf } from "./agents-helpers";

let ai: FakeAI;
let s: Server;
let f: Fixture;
let SP: string; // S_plain: managed by mgr; mem member; rdr reader
const tok = (a: string) => (f.tokens as any)[a] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));
const draft = (text: string, who = "admin") => s.call("action", "spaceAgent:draft", { spaceId: SP, text }, tok(who));

async function until<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 25_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(80);
  }
  throw new Error("timeout: " + what);
}

const auditOf = async (userId: string) => must(await q("audit:list", { userId, limit: 500 }, "admin")) as any[];
const members = async () => must(await q("spaces:members", { spaceId: SP }, "mgr")) as any[];
const agentRow = async (userId: string) => (must(await q("agents:list", {}, "admin")) as any[]).find((a) => a.member?.userId === userId);

beforeAll(async () => {
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
  SP = f.spaces.S_plain;
  must(await m("lists:create", { spaceId: SP, title: "طلبات الشراء", columns: [{ name: "الحالة", type: "select", options: ["جديد", "مكتمل"] }, { name: "البند", type: "text" }] }, "mgr"));
}, 90_000);

afterAll(async () => {
  await s?.stop();
  ai?.stop();
});

describe("the draft", () => {
  test("one sentence → an agent and a trigger, checked against the space's real lists and events", async () => {
    const d = must(await draft("حين يُضاف ملف لخّصه واستخرج المهام"));
    expect(d.agentUserId).toBeNull();
    expect(d.agent.name).toBe("ملخّص الملفات");
    expect(d.agent.description).toContain("SETUPDRAFT-1");
    expect(d.agent.instructions).toContain("SETUPAGENT-1");
    expect(d.trigger).toMatchObject({ event: "file.added", listId: null, column: null, value: null });
    expect(d.trigger.prompt).toContain("SETUPPROMPT-1");
    expect(d.dropped).toBe(false);
    // The model was given the person's sentence, the space's lists with their columns, and the events.
    const req = ai.requests.findLast((r) => JSON.stringify(r.body.response_format ?? {}).includes('"reuse"'));
    const user = req.body.messages.at(-1).content as string;
    expect(user).toContain("حين يُضاف ملف لخّصه");
    expect(user).toContain("«طلبات الشراء»");
    expect(user).toContain("row.changed");

    // A list and column of the space: resolved to their ids; the value is one of the column's options.
    const lists = must(await q("triggers:options", { spaceId: SP }, "admin")).lists as any[];
    const L = lists.find((l) => l.title === "طلبات الشراء");
    const r = must(await draft("ROW-CHANGED حين يكتمل طلب أبلغ المسؤول"));
    expect(r.trigger).toMatchObject({ event: "row.changed", listId: L._id, column: L.columns.find((c: any) => c.name === "الحالة").key, value: "مكتمل" });
    expect(r.dropped).toBe(false);

    // A list the space doesn't have: dropped, and said so.
    const g = must(await draft("GHOST-LIST حين يتغيّر صف"));
    expect(g.trigger).toMatchObject({ event: "row.changed", listId: null, column: null, value: null });
    expect(g.dropped).toBe(true);

    // An event that doesn't exist: an error the screen can show.
    const bad = await draft("BAD-EVENT حين يُحذف صف");
    expect(bad.ok).toBe(false);
    expect((bad as any).error).toContain("لم يتضح متى يبدأ العمل");

    // Nothing to draft from; and only the space's manager or the admin may draft.
    expect((await draft("   ")).ok).toBe(false);
    for (const who of ["mem", "rdr", "out"]) expect([who, (await draft("حين يُضاف ملف", who)).ok]).toEqual([who, false]);
    expect(must(await draft("حين يُضاف ملف", "mgr")).trigger.event).toBe("file.added");
  }, 60_000);
});

describe("creating it all at once", () => {
  let agentUserId: string;

  test("the admin: a new agent, published, a member of the workspace and the space; the trigger; every part audited", async () => {
    const r = must(
      await m(
        "spaceAgent:create",
        {
          spaceId: SP,
          agent: { name: "ملخّص الملفات", description: "حين يُضاف ملف", instructions: "أنت تلخّص كل ملف جديد. SETUPAGENT-2" },
          event: "file.added",
          prompt: "لخّص الملف الجديد واستخرج منه المهام",
        },
        "admin",
      ),
    );
    expect(r).toMatchObject({ made: true, joined: true, agentName: "ملخّص الملفات", secret: null, responsible: { me: true } });
    const row = await until(async () => (must(await q("agents:list", {}, "admin")) as any[]).find((a) => a.live?.name === "ملخّص الملفات" && a.member), "the agent");
    agentUserId = row.member.userId;
    expect(row.version).toBe(1);
    expect(row.member.responsibleId).toBe(f.ids.admin);
    expect((await members()).find((x) => x.userId === agentUserId)).toMatchObject({ role: "member", agent: true });
    const trig = (must(await q("triggers:forSpace", { spaceId: SP }, "mgr")) as any[]).find((t) => t._id === r.triggerId);
    expect(trig).toMatchObject({ event: "file.added", agentUserId, enabled: true, prompt: "لخّص الملف الجديد واستخرج منه المهام" });
    const actions = (await auditOf(f.ids.admin)).map((x) => `${x.action}:${x.resourceId}`);
    expect(actions).toContain(`agent.create:${row._id}`);
    expect(actions).toContain(`agent.member:${row._id}`);
    expect(actions).toContain(`member.add:${agentUserId}`);
    expect(actions).toContain(`trigger.create:${r.triggerId}`);
  }, 60_000);

  test("all or nothing: a bad part leaves no agent behind", async () => {
    const before = (must(await q("agents:list", {}, "admin")) as any[]).length;
    const r = await m("spaceAgent:create", { spaceId: SP, agent: { name: "وكيل لن يبقى", description: "", instructions: "x" }, event: "row.added", listId: "nolist", prompt: "x" }, "admin");
    expect(r.ok).toBe(false);
    expect((must(await q("agents:list", {}, "admin")) as any[]).length).toBe(before);
  }, 30_000);

  test("a manager who isn't the admin: a new agent is refused; reusing the space's agent works", async () => {
    const before = (must(await q("agents:list", {}, "admin")) as any[]).length;
    const refused = await m("spaceAgent:create", { spaceId: SP, agent: { name: "وكيل المدير", description: "", instructions: "x" }, event: "file.added", prompt: "x" }, "mgr");
    expect(refused.ok).toBe(false);
    expect((refused as any).error).toContain("مدير النظام وحده ينشئ وكيلاً جديداً");
    expect((must(await q("agents:list", {}, "admin")) as any[]).length).toBe(before);
    expect(must(await q("triggers:options", { spaceId: SP }, "mgr")).canMakeAgent).toBe(false);
    expect(must(await q("triggers:options", { spaceId: SP }, "admin")).canMakeAgent).toBe(true);

    // The draft offers the space's agent for reuse.
    expect(must(await draft("REUSE-AGENT حين يُضاف صف راجعه", "mgr")).agentUserId).toBe(agentUserId);
    const r = must(await m("spaceAgent:create", { spaceId: SP, agentUserId, event: "row.added", prompt: "راجع الصف الجديد" }, "mgr"));
    expect(r).toMatchObject({ made: false, joined: false, responsible: { me: false } });
    expect((await auditOf(f.ids.mgr)).map((x) => `${x.action}:${x.resourceId}`)).toContain(`trigger.create:${r.triggerId}`);
    // A person, or an agent not in the space, can't be reused.
    expect((await m("spaceAgent:create", { spaceId: SP, agentUserId: f.ids.mem, event: "row.added", prompt: "x" }, "mgr")).ok).toBe(false);
    // Not a manager of the space: nothing.
    for (const who of ["mem", "rdr", "out"]) expect([who, (await m("spaceAgent:create", { spaceId: SP, agentUserId, event: "row.added", prompt: "x" }, who)).ok]).toEqual([who, false]);
  }, 60_000);

  test("a file added afterwards wakes the agent on it", async () => {
    const storageId = await s.upload(tok("mem"), "محتوى الملف");
    const fileId = must(await m("files:create", { storageId, name: "محضر-SETUPFILE-1.txt", spaceId: SP }, "mem"));
    await until(async () => chatRequestsWith(ai, "SETUPFILE-1").find((r) => systemOf(r).includes("SETUPAGENT-2")), "the agent's turn on the file");
    const fired = await until(async () => (await auditOf(agentUserId)).find((x) => x.action === "trigger.fire"), "trigger.fire");
    const task = must(await q("tasks:get", { taskId: fired.detail.taskId }, "mgr"));
    expect(task.links.map((l: any) => l.id)).toContain(fileId);
    expect(task.assigneeIds).toEqual([agentUserId]);
    expect(await agentRow(agentUserId)).toBeTruthy();
  }, 60_000);
});
