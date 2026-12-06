// plans/24 step 2: the workspace as files. The pure side (names on disk, CSV, extracted text, the cap,
// README) as unit tests; then syncWorkspace against a real onebase server and the real sandbox-runner
// with image 8 (tests/sandbox.ts), looking inside the session's /workspace with the runner's own exec.
// SANDBOX_WORKSPACE_MB is 1 here (app and runner), so the size cap is reached with small files.
// The runner tests are skipped without Docker or the image.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must } from "./harness";
import { addFile, buildFixture, FILE_NAMES, SPACE_NAMES, type Fixture } from "./fixture";
import { sandboxAvailable, startRunner, type Runner } from "./sandbox";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { addBytes, pdf, waitIngest } from "./rag-helpers";
import { capWorkspace, chatMarkdown, diskSeg, extractedText, finalizePaths, hexOfStoredSha, listCsv, pathProblem, readmeText } from "../onebase/lib/workspaceFiles";

// ---------------------------------------------------------------- pure

describe("workspace files (unit)", () => {
  test("names on disk: / becomes -, . and .. can't be names, control characters go, long names keep their extension", () => {
    expect(diskSeg("خطة/2026.pdf")).toBe("خطة-2026.pdf");
    expect(diskSeg("..")).toBe("__");
    expect(diskSeg(".")).toBe("_");
    expect(diskSeg("")).toBe("_");
    expect(diskSeg("a\u0000b\nc.txt")).toBe("abc.txt");
    const long = diskSeg("تقرير ".repeat(60) + ".pdf");
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200);
    expect(long.endsWith("….pdf")).toBe(true);
    expect(pathProblem("spaces/x/../y")).not.toBeNull();
    expect(pathProblem(".tmp/x")).not.toBeNull();
    expect(pathProblem("spaces/التدريب/files/خطة.pdf")).toBeNull();
  });

  test("finalizePaths: a path taken twice gets (2); a file can't also be a folder; bad paths are dropped", () => {
    const out = finalizePaths([{ path: "s/files/a.pdf.md" }, { path: "s/files/a.pdf.md" }, { path: "s/apps/x/a" }, { path: "s/apps/x/a/b" }, { path: "s/../etc" }]);
    expect(out.map((e) => e.path)).toEqual(["s/files/a.pdf.md", "s/files/a.pdf (2).md", "s/apps/x/a"]);
  });

  test("a list as CSV: id first, people by name, ticks, quoting; the same rows give the same bytes", () => {
    const cols = [
      { key: "c1", name: "الاسم", type: "text" },
      { key: "c2", name: "المسؤول", type: "person" },
      { key: "c3", name: "تم", type: "check" },
    ];
    const rows = [
      { order: 2, cells: { c1: 'قال "نعم", ثم', c2: "u1", c3: true } },
      { order: 1, cells: { c1: "سطر\nثان" } },
    ];
    const csv = listCsv(cols, rows, new Map([["u1", "منى"]]));
    expect(csv).toBe('id,الاسم,المسؤول,تم\nr1,"سطر\nثان",,false\nr2,"قال ""نعم"", ثم",منى,true\n');
    expect(listCsv(cols, [...rows].reverse(), new Map([["u1", "منى"]]))).toBe(csv);
  });

  test("extracted text: pages marked, the chunks' shared overlap dropped", () => {
    const a = "الفقرة الأولى طويلة وفيها كلام كثير عن الميزانية والمشتريات لهذا العام";
    const text = extractedText([
      { text: a, page: 1 },
      { text: "والمشتريات لهذا العام ثم يكمل النص", page: 1 },
      { text: "صفحة ثانية", page: 2 },
    ]);
    expect(text).toBe(`[page 1]\n\n${a}\n\nثم يكمل النص\n\n\n[page 2]\n\nصفحة ثانية\n`);
  });

  test("the cap leaves out the largest uploads first, never derived text", () => {
    const e = [
      { path: "a", size: 500, kind: "file" },
      { path: "b", size: 900, kind: "file" },
      { path: "b.md", size: 300, kind: "fileText" },
      { path: "c", size: 100, kind: "file" },
    ];
    expect(capWorkspace(e, 2000).skipped).toEqual([]);
    const { kept, skipped } = capWorkspace(e, 1000);
    expect(skipped.map((x) => x.path)).toEqual(["b"]);
    expect(kept.map((x) => x.path)).toEqual(["a", "b.md", "c"]);
    expect(capWorkspace(e, 100).kept.map((x) => x.path)).toEqual(["b.md"]);
  });

  test("README: plain English, the read-only folders, no me/ in a shared chat, what the cap left out", () => {
    const r = readmeText({ spaces: ["التدريب"], me: false, memory: true, chat: true }, [{ path: "spaces/التدريب/files/كبير.zip", size: 300 * 1024 * 1024 }], 200 * 1024 * 1024);
    expect(r).toContain("Read only: files/");
    expect(r).not.toContain("me/");
    expect(r).toContain("spaces/التدريب/files/كبير.zip (300.0 MB)");
    expect(r).toContain("onespace get <path>");
    expect(readmeText({ spaces: [], me: true, memory: false, chat: false }, [], 1)).not.toContain("memory.md");
    expect(chatMarkdown([{ role: "user", text: "سؤال" }])).toBe("## 1 · person\n\nسؤال\n");
    expect(hexOfStoredSha(Buffer.alloc(32, 1).toString("base64"))).toBe("01".repeat(32));
  });
});

// ---------------------------------------------------------------- against the runner

const HAS_SANDBOX = await sandboxAvailable();
if (!HAS_SANDBOX) console.warn("[workspace-files] Docker or the onespace-sandbox:9 image missing: runner tests skipped");

let s: Server;
let f: Fixture;
let runner: Runner | undefined;
let ai: FakeAI;
const saved = process.env.SANDBOX_WORKSPACE_MB;
const T = 120_000;

beforeAll(async () => {
  if (!HAS_SANDBOX) return;
  process.env.SANDBOX_WORKSPACE_MB = "1";
  runner = await startRunner();
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
}, 120_000);

afterAll(async () => {
  await s?.stop();
  await runner?.stop();
  ai?.stop();
  if (saved === undefined) delete process.env.SANDBOX_WORKSPACE_MB;
  else process.env.SANDBOX_WORKSPACE_MB = saved;
});

const tok = (who: string) => (f.tokens as any)[who] as string;
const thread = async (who: string, spaceId?: string, shared = false) => must(await s.call("mutation", "chat:createThread", spaceId ? { spaceId, shared } : {}, tok(who))) as string;
type Synced = { key: string; synced: number; added: string[]; replaced: string[]; removed: string[]; skipped: { path: string; size: number }[]; bytes: number; session: string; restarted: boolean; spaceIds: string[]; sensitiveSpaceIds: string[] };
const sync = async (who: string, threadId: string, spaceIds: string[], more: { fileIds?: string[]; memory?: boolean; chosenSpaceIds?: string[] } = {}) => must(await s.adminRun("workspaceFiles:sync", { userId: f.ids[who], threadId, spaceIds, ...more })) as Synced;
const record = async (who: string, key: string) => must(await s.adminRun("workspaceFiles:record", { userId: f.ids[who], key })) as { workspace: { paths: string[]; skipped: string[]; bytes: number } | null };

/** A shell command in the session (the runner's own exec, as step 3's bash will call it). */
async function sh(key: string, command: string): Promise<{ stdout: string; exitCode: number }> {
  const r = await fetch(`${runner!.url}/sessions/${key}/exec`, { method: "POST", headers: { Authorization: `Bearer ${runner!.secret}`, "Content-Type": "application/json" }, body: JSON.stringify({ command }) });
  const body: any = await r.json();
  if (!r.ok) throw new Error(`exec ${r.status}: ${JSON.stringify(body)}`);
  return body;
}
/** Every file in /workspace (not .tmp/), sorted. */
async function filesIn(key: string): Promise<string[]> {
  return (await sh(key, "find . -type f -not -path './.tmp/*' | sed 's|^\\./||' | LC_ALL=C sort")).stdout.split("\n").filter(Boolean);
}
const sorted = (x: string[]) => [...x].sort((a, b) => (Buffer.from(a) < Buffer.from(b) ? -1 : Buffer.compare(Buffer.from(a), Buffer.from(b))));
const personal = async (who: string) => (must(await s.call("query", "spaces:mine", {}, tok(who))) as any[]).find((x) => x.kind === "personal")._id as string;

describe.skipIf(!HAS_SANDBOX)("syncWorkspace against the runner (image 8)", () => {
  test(
    "a reader of two spaces has both; a space outside the scope or not readable isn't there; /workspace is exactly the list",
    async () => {
      const t = await thread("rdr");
      const r = await sync("rdr", t, [f.spaces.S_plain, f.spaces.S_every]);
      expect(r.session).toBe("new");
      const inside = await filesIn(r.key);
      expect(inside).toContain(`spaces/${SPACE_NAMES.S_plain}/files/${FILE_NAMES.S_plain}`);
      expect(inside).toContain(`spaces/${SPACE_NAMES.S_every}/files/${FILE_NAMES.S_every}`);
      expect(inside.some((p) => p.includes(SPACE_NAMES.S_sens) || p.includes(FILE_NAMES.P_mem))).toBe(false);
      expect(inside).toEqual(expect.arrayContaining(["README.md", "me/tasks.md", "chat/this.md", "skills/apps/SKILL.md", "skills/export/render.py"]));
      // The session holds exactly what the record says was sent.
      expect(sorted(inside)).toEqual(sorted((await record("rdr", r.key)).workspace!.paths));
      expect((await sh(r.key, `cat 'spaces/${SPACE_NAMES.S_plain}/files/${FILE_NAMES.S_plain}'`)).stdout).toBe("CONTENT-S_plain");
      // `out` reads only the space for everyone: a space it can't read, even named in the scope, isn't there.
      const t2 = await thread("out");
      const o = await sync("out", t2, [f.spaces.S_plain, f.spaces.S_every, f.spaces.S_sens, f.spaces.P_mem]);
      const theirs = await filesIn(o.key);
      expect(theirs).toContain(`spaces/${SPACE_NAMES.S_every}/files/${FILE_NAMES.S_every}`);
      expect(theirs.some((p) => p.includes(SPACE_NAMES.S_plain) || p.includes(SPACE_NAMES.S_sens) || p.includes(FILE_NAMES.P_mem))).toBe(false);
      expect((await sh(o.key, "grep -rl 'CONTENT-S_plain\\|CONTENT-S_sens\\|PERSONAL-CONTENT' . || true")).stdout).toBe("");
    },
    T,
  );

  test(
    "nothing changed: the second sync writes nothing (every derived file renders to the same bytes)",
    async () => {
      const t = await thread("mem");
      const scope = [f.spaces.S_plain, f.spaces.S_every, f.spaces.P_mem];
      const first = await sync("mem", t, scope);
      expect(first.added.length).toBeGreaterThan(5);
      const again = await sync("mem", t, scope);
      expect(again).toMatchObject({ session: "continued", added: [], replaced: [], removed: [] });
      expect(again.synced).toBe(first.synced);
      // A narrower scope in the same session: what left it is removed; only README (its spaces) and
      // me/tasks.md (the scope's tasks) are written again.
      const narrow = await sync("mem", t, [f.spaces.S_plain, f.spaces.P_mem]);
      expect(narrow).toMatchObject({ session: "continued", added: [] });
      expect(narrow.replaced.sort()).toEqual(["README.md", "me/tasks.md"]);
      expect(narrow.removed).toContain(`spaces/${SPACE_NAMES.S_every}/files/${FILE_NAMES.S_every}`);
      expect((await filesIn(first.key)).some((p) => p.includes(SPACE_NAMES.S_every))).toBe(false);
      // The runner lost the session (idle, its restart): the app's record is stale, the 409 sends the bytes again.
      await fetch(`${runner!.url}/sessions/${first.key}`, { method: "DELETE", headers: { Authorization: `Bearer ${runner!.secret}` } });
      const back = await sync("mem", t, scope);
      expect(back).toMatchObject({ session: "new", restarted: true });
      expect(back.synced).toBe(first.synced);
      expect(await filesIn(first.key)).toContain(`spaces/${SPACE_NAMES.S_every}/files/${FILE_NAMES.S_every}`);
    },
    T,
  );

  test(
    "a sensitive space loads only when picked (a chat in it, or @), and loading it is audited, as opening one is",
    async () => {
      const general = await thread("rdr");
      const off = await sync("rdr", general, [f.spaces.S_sens]);
      expect((await filesIn(off.key)).some((p) => p.startsWith(`spaces/${SPACE_NAMES.S_sens}/`))).toBe(false);
      expect(off.sensitiveSpaceIds).toEqual([]);
      expect((await sh(off.key, "cat README.md")).stdout).toContain("Sensitive spaces not loaded here");
      const mentioned = await sync("rdr", general, [f.spaces.S_sens], { chosenSpaceIds: [f.spaces.S_sens] });
      expect(await filesIn(mentioned.key)).toContain(`spaces/${SPACE_NAMES.S_sens}/files/${FILE_NAMES.S_sens}`);
      const t = await thread("rdr", f.spaces.S_sens);
      const r = await sync("rdr", t, [f.spaces.S_sens]);
      expect(await filesIn(r.key)).toContain(`spaces/${SPACE_NAMES.S_sens}/files/${FILE_NAMES.S_sens}`);
      const audit = must(await s.call("query", "audit:list", { limit: 1000 }, tok("admin"))) as any[];
      expect(audit.some((x) => x.action === "sandbox.workspace.load" && x.resourceId === f.spaces.S_sens && x.userId === f.ids.rdr)).toBe(true);
    },
    T,
  );

  test(
    "a space's tasks are in spaces/<s>/tasks.md for its members, overdue marked, and read only",
    async () => {
      const due = Date.UTC(2020, 0, 2);
      must(await s.call("mutation", "tasks:create", { spaceId: f.spaces.S_plain, title: "مهمة متأخرة WT-LATE", due, assigneeIds: [f.ids.mem] }, tok("mgr")));
      const t = await thread("mem");
      const r = await sync("mem", t, [f.spaces.S_plain]);
      const text = (await sh(r.key, `cat 'spaces/${SPACE_NAMES.S_plain}/tasks.md'`)).stdout;
      expect(text).toContain("مهمة متأخرة WT-LATE");
      expect(text).toContain("due: 2020-01-02 (overdue)");
      expect((await sh(r.key, "grep -c tasks.md README.md")).stdout.trim()).not.toBe("0");
    },
    T,
  );

  test(
    "chosen files narrow files/ to them",
    async () => {
      const a = await addFile(s, tok("mem"), f.spaces.S_plain, "مختار-CH1.txt", "CHOSEN-ONE");
      await addFile(s, tok("mem"), f.spaces.S_plain, "غير-مختار-CH2.txt", "NOT-CHOSEN");
      const t = await thread("mem");
      const r = await sync("mem", t, [f.spaces.S_plain], { fileIds: [a] });
      const inside = await filesIn(r.key);
      expect(inside.filter((p) => p.includes("/files/"))).toEqual([`spaces/${SPACE_NAMES.S_plain}/files/مختار-CH1.txt`]);
      expect((await sh(r.key, "grep -rl NOT-CHOSEN . || true")).stdout).toBe("");
    },
    T,
  );

  test(
    "losing access: a deleted file and a space the person left are gone on the next sync",
    async () => {
      must(await s.call("mutation", "spaces:addMember", { spaceId: f.spaces.S_plain, userId: f.ids.tmp, role: "member" }, tok("mgr")));
      const gone = await addFile(s, tok("tmp"), f.spaces.S_plain, "يحذف-DL1.txt", "DELETE-ME");
      const t = await thread("tmp");
      const scope = [f.spaces.S_plain, await personal("tmp")];
      const r = await sync("tmp", t, scope);
      const path = `spaces/${SPACE_NAMES.S_plain}/files/يحذف-DL1.txt`;
      expect(await filesIn(r.key)).toContain(path);
      must(await s.call("mutation", "files:remove", { fileId: gone }, tok("tmp")));
      const after = await sync("tmp", t, scope);
      expect(after).toMatchObject({ session: "continued" });
      expect(after.removed).toContain(path);
      expect(await filesIn(r.key)).not.toContain(path);
      // Removed from the space: the session ends (plans/23) and the next sync has nothing of it.
      must(await s.call("mutation", "spaces:removeMember", { spaceId: f.spaces.S_plain, userId: f.ids.tmp }, tok("mgr")));
      await Bun.sleep(500);
      const later = await sync("tmp", t, scope);
      const inside = await filesIn(later.key);
      expect(inside.some((p) => p.includes(SPACE_NAMES.S_plain))).toBe(false);
      expect(inside).toContain("README.md");
    },
    T,
  );

  test(
    "a changed list, output and memory change their file and its sha256",
    async () => {
      const t = await thread("mem");
      const scope = [f.spaces.S_plain, await personal("mem")];
      const listId = must(await s.call("mutation", "lists:create", { spaceId: f.spaces.S_plain, title: "متابعة/الدورات", columns: [{ name: "الاسم", type: "text" }, { name: "الدرجة", type: "number" }] }, tok("mem")));
      const list = must(await s.call("query", "lists:get", { listId }, tok("mem")));
      const [cName, cScore] = list.list?.columns ?? list.columns;
      must(await s.call("mutation", "lists:addRow", { listId, cells: { [cName.key]: "سارة", [cScore.key]: 90 } }, tok("mem")));
      const art = must(await s.call("mutation", "artifacts:create", { title: "تقرير الحضور", kind: "markdown", content: "# النسخة الأولى\n", spaceId: f.spaces.S_plain }, tok("mem")));
      const artifactId = typeof art === "string" ? art : art.artifactId ?? art.id;
      must(await s.call("mutation", "memory:add", { text: "أفضّل التاريخ الهجري WSMEM-1", kind: "preference" }, tok("mem")));
      const r = await sync("mem", t, scope);
      const listPath = `spaces/${SPACE_NAMES.S_plain}/lists/متابعة-الدورات.csv`;
      const outPath = `spaces/${SPACE_NAMES.S_plain}/outputs/تقرير الحضور.md`;
      expect((await sh(r.key, `cat '${listPath}'`)).stdout).toBe("id,الاسم,الدرجة\nr1,سارة,90\n");
      expect((await sh(r.key, `cat '${outPath}'`)).stdout).toBe("# النسخة الأولى\n");
      expect((await sh(r.key, "cat me/memory.md")).stdout).toContain("WSMEM-1");
      const shaOf = async (p: string) => (await sh(r.key, `sha256sum '${p}' | cut -c1-64`)).stdout.trim();
      const before = { list: await shaOf(listPath), out: await shaOf(outPath), mem: await shaOf("me/memory.md") };

      must(await s.call("mutation", "lists:addRow", { listId, cells: { [cName.key]: "أحمد", [cScore.key]: 80 } }, tok("mem")));
      must(await s.call("mutation", "artifacts:edit", { artifactId, content: "# النسخة الثانية\n", baseVersion: 1 }, tok("mem")));
      must(await s.call("mutation", "memory:add", { text: "اسمي في التقارير منى WSMEM-2", kind: "fact" }, tok("mem")));
      const again = await sync("mem", t, scope);
      expect(again.session).toBe("continued");
      expect(again.replaced).toEqual(expect.arrayContaining([listPath, outPath, "me/memory.md"]));
      expect((await sh(r.key, `cat '${listPath}'`)).stdout).toBe("id,الاسم,الدرجة\nr1,سارة,90\nr2,أحمد,80\n");
      expect((await sh(r.key, `cat '${outPath}'`)).stdout).toBe("# النسخة الثانية\n");
      expect((await sh(r.key, "cat me/memory.md")).stdout).toContain("WSMEM-2");
      expect(await shaOf(listPath)).not.toBe(before.list);
      expect(await shaOf(outPath)).not.toBe(before.out);
      expect(await shaOf("me/memory.md")).not.toBe(before.mem);
      // Memory off: no memory.md at all.
      const off = await sync("mem", t, scope, { memory: false });
      expect(off.removed).toContain("me/memory.md");
    },
    T,
  );

  test(
    "a PDF has its extracted text beside it, and grep finds it",
    async () => {
      const fileId = await addBytes(s, tok("mem"), f.spaces.S_plain, "ميزانية 2026.pdf", pdf([["Budget line ALPHA-77 for training"], ["Second page BETA-88"]]), "application/pdf");
      await waitIngest(s, tok("mem"), f.spaces.S_plain, fileId);
      const t = await thread("mem");
      const r = await sync("mem", t, [f.spaces.S_plain]);
      const base = `spaces/${SPACE_NAMES.S_plain}/files/ميزانية 2026.pdf`;
      const inside = await filesIn(r.key);
      expect(inside).toContain(base);
      expect(inside).toContain(`${base}.md`);
      expect((await sh(r.key, "grep -rl --include='*.md' ALPHA-77 spaces")).stdout.trim()).toBe(`${base}.md`);
      expect((await sh(r.key, `cat '${base}.md'`)).stdout).toContain("[page 2]");
      expect((await sh(r.key, `head -c 5 '${base}'`)).stdout).toBe("%PDF-");
    },
    T,
  );

  test(
    "a shared chat has no me/ and no personal space; it has the chat",
    async () => {
      const t = await thread("mgr", f.spaces.S_plain, true);
      const r = await sync("mem", t, [f.spaces.S_plain, f.spaces.P_mem]);
      const inside = await filesIn(r.key);
      expect(inside.some((p) => p.startsWith("me/"))).toBe(false);
      expect(inside.some((p) => p.startsWith("spaces/مساحتي/"))).toBe(false);
      expect(inside).toContain("chat/this.md");
      expect(inside).toContain(`spaces/${SPACE_NAMES.S_plain}/files/${FILE_NAMES.S_plain}`);
      expect((await sh(r.key, "cat README.md")).stdout).not.toContain("me/memory.md");
    },
    T,
  );

  test(
    "over SANDBOX_WORKSPACE_MB the largest uploads are left out and README lists them",
    async () => {
      const mine = await personal("admin");
      const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
      await addBytes(s, tok("admin"), mine, "كبير.bin", rand(400 * 1024), "application/octet-stream");
      await addBytes(s, tok("admin"), mine, "أكبر.bin", rand(700 * 1024), "application/octet-stream");
      const t = await thread("admin");
      const r = await sync("admin", t, [mine]);
      expect(r.skipped.map((x) => x.path)).toEqual(["spaces/مساحتي/files/أكبر.bin"]);
      const inside = await filesIn(r.key);
      expect(inside).toContain("spaces/مساحتي/files/كبير.bin");
      expect(inside).not.toContain("spaces/مساحتي/files/أكبر.bin");
      const readme = (await sh(r.key, "cat README.md")).stdout;
      expect(readme).toContain("spaces/مساحتي/files/أكبر.bin (0.7 MB)");
      expect(readme).toContain("onespace get");
      expect(r.bytes).toBeLessThanOrEqual(1024 * 1024);
      expect((await record("admin", r.key)).workspace!.skipped).toEqual(["spaces/مساحتي/files/أكبر.bin"]);
    },
    T,
  );

  test(
    "odd names (.., /, Arabic, the same name twice) stay inside /workspace, and nothing outside the scope appears",
    async () => {
      const mine = await personal("mem");
      await addFile(s, tok("mem"), mine, "..", "DOTDOT-NAME");
      await addFile(s, tok("mem"), mine, "../../etc/passwd", "TRAVERSAL-NAME");
      await addFile(s, tok("mem"), mine, "تقرير.txt", "FIRST-REPORT");
      await addFile(s, tok("mem"), mine, "تقرير.txt", "SECOND-REPORT");
      must(await s.call("mutation", "lists:create", { spaceId: mine, title: "..", columns: [{ name: "x", type: "text" }] }, tok("mem")));
      must(await s.call("mutation", "lists:create", { spaceId: mine, title: "a/../b", columns: [{ name: "x", type: "text" }] }, tok("mem")));
      const t = await thread("mem");
      const r = await sync("mem", t, [mine, f.spaces.S_plain]);
      const inside = await filesIn(r.key);
      // The tree's names (workspaceTree: " (2)" after the name), "/" in a name as "_" (files) or "-" (lists).
      expect(inside).toEqual(expect.arrayContaining(["spaces/مساحتي/files/تقرير.txt", "spaces/مساحتي/files/تقرير.txt (2)", "spaces/مساحتي/files/__", "spaces/مساحتي/files/.._.._etc_passwd", "spaces/مساحتي/lists/a-..-b.csv"]));
      expect((await sh(r.key, "cat 'spaces/مساحتي/files/تقرير.txt (2)'")).stdout).toBe("SECOND-REPORT");
      for (const p of inside) {
        expect(p.split("/").some((x) => x === ".." || x === "." || x === "")).toBe(false);
        expect(/^(spaces\/[^/]+\/(files|lists|outputs|apps|skills|memory\.md|tasks\.md)|me\/|skills\/|chat\/this\.md$|README\.md$)/.test(p)).toBe(true);
      }
      // Every name is a real file under /workspace (no link out), and the traversal names are inside.
      expect((await sh(r.key, "find . -type l | wc -l")).stdout.trim()).toBe("0");
      expect((await sh(r.key, "grep -rl 'TRAVERSAL-NAME\\|DOTDOT-NAME' . | LC_ALL=C sort")).stdout.split("\n").filter(Boolean).every((p) => p.startsWith("./spaces/مساحتي/files/"))).toBe(true);
      // Not in the scope: S_sens's file, S_every's file, and nobody else's personal space.
      expect((await sh(r.key, "grep -rl 'CONTENT-S_sens\\|CONTENT-S_every' . || true")).stdout).toBe("");
      expect(inside.some((p) => p.includes(SPACE_NAMES.S_sens) || p.includes(SPACE_NAMES.S_every))).toBe(false);
    },
    T,
  );
});
