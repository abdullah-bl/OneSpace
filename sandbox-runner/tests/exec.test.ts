// plans/24 step 1: the shell in a session (image 8). POST /sessions/:key/exec runs `bash -lc` in the
// session's /workspace; PUT /sessions/:key/files syncs /workspace by path and sha256. Unit tests always
// run; the container tests need Docker and the image (`bun run build-image`) and skip without them. On a
// host with gVisor registered, SANDBOX_RUNTIME=auto runs them all under runsc.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { loadConfig } from "../src/config";
import { dockerAvailable, dockerEnv, imageInfo, imagePresent, setDockerHost } from "../src/docker";
import { workspacePathError } from "../src/sessions";
import { startServer } from "../src/server";

const SECRET = "exec-secret-" + crypto.randomUUID();
const IMAGE = process.env.SANDBOX_IMAGE ?? "onespace-sandbox:9";
const ENGINE = process.env.SANDBOX_DOCKER_HOST || undefined;
setDockerHost(ENGINE);
const canRun = (await dockerAvailable()) && (await imagePresent(IMAGE)) && !!(await imageInfo(IMAGE))?.features.includes("exec");
const seven = "onespace-sandbox:7";
const hasSeven = canRun && (await imagePresent(seven));
if (!canRun) console.warn(`[exec tests] Docker or image ${IMAGE} (with exec) missing: container tests skipped`);
const T = 90_000;

const servers: Awaited<ReturnType<typeof startServer>>[] = [];
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");
const key = (name: string) => `${name}-${crypto.randomUUID().replaceAll("-", "")}`;

type Opts = { files?: any[]; remove?: string[]; complete?: boolean; timeoutSeconds?: number; bridge?: { url: string; token: string }; limits?: any };

async function runner(env: Record<string, string> = {}) {
  const port = 30000 + Math.floor(Math.random() * 20000);
  const instance = `exec-${port}`;
  const srv = await startServer(
    loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_PORT: String(port), SANDBOX_IMAGE: IMAGE, SANDBOX_INSTANCE: instance, SANDBOX_MAX_CONCURRENCY: "4", SANDBOX_WARM: "0", ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}), ...env }),
  );
  servers.push(srv);
  const base = `http://127.0.0.1:${port}`;
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
  const call = async (method: string, path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method, headers, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return {
    srv,
    instance,
    exec: (k: string, command: string, o: Opts = {}) => call("POST", `/sessions/${k}/exec`, { command, ...o }),
    put: (k: string, body: { files?: any[]; remove?: string[]; complete?: boolean }) => call("PUT", `/sessions/${k}/files`, body),
    run: (k: string, code: string) => call("POST", `/sessions/${k}/run`, { code }),
    oneShot: (code: string) => call("POST", "/run", { code }),
    health: async () => (await (await fetch(`${base}/health`)).json()) as any,
  };
}

/** A file to sync, with its data. */
const file = (path: string, content: string | Buffer) => ({ path, sha256: sha(content), b64: b64(content) });

async function containers(instance: string) {
  const p = Bun.spawn(["docker", "ps", "-aq", "--filter", `label=onespace.sandbox=${instance}`], { stdout: "pipe", env: dockerEnv() });
  return (await new Response(p.stdout).text()).split(/\s+/).filter(Boolean);
}

afterAll(async () => {
  for (const s of servers) {
    await s.sessions.endAll();
    s.stop(true);
  }
});

describe("exec: paths", () => {
  test("a /workspace path is relative and stays inside", () => {
    for (const ok of ["a.txt", "spaces/x/files/تقرير.pdf", "a/b/c.d", ".hidden", "a..b"]) expect(workspacePathError(ok)).toBeNull();
    for (const bad of ["", "/etc/passwd", "../x", "a/../../x", "a/./b", "a//b", "a/", ".tmp/x", ".tmp", "x\0y", "a/" + "n".repeat(256), 5, null])
      expect(workspacePathError(bad)).not.toBeNull();
  });
});

describe.skipIf(!canRun)("exec (POST /sessions/:key/exec, PUT /sessions/:key/files)", () => {
  let r: Awaited<ReturnType<typeof runner>>;
  beforeAll(async () => {
    r = await runner();
  });

  test(
    "health: protocol 3, image 9 with exec and cli",
    async () => {
      const h = await r.health();
      expect(h.runner).toBe(3);
      expect(h.imageVersion).toBe(9);
      expect(h.features).toEqual(expect.arrayContaining(["checks", "bridge", "sessions", "exec", "cli"]));
    },
    T,
  );

  test(
    "ls, grep on Arabic text, a pipe; the tools are there; the unprivileged user in /workspace",
    async () => {
      const k = key("shell");
      const report = "# تقرير الفرع\nالمبيعات في الرياض ارتفعت\nجدة: ثابتة\n";
      const csv = "city,amount\nالرياض,120\nجدة,80\nالدمام,50\n";
      const first = await r.exec(k, "ls -1 docs; grep -n 'الرياض' docs/تقرير.md; tail -n +2 data.csv | cut -d, -f2 | awk '{s+=$1} END {print s}'", {
        files: [file("docs/تقرير.md", report), file("data.csv", csv)],
      });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ ok: true, exitCode: 0, session: "new", changes: [], stderr: "" });
      expect(first.body.synced).toMatchObject({ added: ["data.csv", "docs/تقرير.md"], replaced: [], removed: [] });
      expect(first.body.stdout).toBe("تقرير.md\n2:المبيعات في الرياض ارتفعت\n250\n");
      const tools = await r.exec(k, "for t in bash grep sed awk gawk find xargs jq file unzip sqlite3 python sort head; do command -v $t >/dev/null || echo missing $t; done; id -u; pwd; echo '{\"a\":[1,2]}' | jq -c '.a|add'; sqlite3 :memory: 'select 6*7'; file -b data.csv");
      expect(tools.body).toMatchObject({ ok: true, session: "continued" });
      const lines = tools.body.stdout.trim().split("\n");
      // No "missing …" line first: every tool is there.
      expect(lines.slice(0, 4)).toEqual(["10001", "/workspace", "3", "42"]);
      expect(lines[4]).toContain("text");
      // A failing command is a result, not an error; the session goes on.
      const fail = await r.exec(k, "grep -q nothing-here data.csv");
      expect(fail.body).toMatchObject({ ok: false, exitCode: 1, timedOut: false, session: "continued" });
      expect((await r.exec(k, "echo still")).body).toMatchObject({ ok: true, stdout: "still\n", session: "continued" });
    },
    T,
  );

  test(
    "files stay between commands; shell and Python state don't; processes don't",
    async () => {
      const k = key("state");
      await r.run(k, "v = 41");
      const one = await r.exec(k, "echo hi > a.txt; X=5; export Y=6; cd /tmp; sleep 300 & echo started");
      expect(one.body).toMatchObject({ ok: true, stdout: "started\n" });
      expect(one.body.durationMs).toBeLessThan(10_000);
      const two = await r.exec(k, `cat a.txt; echo "x=$X y=$Y"; pwd; python -c "print('v' in globals())"; ls /proc | grep -c '^[0-9]*$'`);
      const lines = two.body.stdout.trim().split("\n");
      expect(lines.slice(0, 4)).toEqual(["hi", "x= y=", "/workspace", "False"]);
      // Only the init, the session's process, this bash, ls and grep: the sleep is gone.
      expect(Number(lines[4])).toBeLessThanOrEqual(5);
      // The Python session's variables are still there for runs.
      expect((await r.run(k, "print(v)")).body).toMatchObject({ ok: true, stdout: "41\n", session: "continued" });
    },
    T,
  );

  test(
    "changes: new, changed and removed files; not .tmp/; not a file only touched; not a link",
    async () => {
      const k = key("changes");
      await r.put(k, { files: [file("keep.txt", "keep\n"), file("old.txt", "old\n"), file("same.txt", "same\n")] });
      const out = await r.exec(k, "echo new > new.txt; echo more >> keep.txt; rm old.txt; touch same.txt; mkdir -p out/deep .tmp; echo n > out/deep/f.csv; echo s > .tmp/scratch; ln -s /etc/passwd pw");
      expect(out.body.ok).toBe(true);
      const byPath = Object.fromEntries(out.body.changes.map((c: any) => [c.path, c]));
      expect(Object.keys(byPath).sort()).toEqual(["keep.txt", "new.txt", "old.txt", "out/deep/f.csv"]);
      expect(byPath["new.txt"]).toEqual({ path: "new.txt", kind: "added", size: 4, sha256: sha("new\n"), b64: b64("new\n") });
      expect(byPath["keep.txt"]).toMatchObject({ kind: "changed", size: 10, sha256: sha("keep\nmore\n"), b64: b64("keep\nmore\n") });
      expect(byPath["old.txt"]).toEqual({ path: "old.txt", kind: "removed", size: null, sha256: null });
      expect(byPath["out/deep/f.csv"]).toMatchObject({ kind: "added", size: 2 });
      expect(out.body).toMatchObject({ changesTotal: 4, changesTruncated: false });
      // The next command that changes nothing reports nothing.
      expect((await r.exec(k, "cat new.txt >/dev/null")).body.changes).toEqual([]);
      // What a Python run wrote is not the next command's change.
      await r.run(k, "open('/workspace/by-run.txt', 'w').write('r')");
      expect((await r.exec(k, "true")).body.changes).toEqual([]);
      // At most 50 listed; the total says how many.
      const many = await r.exec(k, "mkdir -p m; for i in $(seq 1 60); do echo $i > m/f$i; done");
      expect(many.body).toMatchObject({ changesTotal: 60, changesTruncated: true });
      expect(many.body.changes.length).toBe(50);
    },
    T,
  );

  test(
    "sync: only what differs; synced files are not changes; copy by sha256; missing data asked for; complete removes the rest",
    async () => {
      const k = key("sync");
      const a = "a,b\n1,2\n";
      const first = await r.put(k, { files: [file("in/a.csv", a), file("in/b.txt", "b")] });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ session: "new", added: ["in/a.csv", "in/b.txt"], replaced: [], removed: [], unchanged: 0, errors: {}, workspaceBytes: a.length + 1, workspaceFiles: 2 });
      // Synced files are the baseline: the command doesn't report them.
      expect((await r.exec(k, "cat in/a.csv")).body).toMatchObject({ stdout: a, changes: [], session: "continued" });
      // The same again, by sha256 only: nothing written.
      const again = await r.put(k, { files: [{ path: "in/a.csv", sha256: sha(a) }, { path: "in/b.txt", sha256: sha("b") }] });
      expect(again.body).toMatchObject({ session: "continued", added: [], replaced: [], unchanged: 2 });
      // A copy under another path: by sha256, no data sent.
      const copy = await r.put(k, { files: [{ path: "copy.csv", sha256: sha(a) }] });
      expect(copy.body).toMatchObject({ added: ["copy.csv"] });
      // Unknown bytes by sha256 only: 409 with the paths to send, nothing applied.
      const missing = await r.put(k, { files: [{ path: "z.csv", sha256: "0".repeat(64) }, file("y.txt", "y")] });
      expect(missing.status).toBe(409);
      expect(missing.body).toMatchObject({ reason: "missingFiles", missing: ["z.csv"], session: "continued" });
      expect((await r.exec(k, "ls y.txt 2>&1 || echo none")).body.stdout).toContain("none");
      // A new session has nothing: 409 before any container starts.
      const fresh = await r.put(key("fresh"), { files: [{ path: "a.csv", sha256: sha(a) }] });
      expect(fresh.status).toBe(409);
      expect(fresh.body).toMatchObject({ reason: "missingFiles", missing: ["a.csv"], session: "new" });
      // Changed bytes replace; data that doesn't match its sha256 is refused.
      expect((await r.put(k, { files: [file("in/b.txt", "B2")] })).body).toMatchObject({ replaced: ["in/b.txt"] });
      expect((await r.put(k, { files: [{ path: "x", sha256: sha("other"), b64: b64("x") }] })).status).toBe(400);
      // A file the command changed, synced back to the app's version: replaced, then not a change.
      await r.exec(k, "echo local > in/b.txt");
      expect((await r.put(k, { files: [file("in/b.txt", "B2")] })).body).toMatchObject({ replaced: ["in/b.txt"] });
      expect((await r.exec(k, "cat in/b.txt")).body).toMatchObject({ stdout: "B2", changes: [] });
      // remove, and complete: what isn't listed goes (the scratch folder stays).
      expect((await r.put(k, { remove: ["copy.csv", "not-there.txt"] })).body).toMatchObject({ removed: ["copy.csv"] });
      await r.exec(k, "echo s > .tmp/s; echo l > local.txt");
      const complete = await r.put(k, { files: [{ path: "in/a.csv", sha256: sha(a) }], complete: true });
      expect(complete.body).toMatchObject({ removed: ["in/b.txt", "local.txt"], unchanged: 1, workspaceFiles: 1 });
      expect((await r.exec(k, "find . -type f | sort")).body.stdout).toBe("./.tmp/s\n./in/a.csv\n");
      // A sync can come with the command.
      const withCmd = await r.exec(k, "cat n.txt", { files: [file("n.txt", "with the command")] });
      expect(withCmd.body).toMatchObject({ ok: true, stdout: "with the command", changes: [], synced: { added: ["n.txt"] } });
    },
    T,
  );

  test(
    "paths can't leave /workspace: .., absolute, the scratch, and links (to /etc) are refused",
    async () => {
      const k = key("escape");
      for (const p of ["../x", "/etc/cron.d/x", "a/../../x", ".tmp/x", "a//b"]) {
        const res = await r.put(k, { files: [file(p, "x")] });
        expect(res.status).toBe(400);
        expect(res.body.reason).toBe("badPath");
        expect(Object.keys(res.body.paths)).toEqual([p]);
      }
      expect((await r.put(k, { remove: ["../../etc/passwd"] })).status).toBe(400);
      // A link made by a command: a sync through it is refused, nothing is written there.
      await r.exec(k, "ln -s /etc etc; ln -s /tmp t; mkdir d; ln -s /etc/hostname d/h; echo plain > p");
      for (const p of ["etc/passwd", "etc/new-file", "t/x"]) {
        const res = await r.put(k, { files: [file(p, "evil")] });
        expect(res.status).toBe(400);
        expect(res.body.paths[p]).toBe("goes through a link");
      }
      expect((await r.put(k, { remove: ["etc/hostname"] })).status).toBe(400);
      expect((await r.exec(k, "ls /tmp/x 2>&1; head -c 4 /etc/passwd")).body.stdout).toContain("root");
      // Over a link at the end of a path: the link itself is replaced by the file, never followed.
      const over = await r.put(k, { files: [file("d/h", "mine")] });
      expect(over.body).toMatchObject({ replaced: [], added: ["d/h"] });
      expect((await r.exec(k, "test -L d/h && echo link || cat d/h")).body.stdout).toBe("mine");
      // A path whose folder part is a file.
      expect((await r.put(k, { files: [file("p/x", "1")] })).body.paths["p/x"]).toBe("a part of it is a file, not a folder");
    },
    T,
  );

  test(
    "no network from the shell: curl, /dev/tcp, a Python socket, DNS",
    async () => {
      const out = await r.exec(
        key("net"),
        [
          "command -v curl wget nc >/dev/null && echo has-net-tools",
          "(echo > /dev/tcp/1.1.1.1/80) 2>/dev/null && echo tcp-ok || echo tcp-blocked",
          `python -c "import socket
try:
    socket.create_connection(('1.1.1.1', 53), timeout=3); print('py-ok')
except OSError:
    print('py-blocked')"`,
          "getent hosts example.com >/dev/null && echo dns-ok || echo dns-blocked",
          `python -c "import socket
try:
    socket.getaddrinfo('example.com', 80); print('resolve-ok')
except OSError:
    print('resolve-blocked')"`,
        ].join("\n"),
        { timeoutSeconds: 30 },
      );
      expect(out.body.stdout).toBe("tcp-blocked\npy-blocked\ndns-blocked\nresolve-blocked\n");
    },
    T,
  );

  test(
    "output over the limit keeps the first and last parts and says how much was cut (whole Arabic letters)",
    async () => {
      const k = key("cut");
      const out = await r.exec(k, `python -c "print('A' * 100000)"; python -c "import sys; sys.stderr.write('ب' * 30000)"`);
      expect(out.body).toMatchObject({ ok: true, stdoutTruncated: true, stderrTruncated: true, stdoutBytes: 100001, stderrBytes: 60000 });
      expect(out.body.stdoutCutBytes).toBe(100001 - 2 * 15 * 1024);
      expect(out.body.stdout).toContain(`[... ${(100001 - 2 * 15 * 1024).toLocaleString("en-US")} bytes cut ...]`);
      expect(out.body.stdout.startsWith("A".repeat(15 * 1024))).toBe(true);
      expect(out.body.stdout.endsWith("A".repeat(1000) + "\n")).toBe(true);
      expect(out.body.stderr).not.toContain("�");
      expect(out.body.stderr).toContain("bytes cut");
      // Short output is whole.
      expect((await r.exec(k, "echo short")).body).toMatchObject({ stdout: "short\n", stdoutTruncated: false, stdoutCutBytes: 0, stdoutBytes: 6 });
    },
    T,
  );

  test(
    "a command over its time ends the session (its output so far is kept); the next one is new",
    async () => {
      const k = key("timeout");
      await r.put(k, { files: [file("kept.txt", "k")] });
      const t0 = Date.now();
      const out = await r.exec(k, "echo before; sleep 60", { timeoutSeconds: 1 });
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(out.body).toMatchObject({ ok: false, timedOut: true, sessionEnded: "timeout", session: "continued", stdout: "before\n" });
      const next = await r.exec(k, "ls");
      expect(next.body).toMatchObject({ ok: true, session: "new", stdout: "" });
      expect((await containers(r.instance)).length).toBe(r.srv.sessions.size);
    },
    T,
  );

  test(
    "/run and session runs still work on image 8; a session holds runs and commands",
    async () => {
      expect((await r.oneShot("print(6 * 7)")).body).toMatchObject({ ok: true, stdout: "42\n" });
      const k = key("mixed");
      expect((await r.run(k, "import pandas as pd\nn = 3\nopen('/output/o.txt', 'w').write('o')")).body).toMatchObject({ ok: true, session: "new" });
      expect((await r.exec(k, "echo shell")).body).toMatchObject({ ok: true, stdout: "shell\n", session: "continued" });
      const again = await r.run(k, "print(n)");
      expect(again.body).toMatchObject({ ok: true, stdout: "3\n", session: "continued" });
    },
    T,
  );
});

describe.skipIf(!canRun)("exec: the workspace size (SANDBOX_WORKSPACE_MB)", () => {
  test(
    "a sync over the limit is refused with the size; a command can't write past its tmpfs",
    async () => {
      const r = await runner({ SANDBOX_WORKSPACE_MB: "1" });
      const k = key("size");
      const big = Buffer.alloc(600 * 1024, 1);
      expect((await r.put(k, { files: [file("a.bin", big)] })).body).toMatchObject({ added: ["a.bin"], workspaceBytes: big.length, limitBytes: 1024 * 1024 });
      const over = await r.put(k, { files: [file("b.bin", Buffer.alloc(600 * 1024, 2))] });
      expect(over.status).toBe(413);
      expect(over.body).toMatchObject({ reason: "workspaceFull", bytes: 1200 * 1024, limitBytes: 1024 * 1024 });
      expect(over.body.error).toBe("the workspace would hold 1.2 MB, over its limit of 1.0 MB (SANDBOX_WORKSPACE_MB); send fewer files");
      // Removing one in the same sync makes room.
      expect((await r.put(k, { files: [file("b.bin", Buffer.alloc(600 * 1024, 2))], remove: ["a.bin"] })).body).toMatchObject({ added: ["b.bin"], removed: ["a.bin"] });
      // Over the limit in one request: refused before anything starts.
      const once = await r.put(key("size2"), { files: [file("c.bin", Buffer.alloc(2 * 1024 * 1024))] });
      expect(once.status).toBe(413);
      // The tmpfs is the limit plus the output size (20 MB by default): no more fits.
      const fill = await r.exec(k, "head -c 40M /dev/zero > .tmp/big; echo $?; df -m /workspace | tail -1 | awk '{print $2}'");
      const [code, size] = fill.body.stdout.trim().split("\n");
      expect(code).not.toBe("0");
      expect(Number(size)).toBeLessThanOrEqual(21);
    },
    T,
  );
});

describe.skipIf(!canRun)("exec: the bridge (each command's own token)", () => {
  const seen: (string | null)[] = [];
  let app: ReturnType<typeof Bun.serve> | undefined;
  beforeAll(() => {
    app = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        seen.push(req.headers.get("x-run-token"));
        return Response.json({ status: "ok", data: { token: req.headers.get("x-run-token") } });
      },
    });
  });
  afterAll(() => app?.stop(true));

  test(
    "a command's token works for that command only; the next command has no socket",
    async () => {
      const r = await runner();
      const url = `http://127.0.0.1:${app!.port}/sandbox/bridge`;
      const T1 = "cmd-one-" + "a".repeat(24);
      const T2 = "cmd-two-" + "b".repeat(24);
      const k = key("bridge");
      const call = `python -c "import onespace
try:
    print(onespace.read('list', 'L1')['token'])
except onespace.BridgeError:
    print('no bridge')"`;
      const one = await r.exec(k, call, { bridge: { url, token: T1 } });
      expect(one.body).toMatchObject({ ok: true, stdout: `${T1}\n` });
      const two = await r.exec(k, `test -S /bridge/bridge.sock && echo socket || echo no-socket; ${call}`);
      expect(two.body.stdout).toBe("no-socket\nno bridge\n");
      const three = await r.exec(k, call, { bridge: { url, token: T2 } });
      expect(three.body.stdout).toBe(`${T2}\n`);
      expect(seen).toEqual([T1, T2]);
    },
    T,
  );
});

describe.skipIf(!canRun)("exec: the warm pool and older images", () => {
  test(
    "a session from the warm pool has its /workspace",
    async () => {
      const r = await runner({ SANDBOX_WARM: "1" });
      for (let i = 0; i < 100 && r.srv.sessions.poolStatus().ready < 1; i++) await Bun.sleep(100);
      expect(r.srv.sessions.poolStatus().ready).toBe(1);
      const out = await r.exec(key("warm"), "echo w > w.txt; cat w.txt");
      expect(out.body).toMatchObject({ ok: true, stdout: "w\n", session: "new", changes: [{ path: "w.txt", kind: "added" }] });
    },
    T,
  );


  test.skipIf(!hasSeven)(
    "an image without exec refuses the shell (execUnsupported); its session runs still work",
    async () => {
      const r = await runner({ SANDBOX_IMAGE: seven });
      const out = await r.exec(key("old"), "ls");
      expect(out.status).toBe(503);
      expect(out.body.reason).toBe("execUnsupported");
      expect((await r.put(key("old"), { files: [file("a", "a")] })).body.reason).toBe("execUnsupported");
      expect((await r.run(key("old"), "print(1)")).body).toMatchObject({ ok: true, stdout: "1\n" });
    },
    T,
  );
});
