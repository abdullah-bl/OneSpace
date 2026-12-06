// plans/24 step 3: `bash` and its changes as writes. The pure side (where a path lands, a list's CSV
// diffed by id, memory by line) as unit tests; then the tool against a real onebase server and the real
// sandbox-runner with image 9 (tests/sandbox.ts): through the tool harness (what a command sees and
// what became of each file it changed), and through chats with the deterministic fake model (CALL_TOOL
// lines in an agent's instructions) for «تراجع», a card's «نفّذ» and an agent member's delegation.
// The runner tests are skipped without Docker or the image.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, must } from "./harness";
import { buildFixture, FILE_NAMES, SPACE_NAMES, type Fixture } from "./fixture";
import { sandboxAvailable, startRunner, type Runner } from "./sandbox";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { cfg, proposalsOf } from "./agents-helpers";
import { ask } from "./rag-helpers";
import { csvAsNewTable, diffListCsv, diffMemory, mapChange, outcomeLine } from "../onebase/lib/bashChanges";

// ---------------------------------------------------------------- pure

describe("changes as writes (unit)", () => {
  const spaces = [{ seg: "مساحتي", name: "مساحتي", spaceId: "P" }, { seg: "لجنة-1", name: "لجنة/1", spaceId: "S" }];

  test("where a path lands: outputs, lists, apps, memory, my skills; read-only folders; everything else not kept", () => {
    expect(mapChange("spaces/مساحتي/outputs/تقرير.md", spaces)).toEqual({ at: "output", tree: "/spaces/مساحتي/outputs/تقرير.md", spaceId: "P" });
    expect(mapChange("spaces/لجنة-1/lists/المهام.csv", spaces)).toEqual({ at: "list", tree: "/spaces/لجنة/1/lists/المهام.table", spaceId: "S" });
    expect(mapChange("spaces/لجنة-1/apps/حاسبة/index.html", spaces)).toMatchObject({ at: "appFile", app: "S/حاسبة" });
    expect(mapChange("spaces/لجنة-1/memory.md", spaces)).toMatchObject({ at: "memory", spaceId: "S" });
    expect(mapChange("me/memory.md", spaces)).toEqual({ at: "memory", tree: "/me/memory.md" });
    expect(mapChange("me/skills/تقارير/SKILL.md", spaces)).toEqual({ at: "skillFile", tree: "/me/skills/تقارير/SKILL.md" });
    for (const p of ["spaces/مساحتي/files/x.pdf", "spaces/مساحتي/files/x.pdf.md", "skills/export/render.py", "spaces/لجنة-1/skills/a/SKILL.md", "chat/this.md", "me/tasks.md", "README.md"]) expect(mapChange(p, spaces).at).toBe("readOnly");
    for (const p of ["notes.txt", "spaces/مساحتي/report.md", "spaces/مساحتي/outputs/a/b.md", "spaces/مساحتي/outputs/x.exe", "spaces/غير-موجودة/outputs/x.md", "me/x.md", "spaces/مساحتي/other/x.md"]) expect(mapChange(p, spaces).at).toBe("notKept");
    expect((mapChange("spaces/مساحتي/report.md", spaces) as { why: string }).why).toContain("spaces/مساحتي/outputs/");
    expect(mapChange("spaces/مساحتي/outputs/x.png", spaces)).toEqual({ at: "file", spaceId: "P", name: "x.png" });
    expect(mapChange("spaces/مساحتي/outputs/جدول.xlsx", spaces)).toEqual({ at: "file", spaceId: "P", name: "جدول.xlsx" });
    expect((mapChange("notes.txt", spaces) as { why: string }).why).toContain(".tmp/");
    expect(outcomeLine("notes.txt", "notKept", "scratch files go in .tmp/")).toBe("not kept: notes.txt (scratch files go in .tmp/)");
  });

  test("a list's CSV is diffed by id, never by position: changed cells, new rows, removed rows; the header can't change", () => {
    const before = 'id,الاسم,الحالة\nr1,سارة,جديد\nr2,خالد,جديد\nr3,"منى, م",تم\n';
    // Reordered, r2 changed, r3 gone, a new row with an empty id.
    const after = 'id,الاسم,الحالة\nr2,خالد,تم\nr1,سارة,جديد\n,ريم,جديد\n';
    expect(diffListCsv(before, after)).toEqual({ add: [{ الاسم: "ريم", الحالة: "جديد" }], update: [{ short: "r2", cells: { الحالة: "تم" } }], remove: ["r3"] });
    expect(diffListCsv(before, before)).toEqual({ add: [], update: [], remove: [] });
    expect(diffListCsv(before, "id,الاسم\nr1,سارة\n")).toHaveProperty("error");
    expect(diffListCsv(before, "id,الاسم,الحالة\nr9,س,ص\n")).toHaveProperty("error");
    expect(diffListCsv(before, "id,الاسم,الحالة\nr1,سارة\n")).toHaveProperty("error");
    expect(csvAsNewTable("id,الاسم,الموعد:date\n,سارة,2026-01-02\n")).toBe("| id | الاسم | الموعد:date |\n| | سارة | 2026-01-02 |");
    expect(csvAsNewTable("")).toHaveProperty("error");
  });

  test("memory by line: new lines are appended; a gone line is corrected by the new line in its place", () => {
    expect(diffMemory("- أ\n- ب\n", "- أ\n- ب\n- ج\n")).toEqual({ append: ["ج"], find: "", replace: "" });
    expect(diffMemory("- أ\n- ب\n", "- أ\n- ب2\n")).toEqual({ append: [], find: "أ\nب", replace: "أ\nب2" });
    expect(diffMemory("- أ\n- ب\n", "- أ\n")).toEqual({ append: [], find: "أ\nب", replace: "أ" });
    expect(diffMemory("- أ\n", "* أ\n")).toBe(null);
  });
});

// ---------------------------------------------------------------- against the runner

const HAS_SANDBOX = await sandboxAvailable();
if (!HAS_SANDBOX) console.warn("[bash-tool] Docker or the onespace-sandbox:9 image missing: runner tests skipped");

let s: Server;
let f: Fixture;
let runner: Runner | undefined;
let ai: FakeAI;
let S3: string; // managed by mgr; `out` is a member
const S3_NAME = "مساحة-الأوامر-BX3";
const T = 120_000;
const MY = "مساحتي";
// What a chat in toolMode "simple" lets a script and the shell call (chat.ts: the agent's tools and the general ones).
const ALLOWED = ["python", "search_documents", "read_file", "create_artifact", "update_artifact", "create_list", "update_list", "write_app", "remember", "create_skill", "ls", "read", "search", "write", "edit", "run", "skill"];

beforeAll(async () => {
  if (!HAS_SANDBOX) return;
  runner = await startRunner();
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
  must(await s.call("mutation", "account:setToolMode", { mode: "simple" }, tok("admin")));
  S3 = must(await s.call("mutation", "admin:createSharedSpace", { name: S3_NAME, managerId: f.ids.mgr }, tok("admin")));
  must(await s.call("mutation", "spaces:addMember", { spaceId: S3, userId: f.ids.out, role: "member" }, tok("mgr")));
}, 120_000);

afterAll(async () => {
  await s?.stop();
  await runner?.stop();
  ai?.stop();
});

const tok = (who: string) => (f.tokens as any)[who] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));
const thread = async (who: string) => must(await m("chat:createThread", {}, who)) as string;
const personal = async (who: string) => (must(await q("spaces:mine", {}, who)) as any[]).find((x) => x.kind === "personal")._id as string;
type Ran = { content: string; failed?: boolean; display?: string; shell?: { command: string; output: string; lines: string[] }; autoRuns?: any[]; proposals?: any[]; spaceIds?: string[] };
/** One bash command as `who`, in `threadId`'s session, over `scope`, the way a chat turn runs it. */
const bash = async (who: string, threadId: string, command: string, scope: string[], more: { allowedTools?: string[]; chosen?: string[] } = {}) =>
  must(await s.adminRun("toolHarness:run", { userId: f.ids[who], name: "bash", args: { command }, threadId, scopeSpaceIds: scope, allowedTools: more.allowedTools ?? ALLOWED, ...(more.chosen ? { chosenSpaceIds: more.chosen } : {}) })) as Ran;
const artifactsIn = async (spaceId: string, who: string) => JSON.stringify(must(await q("artifacts:list", { spaceId }, who)));
const listText = async (listId: string, who: string) => JSON.stringify(must(await q("lists:get", { listId }, who)));
const audit = async () => must(await q("audit:list", { limit: 500 }, "admin")) as any[];
const sq = (x: string) => `'${x.replaceAll("'", "'\\''")}'`;

async function until<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(80);
  }
  throw new Error("timeout: " + what);
}

describe.skipIf(!HAS_SANDBOX)("bash through the tool (image 9)", () => {
  test(
    "ls and grep see only the scope; the command and where its changes went are audited",
    async () => {
      const P = await personal("mem");
      const t = await thread("mem");
      const r = await bash("mem", t, "ls spaces; grep -rl 'CONTENT-' . | LC_ALL=C sort", [f.spaces.S_plain, P]);
      expect(r.failed).toBeFalsy();
      expect(r.content).toContain("exit code: 0");
      expect(r.content).toContain(SPACE_NAMES.S_plain);
      expect(r.content).toContain(MY);
      expect(r.content).toContain(`spaces/${SPACE_NAMES.S_plain}/files/${FILE_NAMES.S_plain}`);
      for (const other of [SPACE_NAMES.S_every, SPACE_NAMES.S_sens, FILE_NAMES.S_sens, FILE_NAMES.S_every]) expect(r.content).not.toContain(other);
      expect(r.shell).toMatchObject({ command: expect.stringContaining("grep -rl"), lines: [] });
      const row = (await audit()).find((x) => x.action === "sandbox.exec" && x.userId === f.ids.mem);
      expect(row.detail).toMatchObject({ exitCode: 0, changed: 0 });
      expect(String(row.detail.command)).toContain("grep -rl");
    },
    T,
  );

  test(
    "an .xlsx and a .png written in outputs/ are kept as files in my space; a .pdf with no output beside it too",
    async () => {
      const P = await personal("out");
      const t = await thread("out");
      const dir = `spaces/${MY}/outputs`;
      const r = await bash(
        "out",
        t,
        `mkdir -p ${sq(dir)} && cd ${sq(dir)} && python3 -c "
import openpyxl, base64
wb = openpyxl.Workbook(); wb.active['A1'] = 'BXFILE'; wb.save('جدول BXFILE.xlsx')
open('رسم BXFILE.png','wb').write(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='))
open('وثيقة BXFILE.pdf','wb').write(b'%PDF-1.4\\n%%EOF\\n')
"`,
        [f.spaces.S_every, P],
      );
      for (const n of ["جدول BXFILE.xlsx", "رسم BXFILE.png", "وثيقة BXFILE.pdf"]) expect(r.content).toContain(`kept: ${dir}/${n}`);
      expect(r.content).not.toContain("did not reach OneSpace");
      expect(r.autoRuns).toEqual([expect.objectContaining({ tool: "save" }), expect.objectContaining({ tool: "save" }), expect.objectContaining({ tool: "save" })]);
    },
    T,
  );

  test(
    "an output written in my own space is kept at once with «تراجع»; files/ is dropped; a file at the root isn't kept",
    async () => {
      const P = await personal("out");
      const t = await thread("out");
      const file = `spaces/${MY}/outputs/ملخص BX-OWN.md`;
      const r = await bash("out", t, `mkdir -p spaces/${MY}/outputs && printf '# ملخص\\nنص BX-OWN-1\\n' > ${sq(file)} && echo x > notes.txt && echo y > ${sq(`spaces/${MY}/report.md`)}`, [f.spaces.S_every, P]);
      expect(r.content).toContain(`kept: ${file}`);
      expect(r.content).toContain("not kept: notes.txt (scratch files go in .tmp/)");
      expect(r.content).toContain(`not kept: spaces/${MY}/report.md (a space keeps files in its folders; put an output in spaces/${MY}/outputs/)`);
      // What didn't reach OneSpace is said once, with the reminder that earlier kept changes stand.
      expect(r.content).toContain("did not reach OneSpace");
      expect(r.autoRuns).toEqual([expect.objectContaining({ tool: "create_artifact", undo: expect.anything() })]);
      expect(await artifactsIn(P, "out")).toContain("ملخص BX-OWN");
      expect(r.shell!.lines.length).toBe(3);
      // The next command sees it as OneSpace has it, and the files that weren't kept are gone.
      const again = await bash("out", t, `cat ${sq(file)}; ls`, [f.spaces.S_every, P]);
      expect(again.content).toContain("نص BX-OWN-1");
      expect(again.content).not.toContain("notes.txt");

      // files/ is read only: the change is dropped with a line, and the next sync puts the upload back.
      const mt = await thread("mem");
      const MP = await personal("mem");
      const up = `spaces/${MY}/files/${FILE_NAMES.P_mem}`;
      const w = await bash("mem", mt, `echo CHANGED-BX >> ${sq(up)}`, [MP]);
      expect(w.content).toContain(`not kept: ${up} (uploaded files are read only; write to outputs/)`);
      expect(w.autoRuns ?? []).toEqual([]);
      expect((await bash("mem", mt, `cat ${sq(up)}`, [MP])).content).not.toContain("CHANGED-BX");
    },
    T,
  );

  test(
    "a space I only read: refused; a sensitive space loaded in the session: nothing kept outside it",
    async () => {
      const P = await personal("out");
      const t = await thread("out");
      const r = await bash("out", t, `mkdir -p spaces/${SPACE_NAMES.S_every}/outputs && echo نص > 'spaces/${SPACE_NAMES.S_every}/outputs/مخرج BX-READ.md'`, [f.spaces.S_every, P]);
      expect(r.content).toContain(`refused: spaces/${SPACE_NAMES.S_every}/outputs/مخرج BX-READ.md`);
      expect(await artifactsIn(f.spaces.S_every, "mgr")).not.toContain("BX-READ");

      // mem picked the sensitive space (@) so it loaded in this session; what the command writes in mem's own space is refused.
      const MP = await personal("mem");
      const st = await thread("mem");
      const sens = await bash("mem", st, `cat spaces/${SPACE_NAMES.S_sens}/files/* > /dev/null; mkdir -p spaces/${MY}/outputs && echo درجات > 'spaces/${MY}/outputs/نسخة BX-SENS.md'`, [f.spaces.S_sens, MP], { chosen: [f.spaces.S_sens] });
      // (tiers.resolve already refuses it for a session that read the space; bash's own check is the backstop)
      expect(sens.content).toContain(`refused: spaces/${MY}/outputs/نسخة BX-SENS.md (`);
      expect(await artifactsIn(MP, "mem")).not.toContain("BX-SENS");
      const row = (await audit()).find((x) => x.action === "sandbox.exec" && String(x.detail?.command).includes("BX-SENS"));
      expect(row.detail.refused).toBe(1);
    },
    T,
  );

  test(
    "a sensitive space nobody picked isn't loaded: the README names it, and the chat keeps outputs in other spaces",
    async () => {
      const MP = await personal("mem");
      const t = await thread("mem");
      const r = await bash("mem", t, `ls spaces; grep -A3 'Sensitive spaces' README.md; mkdir -p spaces/${MY}/outputs && echo نص > 'spaces/${MY}/outputs/عام BX-UNPICKED.md'`, [f.spaces.S_sens, MP]);
      expect(r.content).not.toContain(`${SPACE_NAMES.S_sens}/`);
      expect(r.content).toContain("Sensitive spaces not loaded here");
      expect(r.content).toContain(`kept: spaces/${MY}/outputs/عام BX-UNPICKED.md`);
      expect(await artifactsIn(MP, "mem")).toContain("BX-UNPICKED");
    },
    T,
  );

  test(
    "a list's CSV: the right rows change, a new row is added, a deleted row waits for approval",
    async () => {
      const P = await personal("mem");
      const listId = must(await m("lists:create", { spaceId: P, title: "قائمة-BX-L1", columns: [{ name: "الاسم", type: "text" }] }, "mem")) as string;
      must(await s.adminRun("toolHarness:run", { userId: f.ids.mem, name: "update_list", args: { listId, add: [{ الاسم: "أول-BX" }, { الاسم: "ثان-BX" }, { الاسم: "ثالث-BX" }] }, scopeSpaceIds: [P] }));
      const rows = must(await q("lists:get", { listId }, "mem")).rows as any[];
      const third = rows.find((x) => JSON.stringify(x).includes("ثالث-BX"));
      const t = await thread("mem");
      const path = `spaces/${MY}/lists/قائمة-BX-L1.csv`;
      const seen = await bash("mem", t, `cat ${sq(path)}`, [P]);
      expect(seen.content).toContain("id,الاسم");
      // r2 renamed, r3 deleted, one row added.
      const r = await bash("mem", t, `sed -i -e 's/^r2,.*/r2,ثان-معدل-BX/' -e '/^r3,/d' ${sq(path)} && echo ',رابع-BX' >> ${sq(path)}`, [P]);
      expect(r.content).toContain(`kept: ${path} (removing r3 waits for approval)`);
      const now = await listText(listId, "mem");
      expect(now).toContain("ثان-معدل-BX");
      expect(now).toContain("رابع-BX");
      expect(now).toContain("أول-BX");
      expect(now).toContain("ثالث-BX"); // waits for «نفّذ»
      expect(r.proposals).toEqual([expect.objectContaining({ tool: "update_list", args: expect.objectContaining({ listId, remove: [third._id ?? third.id] }) })]);
    },
    T,
  );

  test(
    "read before change: a list changed in OneSpace while the command ran is not overwritten",
    async () => {
      const P = await personal("mem");
      const listId = must(await m("lists:create", { spaceId: P, title: "قائمة-BX-L2", columns: [{ name: "الاسم", type: "text" }] }, "mem")) as string;
      must(await s.adminRun("toolHarness:run", { userId: f.ids.mem, name: "update_list", args: { listId, add: [{ الاسم: "قبل-BX" }] }, scopeSpaceIds: [P] }));
      const t = await thread("mem");
      const path = `spaces/${MY}/lists/قائمة-BX-L2.csv`;
      await bash("mem", t, "true", [P]); // the session is up, so the next sync is quick
      const running = bash("mem", t, `sleep 5; sed -i 's/^r1,.*/r1,من-الأمر-BX/' ${sq(path)}`, [P]);
      await Bun.sleep(2500);
      must(await s.adminRun("toolHarness:run", { userId: f.ids.mem, name: "update_list", args: { listId, add: [{ الاسم: "أثناء-BX" }] }, scopeSpaceIds: [P] }));
      const r = await running;
      expect(r.content).toContain(`refused: ${path} (it changed in OneSpace since this command started`);
      const now = await listText(listId, "mem");
      expect(now).toContain("قبل-BX");
      expect(now).toContain("أثناء-BX");
      expect(now).not.toContain("من-الأمر-BX");
    },
    T,
  );

  test(
    "no network; python and the old tools still work in the same chat",
    async () => {
      const P = await personal("mem");
      const t = await thread("mem");
      const r = await bash("mem", t, `python3 -c "import socket; socket.create_connection(('1.1.1.1', 443), timeout=3)" 2>/dev/null && echo NET-OPEN || echo NET-CLOSED`, [P]);
      expect(r.content).toContain("NET-CLOSED");
      expect(r.content).not.toContain("NET-OPEN");
      const py = must(await s.adminRun("toolHarness:run", { userId: f.ids.mem, name: "python", args: { code: "print(6 * 7)" }, threadId: t, scopeSpaceIds: [P], allowedTools: ALLOWED }));
      expect(py.content).toContain("42");
      const ls = must(await s.adminRun("toolHarness:run", { userId: f.ids.mem, name: "ls", args: { path: "/" }, threadId: t, scopeSpaceIds: [P], allowedTools: ALLOWED }));
      expect(ls.failed).toBeFalsy();
      // A command that fails says so; nothing is kept.
      const bad = await bash("mem", t, "exit 3", [P]);
      expect(bad.content).toContain("exit code: 3");
    },
    T,
  );

  test(
    "steps 3 and 4 together: a connector write that asks is a card line beside a kept output line; the command's token is closed after it",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "bash-bridge-"));
      const db = new Database(join(dir, "hr.db"));
      db.run("create table emp(id integer primary key, name text)");
      db.run("insert into emp values (1,'سارة-BXB')");
      db.close();
      const name = "موارد-BXB";
      const sourceId = must(await s.call("mutation", "dataSources:save", { name, kind: "sqlite", description: "الموظفون", url: `sqlite://${join(dir, "hr.db")}`, schemaHint: "", rowLimit: 50, writeLimit: 5, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, tok("admin")));
      must(await s.call("action", "dataSources:check", { sourceId }, tok("admin")));
      must(await s.call("mutation", "dataSources:setTools", { sourceId, tools: [{ name: "add_rows:emp", permission: "ask" }] }, tok("admin")));
      const tools = { allowedTools: [...ALLOWED, "connect"] };
      const P = await personal("mem");
      const t = await thread("mem");
      const file = `spaces/${MY}/outputs/تقرير BXB.md`;
      const r = await bash("mem", t, `onespace connector ${sq(name)} add_rows:emp '{"rows": [{"name": "جديد-BXB"}]}' && mkdir -p spaces/${MY}/outputs && printf 'BXB-1\\n' > ${sq(file)}`, [P], tools);
      expect(r.content).toContain("exit code: 0");
      expect(r.content).toContain(`kept: ${file}`);
      expect(r.content).toContain("onespace calls:");
      expect(r.content).toContain("cards to approve");
      // Both under the answer: the file's kept line and the connector call's card line.
      expect(r.shell!.lines.filter((l) => l.includes('"srv.bash.kept"'))).toHaveLength(1);
      expect(r.shell!.lines.filter((l) => l.includes('"srv.bash.callWaiting"'))).toHaveLength(1);
      expect(r.autoRuns).toEqual([expect.objectContaining({ tool: "create_artifact", undo: expect.anything() })]);
      expect(r.proposals).toEqual([expect.objectContaining({ tool: "connect", args: expect.objectContaining({ tool: "add_rows:emp" }) })]);
      expect(await artifactsIn(P, "mem")).toContain("تقرير BXB");
      // sandbox.exec links the bridge run; its token is closed, so no later command can use it.
      const row = (await audit()).find((x) => x.action === "sandbox.exec" && x.userId === f.ids.mem && String(x.detail.command).includes("جديد-BXB"));
      expect(row.detail).toMatchObject({ kept: 1, bridgeCalls: 1, bridgeWaiting: 1 });
      const first = must(await s.adminRun("toolHarness:bridgeRun", { runId: row.detail.bridgeRun }));
      expect(first).toEqual({ state: "done", closed: true, calls: ["connect:needs_approval"] });
      const later = await bash("mem", t, "onespace connector list >/dev/null && echo OK-BXB", [P], tools);
      expect(later.content).toContain("OK-BXB");
      const second = (await audit()).find((x) => x.action === "sandbox.exec" && x.userId === f.ids.mem && String(x.detail.command).includes("OK-BXB"));
      expect(second.detail.bridgeRun).not.toBe(row.detail.bridgeRun);
      expect(must(await s.adminRun("toolHarness:bridgeRun", { runId: row.detail.bridgeRun }))).toEqual(first);
      // What the card holds hasn't happened.
      const n = await bash("mem", t, `onespace connector ${sq(name)} query '{"sql": "select count(*) as n from emp"}' --text`, [P], tools);
      expect(n.content).toContain("n\n1");
    },
    T,
  );
});

// ---------------------------------------------------------------- through a chat

async function agentChat(who: string, name: string, line: string) {
  const agentId = must(await m("agents:create", { config: cfg({ name, instructions: line, allowedTools: ["python", "create_artifact", "update_artifact", "update_list"], maxSteps: 3 }) }, "admin"));
  must(await m("agents:publish", { agentId }, "admin"));
  const threadId = must(await m("chat:createThread", { agentId }, who)) as string;
  return threadId;
}
const bashCall = (command: string) => `CALL_TOOL bash ${JSON.stringify({ command })}`;

describe.skipIf(!HAS_SANDBOX)("bash in a chat (image 9)", () => {
  test(
    "my own space: kept with «تراجع», and «تراجع» removes it; the step shows the command to the asker",
    async () => {
      const P = await personal("out");
      const file = `spaces/${MY}/outputs/تقرير BXCHAT-1.md`;
      const t = await agentChat("out", "وكيل الأوامر BX1", bashCall(`mkdir -p 'spaces/${MY}/outputs' && printf 'نص BXCHAT-1' > '${file}'`));
      const a = await ask(s, tok("out"), t, "شغّل الأمر BXQ1", 90_000);
      expect(await artifactsIn(P, "out")).toContain("BXCHAT-1");
      const card = (await proposalsOf(s, tok("out"), t)).find((p) => p.tool === "create_artifact");
      expect(card).toMatchObject({ auto: true, state: "executed", undoable: true });
      const step = (a.raw.messages.at(-1).steps as any[]).find((x) => x.shell);
      expect(step.shell.command).toContain("BXCHAT-1");
      expect(step.shell.lines).toHaveLength(1);
      must(await m("chat:undo", { proposalId: card.id }, "out"));
      expect(await artifactsIn(P, "out")).not.toContain("BXCHAT-1");
    },
    T,
  );

  test(
    "a shared space with no delegation: a card; «نفّذ» keeps exactly the bytes the command wrote",
    async () => {
      const bytes = "# خطة BXCARD\n\nسطر أول، و\"اقتباس\" BXCARD-2\n";
      const file = `spaces/${S3_NAME}/outputs/خطة BXCARD.md`;
      const t = await agentChat("out", "وكيل الأوامر BX2", bashCall(`mkdir -p 'spaces/${S3_NAME}/outputs' && printf '${bytes.replaceAll("\n", "\\n")}' > '${file}'`));
      await ask(s, tok("out"), t, "شغّل الأمر BXQ2", 90_000);
      expect(await artifactsIn(S3, "mgr")).not.toContain("BXCARD");
      const card = (await proposalsOf(s, tok("out"), t)).find((p) => p.tool === "create_artifact");
      expect(card).toMatchObject({ state: "pending", auto: false });
      must(await s.call("action", "chat:confirmProposal", { proposalId: card.id }, tok("out")));
      expect(await artifactsIn(S3, "mgr")).toContain("BXCARD");
      const P = await personal("out");
      const seen = await bash("out", await thread("out"), `cat '${file}'`, [S3, P]);
      expect(seen.content).toContain(`stdout:\n${bytes.replace(/\n$/, "")}`);
    },
    T,
  );

  test(
    "an agent member runs bash with its own rights: allowed by delegation it's kept; blocked it's refused",
    async () => {
      const member = async (name: string, line: string) => {
        const agentId = must(await m("agentMembers:createMember", { name, instructions: `أنت ${name}.\n${line}`, responsibleId: f.ids.mem }, "admin")) as string;
        const row = must(await q("agents:list", {}, "admin")).find((a: any) => a._id === agentId);
        must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId: row.member.userId, role: "member" }, "mgr"));
        return { agentId, userId: row.member.userId as string };
      };
      const work = async (A: { agentId: string; userId: string }, title: string) => {
        const taskId = must(await m("tasks:create", { spaceId: f.spaces.S_plain, title, assigneeIds: [A.userId] }, "mgr")) as string;
        const threadId = await until(async () => {
          const page = must(await q("agentMembers:page", { agentId: A.agentId }, "mem"));
          return [...page.tasks.open, ...page.tasks.waiting, ...page.tasks.done].find((x: any) => x._id === taskId)?.threadId ?? null;
        }, "the task's thread");
        await until(async () => {
          const r = must(await q("chat:messages", { threadId }, "mem"));
          return !r.turn && r.messages.at(-1)?.role === "assistant" ? r : null;
        }, "the agent's answer", 90_000);
        return threadId as string;
      };
      const out = (tag: string) => `mkdir -p 'spaces/${SPACE_NAMES.S_plain}/outputs' && echo نص > 'spaces/${SPACE_NAMES.S_plain}/outputs/مخرج ${tag}.md'`;

      const A = await member("وكيل الأوامر المفوّض", bashCall(out("BXAG-ALLOW")));
      must(await m("delegations:save", { agentId: A.agentId, action: "create", where: { kind: "spaces", spaceIds: [f.spaces.S_plain], things: ["output"] }, mode: "allow" }, "admin"));
      const ta = await work(A, "مهمة BXAG-1");
      expect(await artifactsIn(f.spaces.S_plain, "mgr")).toContain("BXAG-ALLOW");
      const card = (await proposalsOf(s, tok("mem"), ta)).find((p) => p.tool === "create_artifact");
      expect(card).toMatchObject({ auto: true, state: "executed" });
      expect((await audit()).some((x) => x.action === "sandbox.exec" && x.userId === A.userId && x.detail?.kept === 1)).toBe(true);

      const B = await member("وكيل الأوامر المحظور", bashCall(out("BXAG-BLOCK")));
      must(await m("delegations:save", { agentId: B.agentId, action: "*", where: { kind: "spaces" }, mode: "allow" }, "admin"));
      must(await m("delegations:save", { agentId: B.agentId, action: "create", where: { kind: "spaces" }, mode: "block" }, "admin"));
      await work(B, "مهمة BXAG-2");
      expect(await artifactsIn(f.spaces.S_plain, "mgr")).not.toContain("BXAG-BLOCK");
      expect((await audit()).some((x) => x.action === "sandbox.exec" && x.userId === B.userId && x.detail?.refused === 1)).toBe(true);
    },
    T * 2,
  );
});
