// plans/23 steps 4–5: a sandbox session per chat and person, in the app, against a real onebase
// server and the real sandbox-runner (tests/sandbox.ts; image onespace-sandbox:7). Skipped without
// Docker or the image.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ar } from "../src/i18n/ar";
import { Server, must } from "./harness";
import { addFile, buildFixture, type Fixture } from "./fixture";
import { sandboxAvailable, startRunner, type Runner } from "./sandbox";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { ask } from "./rag-helpers";
import { publishedAgent, proposalsOf } from "./agents-helpers";
import { SPACE_NAMES } from "./fixture";

const HAS_SANDBOX = await sandboxAvailable();
if (!HAS_SANDBOX) console.warn("[python-sessions] Docker or onespace-sandbox image missing: tests skipped");

let s: Server;
let f: Fixture;
let runner: Runner | undefined;
let ai: FakeAI;

beforeAll(async () => {
  if (HAS_SANDBOX) runner = await startRunner();
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
}, 120_000);

afterAll(async () => {
  await s?.stop();
  await runner?.stop();
  ai?.stop();
});

const T = 120_000;

async function thread(actor: string, spaceId?: string, shared = false) {
  return must(await s.call("mutation", "chat:createThread", spaceId ? { spaceId, shared } : {}, f.tokens[actor as keyof typeof f.tokens])) as string;
}

/** A tool's run() with a ToolContext in a chat, as the chat loop calls it. */
function call(actor: string, name: string, args: any, threadId?: string) {
  return s.adminRun("toolHarness:run", { userId: f.ids[actor], name, args, ...(threadId ? { threadId } : {}) });
}

const sessionsOf = async (actor: string) => must(await s.adminRun("sandboxSessions:rows", { userId: f.ids[actor] })) as { key: string; threadId: string | null; runs: number; files: string[]; ended: string | null }[];

async function runnerSessions(): Promise<string[]> {
  const r = await fetch(`${runner!.url}/sessions`, { headers: { Authorization: `Bearer ${runner!.secret}` } });
  return ((await r.json()) as any).sessions.map((x: any) => x.key);
}

async function audit(action: string) {
  return must(await s.call("query", "audit:list", { limit: 1000 }, f.tokens.admin)).filter((r: any) => r.action === action);
}

async function until<T>(get: () => Promise<T>, ok: (x: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let last = await get();
  while (!ok(last) && Date.now() < end) {
    await Bun.sleep(200);
    last = await get();
  }
  return last;
}

describe.skipIf(!HAS_SANDBOX)("sessions in the app (plans/23 step 4)", () => {
  let csv: string;
  beforeAll(async () => {
    csv = await addFile(s, f.tokens.mgr!, f.spaces.S_plain, "عروض.csv", "item,price\nA,10\nB,30\n");
  });

  test(
    "two runs in one chat share a variable; the file is sent once; another chat and another person don't see it",
    async () => {
      const a = await thread("mem");
      const r1 = must(await call("mem", "run_analysis", { code: "import pandas as pd\ndf = pd.read_csv('/input/عروض.csv')\nprint('ROWS', len(df))", fileIds: [csv] }, a));
      expect(r1.content).toContain("ROWS 2");
      expect(r1.content).toContain("session: new");
      expect(r1.content).not.toContain(ar["sandbox.sessionRestarted"]);
      const r2 = must(await call("mem", "run_analysis", { code: "print('SUM', df['price'].sum())", fileIds: [csv] }, a));
      expect(r2.content).toContain("SUM 40");
      expect(r2.content).toContain("session: continued");
      const mine = await sessionsOf("mem");
      const row = mine.find((x) => x.threadId === a)!;
      expect(row).toMatchObject({ runs: 2, files: ["عروض.csv"], ended: null });
      expect(row.key).toMatch(/^[0-9a-f]{64}$/);
      expect(await runnerSessions()).toContain(row.key);
      // Another chat of the same person: a new session, nothing from the first.
      const b = await thread("mem");
      const r3 = must(await call("mem", "run_analysis", { code: "print('HAS', 'df' in globals())", fileIds: [] }, b));
      expect(r3.content).toContain("HAS False");
      expect(r3.content).toContain("session: new");
      // Another person in the same chat: their own session.
      const r4 = must(await call("mgr", "run_analysis", { code: "print('HAS', 'df' in globals())", fileIds: [] }, a));
      expect(r4.content).toContain("HAS False");
      expect(r4.content).toContain("session: new");
      expect((await sessionsOf("mgr")).find((x) => x.threadId === a)!.key).not.toBe(row.key);
      expect((await audit("sandbox.session.start")).some((x: any) => x.resourceId === row.key)).toBe(true);
      // Outside a chat (the UI's own «شغّل», tests): one-shot, no session.
      const one = must(await call("mem", "run_analysis", { code: "print('HAS', 'df' in globals())", fileIds: [csv] }));
      expect(one.content).toContain("HAS False");
      expect(one.content).not.toContain("session:");
    },
    T,
  );

  test(
    "a run that times out ends the session; the next run is new and says plainly that variables and files are gone",
    async () => {
      const a = await thread("mem");
      must(await call("mem", "run_analysis", { code: "x = 41\nprint('SET')", fileIds: [csv] }, a));
      const slow = must(await call("mem", "run_analysis", { code: "import time\ntime.sleep(30)", fileIds: [], timeoutSeconds: 2 }, a));
      expect(slow.content).toContain(ar["sandbox.sessionEndedByRun"]);
      const key = (await sessionsOf("mem")).find((x) => x.threadId === a)!.key;
      expect((await audit("sandbox.session.end")).some((x: any) => x.resourceId === key && x.detail.reason === "timeout")).toBe(true);
      const next = must(await call("mem", "run_analysis", { code: "print('X', 'x' in globals())", fileIds: [csv] }, a));
      expect(next.content).toContain("X False");
      expect(next.content).toContain("session: new");
      expect(next.content).toContain(ar["sandbox.sessionRestarted"]);
      // The file went again with its data (the session had lost it), and it works.
      expect((await sessionsOf("mem")).find((x) => x.threadId === a)).toMatchObject({ runs: 1, files: ["عروض.csv"], ended: null });
    },
    T,
  );

  test(
    "a person removed from the space: their session ends (runner and app), it's audited, and a run on that space's file is refused",
    async () => {
      const a = await thread("rdr");
      must(await call("rdr", "run_analysis", { code: "import pandas as pd\ndf = pd.read_csv('/input/عروض.csv')\nprint(len(df))", fileIds: [csv] }, a));
      const key = (await sessionsOf("rdr")).find((x) => x.threadId === a)!.key;
      expect(await runnerSessions()).toContain(key);
      must(await s.call("mutation", "spaces:removeMember", { spaceId: f.spaces.S_plain, userId: f.ids.rdr }, f.tokens.mgr));
      expect(await until(runnerSessions, (keys) => !keys.includes(key))).not.toContain(key);
      expect(await until(() => sessionsOf("rdr"), (r) => !r.some((x) => x.key === key))).toEqual([]);
      expect((await audit("sandbox.session.end")).some((x: any) => x.resourceId === key && x.detail.reason === "leftSpace")).toBe(true);
      const again = await call("rdr", "run_analysis", { code: "print(len(df))", fileIds: [csv] }, a);
      expect(again.ok).toBe(false);
      must(await s.call("mutation", "spaces:addMember", { spaceId: f.spaces.S_plain, userId: f.ids.rdr, role: "reader" }, f.tokens.mgr));
    },
    T,
  );

  test(
    "deleting the chat ends its sessions",
    async () => {
      const a = await thread("mem");
      must(await call("mem", "run_analysis", { code: "y = 1", fileIds: [] }, a));
      const key = (await sessionsOf("mem")).find((x) => x.threadId === a)!.key;
      must(await s.call("mutation", "chat:deleteThread", { threadId: a }, f.tokens.mem));
      expect(await until(runnerSessions, (keys) => !keys.includes(key))).not.toContain(key);
      expect((await audit("sandbox.session.end")).some((x: any) => x.resourceId === key && x.detail.reason === "chatDeleted")).toBe(true);
    },
    T,
  );

  test(
    "document export never gets a session",
    async () => {
      const a = await thread("mem");
      const before = await runnerSessions();
      const art = must(await call("mem", "create_artifact", { title: "مذكرة", kind: "markdown", content: "# مذكرة\n\nنص." }, a));
      const artifactId = art.artifactIds[0];
      const out = await call("mem", "export_document", { artifactId, format: "docx" }, a);
      expect(out.ok).toBe(true);
      expect(await runnerSessions()).toEqual(before);
      expect((await sessionsOf("mem")).some((x) => x.threadId === a)).toBe(false);
    },
    T,
  );
});

describe.skipIf(!HAS_SANDBOX)("python runs, save keeps (plans/23 step 5)", () => {
  let csv: string;
  let sens: string;
  const tok = (k: string) => f.tokens[k as keyof typeof f.tokens]!;
  const NOTE = "open('/output/note.md','w').write('# ملخص\\n\\nالمجموع 40')\nprint('DONE')";
  beforeAll(async () => {
    csv = await addFile(s, f.tokens.mgr!, f.spaces.S_plain, "أسعار.csv", "item,price\nA,10\nB,30\n");
    sens = await addFile(s, f.tokens.mgr!, f.spaces.S_sens, "سري.csv", "x\n1\n2\n");
  });

  /** An agent whose model calls `tool` with `args` once. */
  const agent = (name: string, tool: string, args: unknown) =>
    publishedAgent(s, tok("admin"), { name, allowedTools: ["python"], maxSteps: 2, instructions: `CALL_TOOL ${tool} ${JSON.stringify(args)}` });
  const filesIn = async (sp: "S_plain" | "S_sens") => must(await s.call("query", "files:list", { spaceId: f.spaces[sp] }, tok("mgr"))) as { _id: string; name: string }[];

  test(
    "python in a shared chat runs without a card; its output is a preview only the asker sees, not a file",
    async () => {
      const id = await agent("محلل-PY1", "python", { code: NOTE, files: [csv] });
      const t = must(await s.call("mutation", "chat:createThread", { spaceId: f.spaces.S_plain, agentId: id }, tok("mem")));
      const a = await ask(s, tok("mem"), t, "حلّل PY-1", 60_000);
      expect(await proposalsOf(s, tok("mem"), t)).toEqual([]);
      expect(a.toolRuns.map((r: any) => r.name)).toContain("python");
      const mine = a.raw.messages.at(-1);
      expect(mine.previews.map((p: any) => p.name)).toEqual(["note.md"]);
      const theirs = must(await s.call("query", "chat:messages", { threadId: t }, tok("mgr"))).messages.find((m: any) => m.id === mine.id);
      expect(theirs.previews).toEqual([]);
      expect((await filesIn("S_plain")).some((x) => x.name === "note.md")).toBe(false);
      const p = must(await s.call("action", "analysis:preview", { runId: mine.previews[0].runId, name: "note.md" }, tok("mem")));
      expect([p.kind, p.content]).toEqual(["markdown", "# ملخص\n\nالمجموع 40"]);
      expect((await s.call("action", "analysis:preview", { runId: mine.previews[0].runId, name: "note.md" }, tok("mgr"))).ok).toBe(false);
      expect((await audit("sandbox.run.done")).some((x: any) => x.detail?.outputNames?.includes("note.md"))).toBe(true);
    },
    T,
  );

  test(
    "save to a shared space asks; to my own space it runs at once and «تراجع» removes the file; saving is audited",
    async () => {
      const id = await agent("حافظ-SV1", "save", { output: "note.md" });
      const t = must(await s.call("mutation", "chat:createThread", { spaceId: f.spaces.S_plain, agentId: id }, tok("mem")));
      must(await call("mem", "python", { code: NOTE, files: [csv] }, t));
      await ask(s, tok("mem"), t, "احفظ SV-1", 60_000);
      const [card] = await proposalsOf(s, tok("mem"), t);
      expect([card.tool, card.state, card.auto]).toEqual(["save", "pending", false]);
      expect(card.args.spaceId).toBe(f.spaces.S_plain);
      must(await s.call("action", "chat:confirmProposal", { proposalId: card.id }, tok("mem")));
      expect((await filesIn("S_plain")).some((x) => x.name === "note.md")).toBe(true);
      expect((await audit("sandbox.save")).length).toBeGreaterThan(0);

      const mineId = await agent("حافظ-SV2", "save", { output: "note.md", to: "/me", name: "ملخصي.md" });
      const t2 = must(await s.call("mutation", "chat:createThread", { agentId: mineId }, tok("mem")));
      must(await call("mem", "python", { code: NOTE, files: [csv] }, t2));
      await ask(s, tok("mem"), t2, "احفظ SV-2", 60_000);
      const [p] = await proposalsOf(s, tok("mem"), t2);
      expect([p.tool, p.state, p.auto]).toEqual(["save", "executed", true]);
      const own = async () => must(await s.call("query", "files:list", { spaceId: f.spaces.P_mem }, tok("mem"))) as { name: string }[];
      expect((await own()).some((x) => x.name === "ملخصي.md")).toBe(true);
      must(await s.call("mutation", "chat:undo", { proposalId: p.id }, tok("mem")));
      expect((await own()).some((x) => x.name === "ملخصي.md")).toBe(false);
    },
    T,
  );

  test(
    "a reader can run python on a space's file but not save into it; sensitive data is saved only in its space",
    async () => {
      const id = await agent("حافظ-SV3", "save", { output: "note.md", to: `/spaces/${SPACE_NAMES.S_plain}` });
      const t = must(await s.call("mutation", "chat:createThread", { agentId: id }, tok("rdr")));
      const run = must(await call("rdr", "python", { code: NOTE, files: [csv] }, t));
      expect(run.content).toContain("DONE");
      await ask(s, tok("rdr"), t, "احفظ SV-3", 60_000);
      expect(await proposalsOf(s, tok("rdr"), t)).toEqual([]);

      const before = (await filesIn("S_plain")).length;
      const out = await agent("حافظ-SV4", "save", { output: "secret.md", to: `/spaces/${SPACE_NAMES.S_plain}` });
      const t2 = must(await s.call("mutation", "chat:createThread", { agentId: out }, tok("mem")));
      must(await call("mem", "python", { code: "import pandas as pd\nopen('/output/secret.md','w').write(str(pd.read_csv('/input/سري.csv')['x'].sum()))", files: [sens] }, t2));
      await ask(s, tok("mem"), t2, "احفظ SV-4", 60_000);
      expect(await proposalsOf(s, tok("mem"), t2)).toEqual([]);
      expect((await filesIn("S_plain")).length).toBe(before);
      // With no `to`, it goes where it came from: a card for the sensitive space.
      const home = await agent("حافظ-SV5", "save", { output: "secret.md" });
      const t3 = must(await s.call("mutation", "chat:createThread", { agentId: home }, tok("mem")));
      must(await call("mem", "python", { code: "open('/output/secret.md','w').write('x')", files: [sens] }, t3));
      await ask(s, tok("mem"), t3, "احفظ SV-5", 60_000);
      const [c] = await proposalsOf(s, tok("mem"), t3);
      expect([c.tool, c.state, c.args.spaceId]).toEqual(["save", "pending", f.spaces.S_sens]);
    },
    T,
  );

  test(
    "an old run_analysis call (fileIds) runs as python, with no card",
    async () => {
      const id = await publishedAgent(s, tok("admin"), { name: "قديم-RA1", allowedTools: ["python"], maxSteps: 2, instructions: `CALL_TOOL run_analysis ${JSON.stringify({ code: "print('OLD', 1+1)", fileIds: [csv] })}` });
      const t = must(await s.call("mutation", "chat:createThread", { spaceId: f.spaces.S_plain, agentId: id }, tok("mem")));
      await ask(s, tok("mem"), t, "قديم RA-1", 60_000);
      expect(await proposalsOf(s, tok("mem"), t)).toEqual([]);
      expect(JSON.stringify(ai.requests.filter((r) => JSON.stringify(r.body.messages ?? []).includes("قديم RA-1")))).toContain("OLD 2");

      // write on outputs/<name> with `from` is save.
      const t2 = await thread("mem", f.spaces.S_plain);
      must(await call("mem", "python", { code: "open('/output/from.md','w').write('# من الجلسة')", files: [] }, t2));
      const w = must(await call("mem", "write", { path: "outputs/من-الجلسة.md", from: "/output/from.md" }, t2));
      expect(w.undo.deleteFiles.length).toBe(1);
      expect((await filesIn("S_plain")).some((x) => x.name === "من-الجلسة.md")).toBe(true);
    },
    T,
  );
});
