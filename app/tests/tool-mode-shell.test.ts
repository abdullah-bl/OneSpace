// plans/24 step 5: toolMode "shell". The pure side (which tools an agent's list becomes, a /workspace
// path as the tree's, an export beside an output, bash in a code block isn't a call announced); whole
// chat turns with the deterministic fake model (what is offered, the short prompt, an old name still
// works, switching back to "full"); and, with Docker and image 9, an old python / run_analysis call and
// an export made with bash that lands as the output's file.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { cfg, chatRequestsWith, proposalsOf, systemOf } from "./agents-helpers";
import { ask } from "./rag-helpers";
import { sandboxAvailable, startRunner, type Runner } from "./sandbox";
import { shellToolNames, treePath } from "../onebase/lib/paths";
import { mapChange } from "../onebase/lib/bashChanges";
import { announcedTool } from "../onebase/chat";
import { MEMORY_TOOLS, PERSONAL_TOOLS } from "../onebase/tools";

const CORE = ["bash", "read", "edit", "write", "search", "skill", "share"];
/** An agent that reads, runs Python and writes outputs, with what every chat adds (chat.ts turnContext). */
const WORKER = ["search_documents", "read_file", "python", "create_artifact", "update_artifact", ...PERSONAL_TOOLS.filter((t) => t !== "notify_colleague"), ...MEMORY_TOOLS];
/** Tools the shell replaced: not one of them is offered or named in the prompt's advice. */
const REMOVED = ["run_analysis", "create_artifact", "update_artifact", "export_document", "write_app", "read_app", "create_list", "update_list", "read_list", "use_skill", "create_skill", "read_chat", "read_tasks", "read_file", "search_documents", "run_tool", "publish_output", "notify_colleague", "connector_tools", "remember", "recall", "query_records", "my_records"];

// ---------------------------------------------------------------- pure

describe("the shell set (unit)", () => {
  test("an agent's old list becomes bash, read, edit, write and the few that leave the sandbox", () => {
    expect(shellToolNames(WORKER)).toEqual(CORE);
    expect(shellToolNames(WORKER, { apps: true })).toEqual([...CORE, "test_app"]);
    expect(shellToolNames([...WORKER, "fill_template", "propose_record_set"])).toEqual([...CORE, "fill_template", "propose_record_set"]);
    // A member agent on a task: it asks, waits and hands work on through tasks.
    expect(shellToolNames([...WORKER, "ask_person", "wait_until", "create_task", "update_task"], { tasks: true })).toEqual([...CORE, "ask_person", "wait_until", "create_task", "update_task"]);
    expect(shellToolNames([...WORKER, "create_task", "update_task"])).toEqual(CORE);
    // Reading only: no shell, nothing to write.
    expect(shellToolNames(["search_documents", "read_file", "use_skill"])).toEqual(["read", "search", "skill"]);
    // A connector is reached from bash (onespace connector), so connect brings bash; never connect itself.
    expect(shellToolNames(["search_documents", "connect", "connector_tools"])).toEqual(["bash", "read", "search", "skill"]);
    // Each of the ways to run code or export becomes bash.
    for (const t of ["python", "run_analysis", "run_tool", "export_document", "test_app"]) expect(shellToolNames([t])).toContain("bash");
  });

  test("a /workspace path is the tree's path; a tree path stays as it is", () => {
    expect(treePath("/workspace/spaces/التدريب/lists/حضور.csv")).toBe("/spaces/التدريب/lists/حضور.table");
    expect(treePath("spaces/التدريب/outputs/تقرير.md")).toBe("/spaces/التدريب/outputs/تقرير.md");
    expect(treePath("spaces/التدريب/files/خطة.pdf.md")).toBe("/spaces/التدريب/files/خطة.pdf");
    expect(treePath("me/memory.md")).toBe("/me/memory.md");
    expect(treePath("/workspace/skills/export/SKILL.md")).toBe("/skills/export/SKILL.md");
    expect(treePath("chat/this.md")).toBe("/chat/this.md");
    for (const p of ["outputs/تقرير.md", "lists/x.table", "/spaces/التدريب/lists/x.table", "/me/memory.md"]) expect(treePath(p)).toBe(p);
  });

  test("a .pdf/.docx/.pptx beside an output is its export; ```bash is not a call announced", () => {
    const spaces = [{ seg: "مساحتي", name: "مساحتي", spaceId: "P" }];
    expect(mapChange("spaces/مساحتي/outputs/تقرير.pdf", spaces)).toEqual({ at: "export", tree: "/spaces/مساحتي/outputs/تقرير", spaceId: "P", format: "pdf", output: "spaces/مساحتي/outputs/تقرير" });
    expect(mapChange("spaces/مساحتي/outputs/عرض.PPTX", spaces)).toMatchObject({ at: "export", format: "pptx" });
    expect(mapChange("spaces/مساحتي/outputs/x.png", spaces).at).toBe("file");
    expect(mapChange("spaces/مساحتي/outputs/x.exe", spaces).at).toBe("notKept");
    expect(announcedTool("```bash\nls spaces/\n```", ["bash", "read"])).toBe(null);
    expect(announcedTool("سأشغّل bash(ls)", ["bash"])).toBe("bash");
  });
});

// ---------------------------------------------------------------- whole turns

const HAS_SANDBOX = await sandboxAvailable();
if (!HAS_SANDBOX) console.warn("[tool-mode-shell] Docker or the onespace-sandbox:9 image missing: runner tests skipped");

let ai: FakeAI;
let s: Server;
let f: Fixture;
let runner: Runner | undefined;
const T = 120_000;
const tok = (a: string) => (f.tokens as any)[a] as string;
const q = (fn: string, args: any, who: string) => s.call("query", fn, args, tok(who));
const m = (fn: string, args: any, who: string) => s.call("mutation", fn, args, tok(who));
const call = (name: string, args: unknown) => `CALL_TOOL ${name} ${JSON.stringify(args)}`;
const personal = async (who: string) => (must(await q("spaces:mine", {}, who)) as any[]).find((x) => x.kind === "personal")._id as string;

/** A published agent with these tools (grounding open) and instructions; a chat with it in my own space. */
async function agentThread(who: string, name: string, allowedTools: string[], instructions = "", onlyOwn = false) {
  const agentId = must(await m("agents:create", { config: { ...cfg({ name, instructions, allowedTools, maxSteps: 4 }), grounding: "open" } }, "admin"));
  must(await m("agents:publish", { agentId }, "admin"));
  // onlyOwn: the chat reads my own space alone (else every space I read, a sensitive one too, whose data then stays in it).
  const P = await personal(who);
  return must(await m("chat:createThread", { agentId, spaceId: P, ...(onlyOwn ? { scope: { kind: "space", id: P } } : {}) }, who)) as string;
}
const toolNames = (req: any) => (req.body.tools ?? []).map((t: any) => t.function.name).sort();
const firstToolRequest = (marker: string) => chatRequestsWith(ai, marker).find((r) => r.body.tools?.length)!;

beforeAll(async () => {
  if (HAS_SANDBOX) runner = await startRunner();
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
  must(await m("account:setToolMode", { mode: "shell" }, "admin"));
}, 120_000);

afterAll(async () => {
  await s?.stop();
  await runner?.stop();
  ai?.stop();
});

describe("chat turns with toolMode shell", () => {
  test("the admin chooses it; the mode reads back", async () => {
    expect(must(await q("account:toolMode", {}, "admin"))).toMatchObject({ mode: "shell", chosen: true, default: "full" });
    expect((await m("account:setToolMode", { mode: "shell" }, "mem")).ok).toBe(false);
  });

  test("offered: exactly the shell set; fill_template when the agent has it; test_app once there is an app", async () => {
    const tools = ["search_documents", "read_file", "python", "create_artifact", "update_artifact"];
    await ask(s, tok("mem"), await agentThread("mem", "عامل SH1", tools), "ما الموجود SH-OFFER-1", 30_000);
    expect(toolNames(firstToolRequest("SH-OFFER-1"))).toEqual([...CORE].sort());

    await ask(s, tok("mem"), await agentThread("mem", "عامل SH2", [...tools, "fill_template"]), "ما الموجود SH-OFFER-2", 30_000);
    expect(toolNames(firstToolRequest("SH-OFFER-2"))).toEqual([...CORE, "fill_template"].sort());

    // An app in mem's own space: test_app comes with it.
    must(await s.adminRun("toolHarness:run", { userId: f.ids.mem, name: "write_app", args: { title: "تطبيق SH", files: { "index.html": "<!doctype html><html dir=rtl><body><p>مرحبا</p></body></html>" } }, scopeSpaceIds: [await personal("mem")] }));
    await ask(s, tok("mem"), await agentThread("mem", "عامل SH3", tools), "ما الموجود SH-OFFER-3", 30_000);
    expect(toolNames(firstToolRequest("SH-OFFER-3"))).toEqual([...CORE, "test_app"].sort());
  }, T);

  test("the prompt: short rules for the shell, the tree and the skills list; no removed tool named in it or in the tools' descriptions", async () => {
    await ask(s, tok("mem"), await agentThread("mem", "عامل SH4", ["search_documents", "python", "create_artifact"]), "ما الموجود SH-PROMPT", 30_000);
    const req = firstToolRequest("SH-PROMPT");
    const sys = systemOf(req);
    expect(sys).toContain("/workspace");
    expect(sys).toContain("Read a file before you edit it.");
    expect(sys).toContain("Compute data with code");
    expect(sys).toContain("/workspace/.tmp/");
    expect(sys).toContain("onespace help");
    // The tree (plan 20's short one) and the skills list, name and one line each.
    expect(sys).toContain("/spaces/");
    expect(sys).toContain("/skills/");
    expect(sys).toContain("Skills (");
    expect(sys).toMatch(/- export: .+ \(platform\)/);
    const specs = JSON.stringify(req.body.tools);
    for (const n of REMOVED) {
      expect(sys).not.toMatch(new RegExp(`\\b${n}\\b`));
      expect(specs).not.toMatch(new RegExp(`\\b${n}\\b`));
    }
    expect(specs).not.toContain("/output/");
  }, T);

  test("an old name still works: create_artifact runs in my own space with «تراجع»", async () => {
    const t = await agentThread("mem", "عامل SH5", ["search_documents", "python", "create_artifact"], call("create_artifact", { title: "مخرج قديم SH-OLD", kind: "markdown", content: "# نص SH-OLD" }));
    await ask(s, tok("mem"), t, "اكتب SH-OLD", 30_000);
    const card = (await proposalsOf(s, tok("mem"), t)).find((p) => p.tool === "create_artifact");
    expect(card).toMatchObject({ state: "executed", auto: true, undoable: true });
    expect(JSON.stringify(must(await q("artifacts:list", { spaceId: await personal("mem") }, "mem")))).toContain("مخرج قديم SH-OLD");
  }, T);

  test("a /workspace path given to write is the tree's path", async () => {
    const t = await agentThread("mem", "عامل SH6", ["search_documents", "python", "create_artifact"], call("write", { path: "/workspace/spaces/مساحتي/outputs/مسار SH-PATH.md", content: "# نص SH-PATH" }));
    await ask(s, tok("mem"), t, "اكتب SH-PATH", 30_000);
    const card = (await proposalsOf(s, tok("mem"), t)).find((p) => p.tool === "create_artifact");
    expect(card).toMatchObject({ state: "executed", auto: true });
    expect(JSON.stringify(must(await q("artifacts:list", { spaceId: await personal("mem") }, "mem")))).toContain("مسار SH-PATH");
  }, T);

  test("switching back to full restores today's named tools and prompt", async () => {
    must(await m("account:setToolMode", { mode: "full" }, "admin"));
    try {
      await ask(s, tok("mem"), await agentThread("mem", "عامل SH7", ["search_documents", "python", "create_artifact"]), "ما الموجود SH-FULL", 30_000);
      const req = firstToolRequest("SH-FULL");
      const names = toolNames(req);
      for (const n of ["search_documents", "python", "create_artifact", "write_app", "publish_output"]) expect(names).toContain(n);
      for (const n of ["bash", "read", "write", "edit"]) expect(names).not.toContain(n);
      expect(systemOf(req)).not.toContain("onespace help");
    } finally {
      must(await m("account:setToolMode", { mode: "shell" }, "admin"));
    }
  }, T);
});

describe.skipIf(!HAS_SANDBOX)("toolMode shell on the runner (image 9)", () => {
  test("old names: python and run_analysis still run", async () => {
    const t = await agentThread("mem", "عامل SH8", ["search_documents", "python"], `${call("run_analysis", { code: "print(6*7, 'SH-RA')" })}\n${call("python", { code: "print(7*7, 'SH-PY')" })}`);
    const a = await ask(s, tok("mem"), t, "احسب SH-OLDRUN", 90_000);
    const runs = (a.toolRuns as any[]).filter((r) => r.name === "python");
    expect(runs.length).toBe(2);
    expect(runs.every((r) => r.ok)).toBe(true);
    const sent = JSON.stringify(chatRequestsWith(ai, "SH-OLDRUN").map((r) => r.body.messages));
    expect(sent).toContain("42 SH-RA");
    expect(sent).toContain("49 SH-PY");
  }, T);

  test("export with bash: render.py writes the PDF beside the output, and it is kept as the output's file", async () => {
    const P = await personal("mem");
    must(await s.adminRun("toolHarness:run", { userId: f.ids.mem, name: "create_artifact", args: { title: "تقرير SH-EXP", kind: "markdown", content: "# تقرير\n\nنص SH-EXP." }, scopeSpaceIds: [P] }));
    const command = "python /workspace/skills/export/render.py 'spaces/مساحتي/outputs/تقرير SH-EXP.md' pdf";
    const t = await agentThread("mem", "عامل SH9", ["search_documents", "python", "create_artifact", "update_artifact", "export_document"], call("bash", { command }), true);
    await ask(s, tok("mem"), t, "صدّره SH-EXPQ", 90_000);
    const sent = JSON.stringify(chatRequestsWith(ai, "SH-EXPQ").map((r) => r.body.messages));
    expect(sent).toContain("wrote spaces/مساحتي/outputs/تقرير SH-EXP.pdf");
    expect(sent).toContain("kept: spaces/مساحتي/outputs/تقرير SH-EXP.pdf");
    const card = (await proposalsOf(s, tok("mem"), t)).find((p) => p.tool === "export_document");
    expect(card).toMatchObject({ state: "executed", auto: true, undoable: true });
    const files = must(await q("files:list", { spaceId: P }, "mem")) as any[];
    expect(files.some((x) => x.name === "تقرير SH-EXP.pdf")).toBe(true);
  }, T);
});
