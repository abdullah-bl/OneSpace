// plans/24 step 4: the `onespace` command in image 9 (feature "cli"), and a script's arguments as JSON.
// The command speaks the bridge's wire format (one JSON line per call, plans/21 §6); a fake OneSpace
// here records each call the runner forwards and answers as the app would. Needs Docker and image 9.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { loadConfig } from "../src/config";
import { dockerAvailable, imageInfo, imagePresent, setDockerHost } from "../src/docker";
import { startServer } from "../src/server";

const SECRET = "cli-secret-" + crypto.randomUUID();
const IMAGE = process.env.SANDBOX_IMAGE ?? "onespace-sandbox:9";
const ENGINE = process.env.SANDBOX_DOCKER_HOST || undefined;
setDockerHost(ENGINE);
const canRun = (await dockerAvailable()) && (await imagePresent(IMAGE)) && !!(await imageInfo(IMAGE))?.features.includes("cli");
if (!canRun) console.warn(`[cli tests] Docker or image ${IMAGE} (with cli) missing: skipped`);
const T = 90_000;

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const BIG = Buffer.from(Array.from({ length: 3 * 1024 * 1024 + 17 }, (_, i) => i % 251));
const CHUNK = 2 * 1024 * 1024;

const seen: any[] = [];
let app: ReturnType<typeof Bun.serve> | undefined;
let srv: Awaited<ReturnType<typeof startServer>> | undefined;
let base = "";

/** What OneSpace would answer, by op. */
function answer(b: any): unknown {
  if (b.op === "search") return { status: "ok", data: [{ path: "spaces/التدريب/files/خطة.pdf", textPath: "spaces/التدريب/files/خطة.pdf.md", space: "التدريب", file: "خطة.pdf", page: 2, text: "نص النتيجة" }] };
  if (b.op === "connectors") return { status: "ok", data: [{ id: "c1", name: "الموارد", kind: "sqlite", description: "الموظفون", tools: [{ name: "query", group: "read", permission: "allow", description: "SELECT" }] }] };
  if (b.op === "connect" && b.tool === "query") return { status: "ok", data: { columns: ["name"], rows: [{ name: "سارة" }], text: "" } };
  if (b.op === "connect" && b.tool === "add_rows:emp") return { status: "needs_approval", label: "يضيف صفوفاً…", message: "…" };
  if (b.op === "connect") return { status: "refused", reason: "محظورة بقرار مدير النظام" };
  if (b.op === "get") {
    const piece = BIG.subarray(b.offset, b.offset + CHUNK);
    return { status: "ok", data: { path: b.path, size: BIG.length, sha256: b.offset === 0 ? sha(BIG) : null, offset: b.offset, b64: piece.toString("base64"), done: b.offset + piece.length >= BIG.length } };
  }
  return { status: "refused", reason: "unknown" };
}

async function exec(key: string, command: string, bridge = true) {
  const res = await fetch(`${base}/sessions/${key}/exec`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({ command, ...(bridge ? { bridge: { url: `http://127.0.0.1:${app!.port}/sandbox/bridge`, token: "cli-token-" + "c".repeat(24) } } : {}) }),
  });
  return (await res.json()) as any;
}

beforeAll(async () => {
  if (!canRun) return;
  app = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const b = await req.json();
      seen.push(b);
      return Response.json(answer(b));
    },
  });
  const port = 30000 + Math.floor(Math.random() * 20000);
  srv = await startServer(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_PORT: String(port), SANDBOX_IMAGE: IMAGE, SANDBOX_INSTANCE: `cli-${port}`, SANDBOX_MAX_CONCURRENCY: "2", SANDBOX_WARM: "0", ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}) }));
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await srv?.sessions.endAll();
  srv?.stop(true);
  app?.stop(true);
});

const key = (n: string) => `${n}-${crypto.randomUUID().replaceAll("-", "")}`;

describe.skipIf(!canRun)("the onespace command (image 9)", () => {
  test(
    "search, connector list and a read: one JSON line each on the bridge; JSON out, --text plain",
    async () => {
      const k = key("cli");
      seen.length = 0;
      const s = await exec(k, `onespace search "إجازة الأمومة" --space التدريب --limit 3`);
      expect(s.exitCode).toBe(0);
      expect(JSON.parse(s.stdout)).toMatchObject({ status: "ok", results: [{ path: "spaces/التدريب/files/خطة.pdf", page: 2 }] });
      expect(seen.at(-1)).toEqual({ op: "search", query: "إجازة الأمومة", limit: 3, space: "التدريب" });
      const t = await exec(k, `onespace search 'x' --text`);
      expect(t.stdout).toBe("spaces/التدريب/files/خطة.pdf (page 2)\nنص النتيجة\n\n");
      expect(seen.at(-1)).toEqual({ op: "search", query: "x", limit: 8 });
      const l = await exec(k, "onespace connector list --text");
      expect(l.stdout).toContain("الموارد (c1, sqlite)");
      expect(l.stdout).toContain("query  [read, allow]");
      expect(seen.at(-1)).toEqual({ op: "connectors" });
      const q = await exec(k, `onespace connector الموارد query '{"sql": "select name from emp"}'`);
      expect(JSON.parse(q.stdout)).toEqual({ status: "ok", result: { columns: ["name"], rows: [{ name: "سارة" }], text: "" } });
      expect(seen.at(-1)).toEqual({ op: "connect", connector: "الموارد", tool: "query", arguments: { sql: "select name from emp" } });
      expect((await exec(k, `onespace connector الموارد query '{}' --text`)).stdout).toBe("name\nسارة\n");
    },
    T,
  );

  test(
    "a write that asks prints that it waits (exit 0); a refused one exits 1 with the reason; wrong usage exits 2",
    async () => {
      const k = key("cli");
      const w = await exec(k, `onespace connector الموارد add_rows:emp '{"rows": [{"name": "x"}]}'`);
      expect(w.exitCode).toBe(0);
      expect(JSON.parse(w.stdout)).toMatchObject({ status: "waiting" });
      expect(JSON.parse(w.stdout).message).toContain("waiting for approval");
      const r = await exec(k, `onespace connector الموارد delete_rows:emp '{"where": {"id": 1}}'; echo "exit=$?"`);
      expect(r.stdout).toContain('"status": "refused"');
      expect(r.stdout).toContain("exit=1");
      expect(r.stderr).toContain("محظورة");
      for (const bad of ["onespace", "onespace search", `onespace connector a b 'not json'`, "onespace frobnicate", "onespace search x --limit"]) {
        const u = await exec(k, `${bad}; echo "exit=$?"`);
        expect(u.stdout).toContain("exit=2");
      }
      expect((await exec(k, "onespace help")).stdout).toContain("onespace get <path>");
    },
    T,
  );

  test(
    "get: the file arrives in pieces, whole and at its path; the command's changes list it",
    async () => {
      const k = key("cli");
      seen.length = 0;
      const g = await exec(k, "onespace get /workspace/spaces/التدريب/files/كبير.bin && sha256sum spaces/التدريب/files/كبير.bin && ls -A .tmp");
      expect(g.exitCode).toBe(0);
      expect(g.stdout).toContain(`"path": "spaces/التدريب/files/كبير.bin"`);
      expect(g.stdout).toContain(sha(BIG));
      expect(seen.map((b) => b.offset)).toEqual([0, CHUNK]);
      expect(seen.every((b) => b.op === "get" && b.path === "spaces/التدريب/files/كبير.bin")).toBe(true);
      expect(g.changes.map((c: any) => c.path)).toEqual(["spaces/التدريب/files/كبير.bin"]);
      // A path outside /workspace never reaches OneSpace.
      seen.length = 0;
      const out = await exec(k, `onespace get ../etc/passwd; echo "exit=$?"`);
      expect(out.stdout).toContain("exit=1");
      expect(seen).toEqual([]);
    },
    T,
  );

  test(
    "a script takes its arguments as JSON (args()); without a bridge, onespace says so and exits 1",
    async () => {
      const k = key("cli");
      const code = `import onespace, json; print(json.dumps(onespace.args(), ensure_ascii=False))`;
      const s = await exec(k, `mkdir -p me/skills/t && printf '%s\\n' '${code}' > me/skills/t/tool.py && python me/skills/t/tool.py '{"listId": "L1", "ن": 2}'`);
      expect(s.stdout).toBe('{"listId": "L1", "ن": 2}\n');
      const none = await exec(k, `onespace search x; echo "exit=$?"`, false);
      expect(none.stdout).toContain("no connection to OneSpace");
      expect(none.stdout).toContain("exit=1");
    },
    T,
  );
});
