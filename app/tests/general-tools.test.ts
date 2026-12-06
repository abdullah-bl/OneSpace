// plans/20: a few general tools (ls, read, search, write, edit, run, skill, share) over one path tree.
// The pure side (paths, names, list text, the operation table and what delegation reads from it), the
// tools run directly as a user, and whole chat turns with toolMode "simple": a general call becomes the
// existing tool that does the work, so cards, «تراجع», refusals and delegation are that tool's. The model
// is the deterministic fake (CALL_TOOL lines in a space's or an agent's instructions).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must } from "./harness";
import { buildFixture, SPACE_NAMES, FILE_NAMES, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { chatRequestsWith, publishedAgent, systemOf } from "./agents-helpers";
import { diffList, kindOfPath, listText, matchName, parsePath, simpleTools, uniqueNames, opsOf, type ListRowText } from "../onebase/lib/paths";
import { stepsOf, decide, type Rule } from "../onebase/lib/delegationRules";
import { announcedTool } from "../onebase/chat";

let ai: FakeAI;
let s: Server;
let f: Fixture;
const tok = (a: string) => (f.tokens as any)[a] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));
const tool = (who: string, name: string, args: any, extra: Record<string, unknown> = {}) => s.adminRun("toolHarness:run", { userId: f.ids[who], name, args, ...extra });
const call = (name: string, args: unknown) => `CALL_TOOL ${name} ${JSON.stringify(args)}`;

async function until<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(50);
  }
  throw new Error("timeout: " + what);
}

beforeAll(async () => {
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
}, 120_000);

afterAll(async () => {
  await s?.stop();
  ai?.stop();
});

// ---------------------------------------------------------------- pure

describe("paths (unit)", () => {
  test("the kind comes from the folder and extension", () => {
    expect(kindOfPath("lists/حضور الدورة.table")).toBe("list");
    expect(kindOfPath("outputs/تقرير.md")).toBe("output");
    expect(kindOfPath("/spaces/التدريب/apps/اختبار/index.html")).toBe("appFile");
    expect(kindOfPath("/spaces/التدريب/apps/اختبار")).toBe("folder");
    expect(kindOfPath("/me/memory.md")).toBe("memory");
    expect(kindOfPath("/me/skills/letter/SKILL.md")).toBe("skillFile");
    expect(kindOfPath("/chat/this.md")).toBe("chat");
    expect(kindOfPath("/skills/export/render.py")).toBe("platformSkill");
    expect(kindOfPath("files/خطة.pdf")).toBe("file");
    expect(kindOfPath("nowhere/x")).toBe(null);
    expect(parsePath("lists/x.table").scope).toEqual({ at: "space", space: null });
    expect(parsePath("/spaces/المالية/lists/x.table").scope).toEqual({ at: "space", space: "المالية" });
  });

  test("names: exact, then folded (hamza, ة/ه, missing extension), then one near name; never two", () => {
    const names = ["متابعة الدورات.table", "الإجازات.table", "حضور الدورة.table", "حضور الدوره (2).table"];
    const id = (x: string) => x;
    expect(matchName("متابعة الدورات.table", names, id)).toEqual({ hit: "متابعة الدورات.table" });
    expect(matchName("الاجازات", names, id)).toEqual({ hit: "الإجازات.table" });
    expect(matchName("متابعه الدورات", names, id)).toEqual({ hit: "متابعة الدورات.table" });
    expect(matchName("متابعة الدورت", names, id)).toEqual({ hit: "متابعة الدورات.table" });
    expect("none" in matchName("شيء آخر تماماً", names, id)).toBe(true);
    const twins = uniqueNames([{ n: "تقرير" }, { n: "تقرير" }, { n: "أ/ب" }], (x) => x.n);
    expect([...twins.values()]).toEqual(["تقرير", "تقرير (2)", "أ-ب"]);
  });

  test("a list as text: rows by id only; untouched lines stay; only changed cells are sent", () => {
    const cols = [
      { key: "a", name: "الاسم", type: "text" },
      { key: "b", name: "الحالة", type: "status", options: ["لم تبدأ", "منجزة"] },
      { key: "c", name: "تم", type: "check" },
    ];
    const rows: ListRowText[] = [
      { id: "ID1", short: "r1", cells: ["منى", "لم تبدأ", "✗"] },
      { id: "ID2", short: "r2", cells: ["سالم / خالد", "منجزة", "✓"] },
    ];
    const text = listText(cols, rows);
    expect(text.split("\n")[0]).toBe("| id | الاسم:text | الحالة:status(لم تبدأ,منجزة) | تم:check |");
    // r2 comes back as read (lossy "/"): untouched. r1 changes one cell. A new line with an empty id is added.
    const after = text.replace("| r1 | منى | لم تبدأ | ✗ |", "| r1 | منى | منجزة | ✗ |") + "\n| | نورة | لم تبدأ | ✓ |";
    expect(diffList(cols, rows, after)).toEqual({ add: [{ الاسم: "نورة", الحالة: "لم تبدأ", تم: true }], update: [{ rowId: "ID1", cells: { الحالة: "منجزة" } }], remove: [] });
    // Rows are matched by id, not position: swapping lines changes nothing.
    const swapped = [text.split("\n")[0], text.split("\n")[2], text.split("\n")[1]].join("\n");
    expect(diffList(cols, rows, swapped)).toEqual({ add: [], update: [], remove: [] });
    expect("error" in diffList(cols, rows, text.replace("الاسم:text", "الإسم:text"))).toBe(true);
    expect("error" in diffList(cols, rows, "| r9 | س | منجزة | ✗ |")).toBe(true);
  });

  test("delegation reads a general call's operation from the table: the same steps as the tool it stands for", () => {
    expect(stepsOf("write", { path: "lists/x.table", content: "| | a |", append: true })).toEqual(stepsOf("update_list", { add: [1] }));
    expect(stepsOf("write", { path: "outputs/x.md", content: "#" })).toEqual([...stepsOf("create_artifact", {})!, ...stepsOf("update_artifact", {})!]);
    // An edit that takes a row's line out also removes.
    expect(stepsOf("edit", { path: "lists/x.table", find: "| r1 | a |\n| r2 | b |", replace: "| r1 | a |" })!.map((x) => x.action)).toEqual(["edit", "delete"]);
    expect(stepsOf("share", { path: "outputs/x.md", to: "public" })).toEqual(stepsOf("publish_output", { audience: "public" }));
    expect(stepsOf("share", { to: ["منى"], message: "تم" })).toEqual(stepsOf("notify_colleague", {}));
    expect(stepsOf("edit", { path: "/me/memory.md", find: "a", replace: "b" })).toEqual([{ action: "edit", thing: "memory", undo: false }]);
    expect(stepsOf("read", { path: "lists/x.table" })).toEqual([]);
    expect(stepsOf("write", { path: "nowhere/x", content: "" })).toBe(null);
    expect(opsOf("write", { path: "/me/memory.md", content: "x", append: true })).toEqual({ kind: "memory", ops: ["append"] });
    // A rule about editing lists covers append to a list; one about outputs doesn't.
    const r = (x: Partial<Rule> & Pick<Rule, "action" | "mode">): Rule => ({ _id: "r" + Math.random(), where: { kind: "spaces" }, at: 0, ...x });
    const append = { kind: "space" as const, steps: stepsOf("write", { path: "lists/x.table", content: "| | a |", append: true })!, target: "S", sensitive: false, tier: 2 as const };
    const plain = { fromOutside: false, outsideAsks: true };
    expect(decide([r({ action: "edit", mode: "allow", where: { kind: "spaces", things: ["list"] } })], append, plain).mode).toBe("allow");
    expect(decide([r({ action: "edit", mode: "allow", where: { kind: "spaces", things: ["output"] } })], append, plain).mode).toBe("ask");
  });

  test("an agent's tool list converts by the «Replaces» column; the named ones stay", () => {
    expect(simpleTools(["search_documents", "read_file"]).sort()).toEqual(["ls", "read", "search", "skill"]);
    const conv = simpleTools(["create_artifact", "publish_output", "run_analysis", "fill_template", "connect"]);
    for (const t of ["write", "edit", "run", "share", "fill_template", "connect"]) expect(conv).toContain(t);
    expect(conv).not.toContain("create_artifact");
  });

  test("a general tool is announced only as a call or with a path, not as a word", () => {
    expect(announcedTool("سأقرأ الملف بـ f.read() ثم أجيب", ["read"])).toBe(null);
    expect(announcedTool("I will read the file and answer", ["read"])).toBe(null);
    expect(announcedTool("سأستخدم read(lists/x.table)", ["read"])).toBe("read");
    expect(announcedTool("سأستدعي write outputs/تقرير.md الآن", ["write"])).toBe("write");
    expect(announcedTool("سأستخدم create_artifact", ["create_artifact"])).toBe("create_artifact");
  });
});

// ---------------------------------------------------------------- the tool set (admin)

describe("the workspace's tool set", () => {
  test("only an admin reads or changes it; the change is audited", async () => {
    expect(must(await q("account:toolMode", {}, "admin"))).toMatchObject({ mode: "full", chosen: false });
    for (const who of ["mgr", "mem", "rdr", "out"]) {
      expect((await q("account:toolMode", {}, who)).ok).toBe(false);
      expect((await m("account:setToolMode", { mode: "simple" }, who)).ok).toBe(false);
    }
    expect((await s.call("mutation", "account:setToolMode", { mode: "simple" })).ok).toBe(false);
    must(await m("account:setToolMode", { mode: "full" }, "admin"));
    expect(must(await q("account:toolMode", {}, "admin"))).toMatchObject({ mode: "full", chosen: true });
    const audit = must(await q("audit:list", { limit: 50 }, "admin")) as any[];
    expect(audit.some((a) => a.action === "workspace.toolMode")).toBe(true);
  });
});

// ---------------------------------------------------------------- the tools, run as a person

describe("the tools, run directly as a person", () => {
  const S = () => SPACE_NAMES.S_plain;

  test("ls and read see only what the person may read; a wrong name lists what is there", async () => {
    const top = must(await tool("mem", "ls", { path: "/spaces/" }));
    expect(top.content).toContain(S());
    expect(top.content).toContain("مساحتي");
    // out isn't a member of S_plain: it isn't there, the same answer as a wrong name.
    const outTop = must(await tool("out", "ls", { path: "/spaces/" }));
    expect(outTop.content).not.toContain(S());
    const hidden = must(await tool("out", "read", { path: `/spaces/${S()}/files/${FILE_NAMES.S_plain}` }));
    expect(hidden.failed).toBe(true);
    expect(hidden.content).not.toContain(FILE_NAMES.S_plain);
    const files = must(await tool("mem", "ls", { path: `/spaces/${S()}/files` }));
    expect(files.content).toContain(FILE_NAMES.S_plain);
    const wrong = must(await tool("mem", "read", { path: `/spaces/${S()}/files/لا-يوجد.txt` }));
    expect(wrong.failed).toBe(true);
    expect(wrong.content).toContain(FILE_NAMES.S_plain);
    // A file reads as numbered sources, through read_file.
    const file = must(await tool("mem", "read", { path: `/spaces/${S()}/files/${FILE_NAMES.S_plain.replace(".txt", "")}` }));
    expect(file.failed).toBeFalsy();
    expect(file.content).toContain(FILE_NAMES.S_plain);
  });

  test("an uploaded file is read only; the refusal says where to write", async () => {
    const r = must(await tool("mem", "write", { path: `/spaces/${S()}/files/${FILE_NAMES.S_plain}`, content: "x" }));
    expect(r.failed).toBe(true);
    expect(r.content).toContain("outputs/");
  });

  test("an output: write creates it, read gives it, edit changes one piece (which must appear once)", async () => {
    const path = `/spaces/مساحتي/outputs/مذكرة GT-OUT.md`;
    must(await tool("mem", "write", { path, content: "# مذكرة\n\nالموعد يوم الأحد.\nالمكان القاعة 1.\nالمكان القاعة 1." }));
    const r = must(await tool("mem", "read", { path }));
    expect(r.content).toContain("الموعد يوم الأحد");
    const twice = must(await tool("mem", "edit", { path, find: "المكان القاعة 1.", replace: "المكان القاعة 2." }));
    expect(twice.failed).toBe(true);
    expect(twice.content).toContain("يتكرر");
    must(await tool("mem", "edit", { path, find: "يوم الأحد", replace: "يوم الاثنين" }));
    must(await tool("mem", "write", { path, content: "سطر أخير.", append: true }));
    const after = must(await tool("mem", "read", { path }));
    expect(after.content).toContain("يوم الاثنين");
    expect(after.content).toContain("سطر أخير.");
    expect(after.content).toContain("النسخة 3");
  });

  test("a list: created from its header, rows appended, a row edited and removed by its line", async () => {
    const path = "/spaces/مساحتي/lists/متابعة GT-LIST.table";
    must(await tool("mem", "write", { path, content: "| id | المهمة:text | الحالة:status(لم تبدأ,منجزة) |\n| | تحضير | لم تبدأ |" }));
    // create_list places a new list where the chat is; with no chat that is the personal space.
    let r = must(await tool("mem", "read", { path }));
    expect(r.content).toContain("| r1 | تحضير | لم تبدأ |");
    must(await tool("mem", "write", { path, content: "| | تدوين | لم تبدأ |\n| | مراجعة | منجزة |", append: true }));
    r = must(await tool("mem", "read", { path }));
    expect(r.content).toContain("| r3 | مراجعة | منجزة |");
    must(await tool("mem", "edit", { path, find: "| r1 | تحضير | لم تبدأ |", replace: "| r1 | تحضير | منجزة |" }));
    must(await tool("mem", "edit", { path, find: "| r2 | تدوين | لم تبدأ |\n", replace: "" }));
    r = must(await tool("mem", "read", { path }));
    expect(r.content).toContain("| r1 | تحضير | منجزة |");
    expect(r.content).not.toContain("تدوين");
    expect(r.content).toContain("| r3 | مراجعة | منجزة |");
    const bad = must(await tool("mem", "write", { path, content: "| | زائد | منجزة | خلية زائدة | أخرى |", append: true }));
    expect(bad.failed).toBe(true);
    expect(bad.content).toContain("أعمدة");
  });

  test("memory.md: append saves one fact; edit corrects or removes a line", async () => {
    must(await tool("mem", "write", { path: "/me/memory.md", content: "أفضّل التاريخ الهجري GT-MEM", append: true }));
    let r = must(await tool("mem", "read", { path: "/me/memory.md" }));
    expect(r.content).toContain("أفضّل التاريخ الهجري GT-MEM");
    must(await tool("mem", "edit", { path: "/me/memory.md", find: "الهجري GT-MEM", replace: "الميلادي GT-MEM" }));
    r = must(await tool("mem", "read", { path: "/me/memory.md" }));
    expect(r.content).toContain("الميلادي GT-MEM");
    expect(r.content).not.toContain("الهجري GT-MEM");
    must(await tool("mem", "edit", { path: "/me/memory.md", find: "أفضّل التاريخ الميلادي GT-MEM", replace: "" }));
    r = must(await tool("mem", "read", { path: "/me/memory.md" }));
    expect(r.content).not.toContain("GT-MEM");
    // Someone else's memory is never another person's /me.
    const other = must(await tool("rdr", "read", { path: "/me/memory.md" }));
    expect(other.content).not.toContain("GT-MEM");
  });

  test("a skill: SKILL.md creates it, a file beside it is kept, versions are kept; the platform's are read only", async () => {
    must(await tool("mem", "write", { path: "/me/skills/gt-letter/SKILL.md", content: "---\ntitle: خطاب GT\ndescription: لكتابة خطاب رسمي\n---\nاكتب الخطاب بصيغة رسمية GT-SKILL." }));
    must(await tool("mem", "write", { path: "/me/skills/gt-letter/count.py", content: "print('GT-PY')" }));
    const ls = must(await tool("mem", "ls", { path: "/me/skills/gt-letter" }));
    expect(ls.content).toContain("count.py");
    const loaded = must(await tool("mem", "skill", { name: "gt-letter" }));
    expect(loaded.content).toContain("GT-SKILL");
    must(await tool("mem", "edit", { path: "/me/skills/gt-letter/SKILL.md", find: "بصيغة رسمية", replace: "بصيغة رسمية موجزة" }));
    expect(must(await tool("mem", "read", { path: "/me/skills/gt-letter/SKILL.md" })).content).toContain("موجزة");
    const platform = must(await tool("mem", "skill", { name: "apps" }));
    expect(platform.content).toContain("app.json");
    const ro = must(await tool("mem", "write", { path: "/skills/apps/SKILL.md", content: "x" }));
    expect(ro.failed).toBe(true);
  });

  test("an app: files by path, app.json names its lists by path, test.json holds the steps", async () => {
    const list = "/spaces/مساحتي/lists/نتائج GT-APP.table";
    must(await tool("mem", "write", { path: list, content: "| id | الاسم:text |" }));
    const app = "/spaces/مساحتي/apps/تسجيل GT-APP";
    must(await tool("mem", "write", { path: `${app}/index.html`, content: "<!doctype html><html dir=rtl><body><h1>تسجيل</h1></body></html>" }));
    must(await tool("mem", "write", { path: `${app}/app.json`, content: JSON.stringify({ data: { results: { list: "lists/نتائج GT-APP.table", write: "page", read: "none" } } }) }));
    must(await tool("mem", "write", { path: `${app}/test.json`, content: JSON.stringify([{ do: "expect", text: "تسجيل" }]) }));
    const aj = must(await tool("mem", "read", { path: `${app}/app.json` }));
    expect(aj.content).toContain("lists/نتائج GT-APP.table");
    expect(aj.content).toContain('"write": "page"');
    const files = must(await tool("mem", "ls", { path: app }));
    expect(files.content).toContain("index.html");
    expect(files.content).toContain("test.json");
    const missing = must(await tool("mem", "write", { path: `${app}/app.json`, content: JSON.stringify({ data: { x: { list: "lists/لا-توجد.table" } } }) }));
    expect(missing.failed).toBe(true);
  });
});

// ---------------------------------------------------------------- whole turns, toolMode "simple"

async function ask(who: string, text: string, spaceId: string, agentId?: string) {
  const threadId = must(await m("chat:createThread", { spaceId, ...(agentId ? { agentId } : {}) }, who));
  must(await m("chat:send", { to: "assistant", threadId, text }, who));
  const r = await until(async () => {
    const x = must(await q("chat:messages", { threadId }, who));
    return !x.turn && x.messages.at(-1)?.role === "assistant" ? x : null;
  }, "the answer");
  return { threadId, props: r.messages.flatMap((x: any) => x.proposals ?? []) as any[], runs: r.messages.at(-1).toolRuns as any[] };
}
const setInstr = async (spaceId: string, who: string, instructions: string) => must(await m("spaces:setInstructions", { spaceId, instructions }, who));

describe("chat turns with the general tools", () => {
  beforeAll(async () => {
    must(await m("account:setToolMode", { mode: "simple" }, "admin"));
  });
  afterAll(async () => {
    must(await m("account:setToolMode", { mode: "full" }, "admin"));
  });

  test("the model is offered the general tools and the tree, not the named tools and ids", async () => {
    await ask("mem", "ما الموجود GT-OFFER", f.spaces.S_plain);
    const req = chatRequestsWith(ai, "GT-OFFER").find((r) => r.body.tools?.length)!;
    const names = req.body.tools.map((t: any) => t.function.name);
    for (const n of ["ls", "read", "write", "edit", "search", "skill"]) expect(names).toContain(n);
    for (const n of ["create_artifact", "update_list", "read_list", "use_skill", "write_app"]) expect(names).not.toContain(n);
    const sys = systemOf(req);
    expect(sys).toContain(`/spaces/${SPACE_NAMES.S_plain}/`);
    expect(sys).toContain(FILE_NAMES.S_plain);
    expect(sys).not.toContain(`(معرّف: ${f.files.S_plain})`);
    expect(sys).toContain("/skills/");
  });

  test("a new app written file by file in a shared space is one card: index.html, style.css and app.json together", async () => {
    const app = "apps/لوحة GT-ONEAPP";
    const lines = [
      call("write", { path: `${app}/index.html`, content: '<h1>GT-ONEAPP</h1><link rel="stylesheet" href="style.css">' }),
      call("write", { path: `${app}/style.css`, content: "h1{color:red}" }),
      call("write", { path: `${app}/app.json`, content: JSON.stringify({ data: {} }) }),
    ].join("\n");
    await setInstr(f.spaces.S_plain, "mgr", lines);
    let r;
    try {
      r = await ask("mem", "اعمل تطبيقاً GT-ONEAPP", f.spaces.S_plain);
    } finally {
      await setInstr(f.spaces.S_plain, "mgr", "");
    }
    const apps = r.props.filter((x) => x.tool === "write_app");
    expect(apps.length).toBe(1);
    expect(apps[0].state).toBe("pending");
    expect(Object.keys(apps[0].args.files).sort()).toEqual(["index.html", "style.css"]);
    expect(apps[0].args.data).toEqual({});
    must(await s.call("action", "chat:confirmProposal", { proposalId: apps[0].id }, tok("mem")));
    expect(JSON.stringify(must(await q("artifacts:list", { spaceId: f.spaces.S_plain }, "mem")))).toContain("GT-ONEAPP");
  });

  test("a write in a shared space is the existing tool's card; «نفّذ» makes it there", async () => {
    await setInstr(f.spaces.S_plain, "mgr", call("write", { path: "outputs/ملخص GT-CARD.md", content: "# ملخص GT-CARD" }));
    let r;
    try {
      r = await ask("mem", "اكتب ملخصاً GT-CARD", f.spaces.S_plain);
    } finally {
      await setInstr(f.spaces.S_plain, "mgr", "");
    }
    const p = r.props.find((x) => x.tool === "create_artifact");
    expect(p).toBeTruthy();
    expect([p.state, p.tier]).toEqual(["pending", 2]);
    expect(p.args.spaceId).toBe(f.spaces.S_plain);
    must(await s.call("action", "chat:confirmProposal", { proposalId: p.id }, tok("mem")));
    const arts = JSON.stringify(must(await q("artifacts:list", { spaceId: f.spaces.S_plain }, "rdr")));
    expect(arts).toContain("ملخص GT-CARD");
  });

  test("in my own space it runs at once with «تراجع»", async () => {
    const agentId = await publishedAgent(s, tok("admin"), { name: "منظّم GT", allowedTools: ["search_documents", "create_artifact"], ...({ grounding: "open" } as object), instructions: call("write", { path: "lists/مهامي GT-UNDO.table", content: "| id | المهمة:text |\n| | أولى |" }) });
    const r = await ask("mem", "رتّب مهامي GT-UNDO", f.spaces.P_mem, agentId);
    const p = r.props.find((x) => x.tool === "create_list");
    expect([p.state, p.auto, p.undoable]).toEqual(["executed", true, true]);
    expect(must(await q("lists:recent", {}, "mem")).some((x: any) => x.title === "مهامي GT-UNDO")).toBe(true);
    must(await m("chat:undo", { proposalId: p.id }, "mem"));
    expect(must(await q("lists:recent", {}, "mem")).some((x: any) => x.title === "مهامي GT-UNDO")).toBe(false);
  });

  test("a refused path is a failed step the model hears about; nothing is proposed", async () => {
    await setInstr(f.spaces.S_plain, "mgr", call("write", { path: `files/${FILE_NAMES.S_plain}`, content: "تغيير GT-RO" }));
    let r;
    try {
      r = await ask("mem", "عدّل الملف GT-RO", f.spaces.S_plain);
    } finally {
      await setInstr(f.spaces.S_plain, "mgr", "");
    }
    expect(r.props.length).toBe(0);
    expect(r.runs.find((x: any) => x.name === "write")?.ok).toBe(false);
    const sent = JSON.stringify(chatRequestsWith(ai, "GT-RO").map((x) => x.body.messages));
    expect(sent).toContain("للقراءة فقط");
  });

  test("a reader's write in a shared space is refused before any card, as with the named tool", async () => {
    await setInstr(f.spaces.S_plain, "mgr", call("write", { path: "outputs/من القارئ GT-RDR.md", content: "x" }));
    let r;
    try {
      r = await ask("rdr", "اكتب GT-RDR", f.spaces.S_plain);
    } finally {
      await setInstr(f.spaces.S_plain, "mgr", "");
    }
    expect(r.props.filter((x) => x.state === "pending").length).toBe(0);
    expect(JSON.stringify(must(await q("artifacts:list", { spaceId: f.spaces.S_plain }, "mgr")))).not.toContain("GT-RDR");
  });

  test("a member agent: no rule asks; a rule that allows editing lists runs the append at once", async () => {
    const list = "قائمة الوكيل GT-AG";
    must(await m("lists:create", { spaceId: f.spaces.S_plain, title: list, columns: [{ name: "البند", type: "text" }] }, "mgr"));
    const line = call("write", { path: `/spaces/${SPACE_NAMES.S_plain}/lists/${list}.table`, content: "| | بند من الوكيل GT-AG |", append: true });
    const agentId = must(await m("agentMembers:createMember", { name: "وكيل GT", instructions: `أنت وكيل GT.\n${line}`, responsibleId: f.ids.mem }, "admin")) as string;
    const row = must(await q("agents:list", {}, "admin")).find((a: any) => a._id === agentId);
    const userId = row.member.userId as string;
    must(await m("spaces:addMember", { spaceId: f.spaces.S_plain, userId, role: "member" }, "mgr"));
    const work = async (title: string) => {
      const taskId = must(await m("tasks:create", { spaceId: f.spaces.S_plain, title, assigneeIds: [userId] }, "mgr")) as string;
      const threadId = await until(async () => {
        const page = must(await q("agentMembers:page", { agentId }, "mem"));
        return [...page.tasks.open, ...page.tasks.waiting, ...page.tasks.done].find((t: any) => t._id === taskId)?.threadId ?? null;
      }, "the task's thread");
      await until(async () => {
        const x = must(await q("chat:messages", { threadId }, "mem"));
        return !x.turn && x.messages.at(-1)?.role === "assistant" ? x : null;
      }, "the agent's answer");
    };
    const rows = async () => {
      const l = must(await q("lists:forSpace", { spaceId: f.spaces.S_plain }, "mgr")).lists.find((x: any) => x.title === list);
      return must(await q("lists:get", { listId: l._id }, "mgr")).rows.length as number;
    };
    await work("مهمة GT-AG-1");
    const waits = (must(await q("agentMembers:waiting", {}, "mem")) as any[]).filter((p) => p.agentId === agentId);
    expect(waits.length).toBe(1);
    expect(waits[0].tool).toBe("update_list");
    expect(await rows()).toBe(0);
    must(await m("delegations:save", { agentId, action: "edit", where: { kind: "spaces", spaceIds: [f.spaces.S_plain], things: ["list"] }, mode: "allow" }, "admin"));
    await work("مهمة GT-AG-2");
    expect(await rows()).toBe(1);
  }, 90_000);
});
