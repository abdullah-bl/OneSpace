// plans/24 step 4: the `onespace` command over the bridge, and made tools as skill scripts. Unit tests
// for the pure parts; then shell commands the way step 3's `bash` runs them (toolHarness.command:
// sync /workspace, the command's own bridge token, exec on the real sandbox-runner with image 9,
// close the token), each call checked as the person. SANDBOX_WORKSPACE_MB is 1 (app and runner) so
// the size cap is reached with small files. The runner tests skip without Docker or the image.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, must } from "./harness";
import { addFile, buildFixture, SPACE_NAMES, type Fixture } from "./fixture";
import { sandboxAvailable, startRunner, type Runner } from "./sandbox";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { addBytes, waitIngest } from "./rag-helpers";
import { getRoom, workspacePath } from "../onebase/onespaceCli";
import { commandOutcome } from "../onebase/lib/commandBridge";
import { capWorkspace, readmeText } from "../onebase/lib/workspaceFiles";

const MB = 1024 * 1024;

describe("onespace (unit)", () => {
  test("a path as the model may write it, kept inside /workspace", () => {
    expect(workspacePath("/workspace/spaces/أ/files/ب.pdf")).toBe("spaces/أ/files/ب.pdf");
    expect(workspacePath("./spaces/x")).toBe("spaces/x");
    for (const bad of ["", "/etc/passwd", "../x", "spaces/../../x", "a//b", null, "x".repeat(1001)]) expect(workspacePath(bad)).toBeNull();
  });

  test("get counts against the cap: what must stay plus the file; other uploads make room on the next sync", () => {
    const held = { bytes: 900_000, entries: [{ path: "README.md", size: 2_000 }, { path: "s/files/b", size: 398_000 }, { path: "s/files/c", size: 500_000 }], fetched: ["s/files/c"] };
    const uploads = new Set(["s/files/b", "s/files/c", "s/files/a"]);
    expect(getRoom(held, uploads, 600_000, MB, 0)?.kind).toBe("over"); // c is pinned: 2K + 500K + 600K > 1 MB
    expect(getRoom({ ...held, fetched: [] }, uploads, 600_000, MB, 20 * MB)).toBeNull(); // b and c can leave
    expect(getRoom({ ...held, fetched: [] }, uploads, 600_000, MB, 0)?.kind).toBe("later"); // no room during this command
    // The cap leaves a fetched upload out last.
    const e = [
      { path: "a", size: 600, kind: "file" },
      { path: "b", size: 500, kind: "file" },
    ];
    expect(capWorkspace(e, 1000).skipped.map((x) => x.path)).toEqual(["a"]);
    expect(capWorkspace(e, 1000, new Set(["a"])).skipped.map((x) => x.path)).toEqual(["b"]);
  });

  test("README lists the onespace subcommands; a finished command's calls become lines, cards and undos", () => {
    const r = readmeText({ spaces: [], me: true, memory: true, chat: true }, [], MB);
    for (const s of ["onespace search", "onespace connector list", "onespace connector <connector> <tool>", "onespace get <path>", "python <skill folder>/<script>.py"]) expect(r).toContain(s);
    expect(commandOutcome(null)).toMatchObject({ calls: 0, lines: [], proposals: [], autoRuns: [] });
    const o = commandOutcome({ calls: [{ tool: "connect", outcome: "needs_approval" }, { tool: "read_list", outcome: "refused", detail: "لا" }], pending: [{ tool: "connect", label: "يستخدم موصّلاً…", args: {}, tier: 2 }], autoRuns: [], read: ["s1"] });
    expect(o.proposals).toHaveLength(1);
    expect(o.refused).toEqual([{ tool: "read_list", detail: "لا" }]);
    expect(o.lines.join("\n")).toContain("need approval");
    expect(o.spaceIds).toEqual(["s1"]);
  });
});

// ---------------------------------------------------------------- against the runner (image 9)

const HAS_SANDBOX = await sandboxAvailable();
if (!HAS_SANDBOX) console.warn("[onespace-cli] Docker or the onespace-sandbox:9 image missing: runner tests skipped");

let s: Server;
let f: Fixture;
let runner: Runner | undefined;
let ai: FakeAI;
let connectorId = "";
let dir = "";
const saved = process.env.SANDBOX_WORKSPACE_MB;
const T = 120_000;
const TOOLS = ["search_documents", "connect", "read_list", "update_list", "read_file", "create_artifact", "read", "write", "edit"];

beforeAll(async () => {
  if (!HAS_SANDBOX) return;
  process.env.SANDBOX_WORKSPACE_MB = "1";
  runner = await startRunner();
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
  dir = mkdtempSync(join(tmpdir(), "onespace-cli-"));
  const path = join(dir, "hr.db");
  const db = new Database(path);
  db.run("create table emp(id integer primary key, name text)");
  db.run("insert into emp values (1,'سارة-DB'),(2,'خالد-DB')");
  db.close();
  connectorId = must(await s.call("mutation", "dataSources:save", { name: "الموارد البشرية", kind: "sqlite", description: "الموظفون", url: `sqlite://${path}`, schemaHint: "", rowLimit: 50, writeLimit: 5, visibility: { kind: "workspace", spaceIds: [] }, enabled: true }, tok("admin")));
  must(await s.call("action", "dataSources:check", { sourceId: connectorId }, tok("admin")));
  must(await s.call("mutation", "dataSources:setTools", { sourceId: connectorId, tools: [{ name: "add_rows:emp", permission: "ask" }, { name: "delete_rows:emp", permission: "block" }] }, tok("admin")));
}, 120_000);

afterAll(async () => {
  await s?.stop();
  await runner?.stop();
  ai?.stop();
  if (saved === undefined) delete process.env.SANDBOX_WORKSPACE_MB;
  else process.env.SANDBOX_WORKSPACE_MB = saved;
});

function tok(who: string) {
  return (f.tokens as any)[who] as string;
}
const thread = async (who: string) => must(await s.call("mutation", "chat:createThread", {}, tok(who))) as string;
const personal = async (who: string) => (must(await s.call("query", "spaces:mine", {}, tok(who))) as any[]).find((x) => x.kind === "personal")._id as string;
type Cmd = { key: string; token: string | null; exitCode: number; stdout: string; stderr: string; changes: { path: string; kind: string }[]; outcome: any };
const run = async (who: string, threadId: string, command: string, o: { scope?: string[]; allowed?: string[]; fileIds?: string[] } = {}) =>
  must(await s.adminRun("toolHarness:command", { userId: f.ids[who], threadId, command, ...(o.scope ? { scopeSpaceIds: o.scope } : {}), allowedTools: o.allowed ?? TOOLS, ...(o.fileIds ? { fileIds: o.fileIds } : {}) })) as Cmd;
const json = (c: Cmd) => JSON.parse(c.stdout);

describe.skipIf(!HAS_SANDBOX)("the onespace command (runner, image 9)", () => {
  test(
    "search: only the turn's scope, each result with its path under /workspace; --space narrows; not offered, refused",
    async () => {
      const inPlain = await addFile(s, tok("mgr"), f.spaces.S_plain, "بنود-ZETA.txt", "مخصصات القرطاسية الزنجبيلية للتدريب");
      const inSens = await addFile(s, tok("mgr"), f.spaces.S_sens, "درجات-ZETA.txt", "مخصصات القرطاسية الزنجبيلية سرية للطالب");
      await waitIngest(s, tok("mgr"), f.spaces.S_plain, inPlain);
      await waitIngest(s, tok("mgr"), f.spaces.S_sens, inSens);
      const t = await thread("mem");
      // mem reads both spaces, but this turn's scope is S_plain and mem's own.
      const r = await run("mem", t, `onespace search "مخصصات القرطاسية الزنجبيلية" --limit 10`, { scope: [f.spaces.S_plain, f.spaces.P_mem] });
      expect(r.exitCode).toBe(0);
      const hits = json(r).results as any[];
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.map((h) => h.path)).toContain(`spaces/${SPACE_NAMES.S_plain}/files/بنود-ZETA.txt`);
      for (const h of hits) expect(h.path.startsWith(`spaces/${SPACE_NAMES.S_plain}/files/`) || h.path.startsWith("spaces/مساحتي/files/")).toBe(true);
      expect(r.stdout).not.toContain("سرية");
      // The path is a real file in /workspace.
      expect((await run("mem", t, `cat '${hits.find((h) => h.file === "بنود-ZETA.txt").path}'`, { scope: [f.spaces.S_plain, f.spaces.P_mem] })).stdout).toContain("الزنجبيلية");
      // --space: one of the scope's spaces; a space outside it is refused (exit 1).
      const narrowed = await run("mem", t, `onespace search الزنجبيلية --space ${SPACE_NAMES.S_plain} --text`, { scope: [f.spaces.S_plain, f.spaces.P_mem] });
      expect(narrowed.stdout).toContain(`spaces/${SPACE_NAMES.S_plain}/files/بنود-ZETA.txt`);
      const outside = await run("mem", t, `onespace search الزنجبيلية --space ${SPACE_NAMES.S_sens}`, { scope: [f.spaces.S_plain, f.spaces.P_mem] });
      expect(outside.exitCode).toBe(1);
      expect(json(outside).status).toBe("refused");
      // A turn without search can't search from the shell either.
      const no = await run("mem", t, "onespace search الزنجبيلية", { scope: [f.spaces.S_plain], allowed: ["read"] });
      expect(no.exitCode).toBe(1);
      expect(no.outcome.refused[0].tool).toBe("search");
    },
    T,
  );

  test(
    "connectors: the list; a read runs; a write that asks becomes a card and the command says it waits; a blocked one exits 1",
    async () => {
      const t = await thread("mem");
      const scope = [await personal("mem")];
      const l = await run("mem", t, "onespace connector list", { scope });
      const c = (json(l).connectors as any[]).find((x) => x.id === connectorId);
      expect(c.tools.map((x: any) => x.name)).toContain("add_rows:emp");
      expect(c.tools.map((x: any) => x.name)).not.toContain("delete_rows:emp");
      const read = await run("mem", t, `onespace connector ${connectorId} query '{"sql": "select name from emp order by id"}'`, { scope });
      expect(json(read).result.rows.map((x: any) => x.name)).toEqual(["سارة-DB", "خالد-DB"]);
      const w = await run("mem", t, `onespace connector "الموارد البشرية" add_rows:emp '{"rows": [{"name": "جديد-CLI"}]}'`, { scope });
      expect(w.exitCode).toBe(0);
      expect(json(w).status).toBe("waiting");
      expect(w.outcome.proposals).toHaveLength(1);
      expect(w.outcome.proposals[0]).toMatchObject({ tool: "connect", args: { tool: "add_rows:emp" } });
      expect(w.outcome.lines.join("\n")).toContain("cards to approve");
      const after = await run("mem", t, `onespace connector ${connectorId} query '{"sql": "select count(*) as n from emp"}' --text`, { scope });
      expect(after.stdout).toBe("n\n2\n");
      const blocked = await run("mem", t, `onespace connector ${connectorId} delete_rows:emp '{"where": {"id": 1}}'`, { scope });
      expect(blocked.exitCode).toBe(1);
      expect(json(blocked).reason).toContain("محظورة");
      // Without connect in the turn, nothing reaches a connector.
      const none = await run("mem", t, `onespace connector ${connectorId} query '{"sql": "select 1"}'`, { scope, allowed: ["search_documents"] });
      expect(none.exitCode).toBe(1);
      // Every call is audited on the command's run.
      const audit = must(await s.call("query", "audit:list", { userId: f.ids.mem, limit: 300 }, tok("admin"))) as any[];
      expect(audit.some((x) => x.action === "tool.call" && x.detail.tool === "onespace/command" && x.detail.call === "connect" && x.detail.outcome === "needs_approval")).toBe(true);
    },
    T,
  );

  test(
    "get: a file the cap left out comes in at its path and stays; one still over the cap, or outside the scope, is refused",
    async () => {
      const mine = await personal("admin");
      const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
      await addBytes(s, tok("admin"), mine, "كبير.bin", rand(400 * 1024), "application/octet-stream");
      const big = rand(700 * 1024);
      await addBytes(s, tok("admin"), mine, "أكبر.bin", big, "application/octet-stream");
      await addBytes(s, tok("admin"), mine, "ضخم.bin", rand(1100 * 1024), "application/octet-stream");
      const t = await thread("admin");
      const want = "spaces/مساحتي/files/أكبر.bin";
      const first = await run("admin", t, "cat README.md", { scope: [mine] });
      expect(first.stdout).toContain(`${want} (0.7 MB)`);
      const g = await run("admin", t, `onespace get ${want} && sha256sum '${want}' | cut -c1-64`, { scope: [mine] });
      expect(g.exitCode).toBe(0);
      expect(g.stdout).toContain(new Bun.CryptoHasher("sha256").update(big).digest("hex"));
      // The next command's sync keeps it (and leaves the other upload out instead).
      const next = await run("admin", t, "ls spaces/مساحتي/files; cat README.md", { scope: [mine] });
      expect(next.stdout).toContain("أكبر.bin");
      expect(next.stdout).toContain("spaces/مساحتي/files/كبير.bin (0.4 MB)");
      // Over the cap even alone: refused, and it says so.
      const over = await run("admin", t, "onespace get spaces/مساحتي/files/ضخم.bin", { scope: [mine] });
      expect(over.exitCode).toBe(1);
      expect(json(over).reason).toContain("over its limit");
      // Outside the scope (another person's space, a path it can't read): the same as not there.
      const t2 = await thread("rdr");
      const other = await run("rdr", t2, "onespace get spaces/مساحتي/files/أكبر.bin", { scope: [f.spaces.S_plain] });
      expect(other.exitCode).toBe(1);
      expect(json(other).reason).toContain("may not read it");
      const sens = await run("rdr", t2, `onespace get 'spaces/${SPACE_NAMES.S_sens}/files/درجات-الطلبة-PF58.txt'`, { scope: [f.spaces.S_plain] });
      expect(sens.exitCode).toBe(1);
    },
    T,
  );

  test(
    "a made tool run as a script can't do more than its user: reads and writes go through the same checks",
    async () => {
      const L = {
        mine: must(await s.call("mutation", "lists:create", { spaceId: f.spaces.P_mem, title: "قائمتي-CLI1", columns: [{ name: "الاسم", type: "text" }] }, tok("mem"))) as string,
        shared: must(await s.call("mutation", "lists:create", { spaceId: f.spaces.S_plain, title: "قائمة-مشتركة-CLI2", columns: [{ name: "الاسم", type: "text" }] }, tok("mgr"))) as string,
        other: must(await s.call("mutation", "lists:create", { spaceId: must(await s.call("mutation", "admin:createSharedSpace", { name: "مساحة-غيري-CLI9", managerId: f.ids.out }, tok("admin"))), title: "قائمة-لا-تُكتب-CLI3", columns: [{ name: "الاسم", type: "text" }] }, tok("out"))) as string,
      };
      const code = [
        "import onespace, json",
        "a = onespace.args()",
        "out = {}",
        "for k in ('mine', 'shared', 'other'):",
        "    try:",
        "        out[k] = onespace.write('list', a[k], add=[{'الاسم': 'من-الأداة'}])",
        "    except onespace.Refused as e:",
        "        out[k] = 'refused'",
        "print(json.dumps({k: (v.get('status') if isinstance(v, dict) else v) for k, v in out.items()}))",
      ].join("\n");
      const saved = must(await s.adminRun("skills:createFromTool", { userId: f.ids.mem, name: "أدوات-CLI", title: "أدوات", description: "", instructions: "شغّل الأداة", tool: { name: "add_everywhere", description: "يضيف", parameters: { type: "object", properties: {} }, uses: { connectors: [], data: ["lists"] }, code } }));
      expect(saved.ok).toBe(true);
      const t = await thread("mem");
      const scope = [f.spaces.P_mem, f.spaces.S_plain];
      const where = (await run("mem", t, "ls me/skills/أدوات-CLI", { scope })).stdout.split("\n").find((x) => x.endsWith(".py"))!;
      const r = await run("mem", t, `python 'me/skills/أدوات-CLI/${where}' '${JSON.stringify(L)}'`, { scope });
      expect(r.exitCode).toBe(0);
      // Own space: runs (with its undo); shared: waits for «نفّذ»; a space mem isn't in: refused.
      const said = JSON.parse(r.stdout.trim().split("\n").at(-1)!);
      expect(said.shared).toBe("needs_approval");
      expect(said.other).toBe("refused");
      expect(said.mine).not.toBe("refused");
      expect(r.outcome.autoRuns).toHaveLength(1);
      expect(r.outcome.proposals).toHaveLength(1);
      expect(r.outcome.proposals[0]).toMatchObject({ tool: "update_list", args: { listId: L.shared } });
      expect(JSON.stringify(must(await s.call("query", "lists:get", { listId: L.shared }, tok("mgr"))))).not.toContain("من-الأداة");
      expect(JSON.stringify(must(await s.call("query", "lists:get", { listId: L.other }, tok("out"))))).not.toContain("من-الأداة");
      // The same script for rdr (a reader of S_plain): the shared write is refused, not proposed.
      const t2 = await thread("rdr");
      const b64 = Buffer.from(code).toString("base64");
      const copy = await run("rdr", t2, `echo ${b64} | base64 -d > .tmp/tool.py && python .tmp/tool.py '${JSON.stringify(L)}'`, { scope: [f.spaces.S_plain] });
      const theirs = JSON.parse(copy.stdout.trim().split("\n").at(-1)!);
      expect(theirs).toEqual({ mine: "refused", shared: "refused", other: "refused" });
    },
    T,
  );

  test(
    "each command's token works for that command only; a command without one has no bridge; still no network",
    async () => {
      const t = await thread("mem");
      const scope = [f.spaces.P_mem];
      const one = await run("mem", t, "onespace connector list >/dev/null && echo ok", { scope });
      expect(one.stdout).toBe("ok\n");
      // The first command's token, after it finished: refused, as the runner would forward it.
      const late = await fetch(`${s.url}/sandbox/bridge`, { method: "POST", headers: { "Content-Type": "application/json", "X-Run-Token": one.token! }, body: JSON.stringify({ op: "connectors" }) });
      expect(late.status).toBe(401);
      expect(((await late.json()) as any).status).toBe("error");
      // The next command has its own socket; nothing of the first's is left.
      const two = await run("mem", t, "ls -A /bridge", { scope });
      expect(two.stdout.trim()).toBe("bridge.sock");
      expect(two.token).not.toBe(one.token);
      const net = await run(
        "mem",
        t,
        `python -c "import socket
try:
    socket.create_connection(('1.1.1.1', 80), timeout=3); print('net')
except OSError:
    print('no-net')
try:
    socket.getaddrinfo('example.com', 80); print('dns')
except OSError:
    print('no-dns')"; command -v curl wget || echo no-tools`,
        { scope },
      );
      expect(net.stdout).toBe("no-net\nno-dns\nno-tools\n");
    },
    T,
  );
});
