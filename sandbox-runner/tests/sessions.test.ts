// plans/23 step 3: sessions in the runner. Unit tests always run; the container tests need Docker and
// the image (`bun run build-image`) and skip without them. On a host with gVisor registered,
// SANDBOX_RUNTIME=auto runs them all under runsc.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { dockerAvailable, dockerEnv, expectations, imagePresent, resolveRuntime, setDockerHost } from "../src/docker";
import { SESSION_KEY, parseMemUsage } from "../src/sessions";
import { startServer } from "../src/server";

const SECRET = "sessions-secret-" + crypto.randomUUID();
const IMAGE = process.env.SANDBOX_IMAGE ?? "onespace-sandbox:9";
const ENGINE = process.env.SANDBOX_DOCKER_HOST || undefined;
setDockerHost(ENGINE);
const canRun = (await dockerAvailable()) && (await imagePresent(IMAGE));
if (!canRun) console.warn(`[sessions tests] Docker or image ${IMAGE} missing: container tests skipped`);
const T = 90_000;

type Srv = Awaited<ReturnType<typeof startServer>>;
const servers: Srv[] = [];

/** A runner of its own (own port, own instance label) with these settings. No warm pool unless asked
 *  (SANDBOX_WARM): the tests before the pool's own count containers as sessions. */
async function runner(env: Record<string, string> = {}) {
  const port = 30000 + Math.floor(Math.random() * 20000);
  const instance = env.SANDBOX_INSTANCE ?? `sess-${port}`;
  const srv = await startServer(
    loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_PORT: String(port), SANDBOX_IMAGE: IMAGE, SANDBOX_INSTANCE: instance, SANDBOX_MAX_CONCURRENCY: "4", SANDBOX_WARM: "0", ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}), ...env }),
  );
  servers.push(srv);
  const base = `http://127.0.0.1:${port}`;
  const auth = { Authorization: `Bearer ${SECRET}` };
  return {
    srv,
    base,
    instance,
    async run(key: string, code: string, opts: { files?: ({ name: string; content: string } | { name: string; sha256: string })[]; limits?: any; bridge?: { url: string; token: string } } = {}) {
      const res = await fetch(`${base}/sessions/${key}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify({
          code,
          files: (opts.files ?? []).map((f) => ("content" in f ? { name: f.name, b64: Buffer.from(f.content).toString("base64") } : f)),
          limits: opts.limits,
          ...(opts.bridge ? { bridge: opts.bridge } : {}),
        }),
      });
      return { status: res.status, body: (await res.json()) as any };
    },
    async list() {
      return (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as any;
    },
    async del(key: string) {
      return fetch(`${base}/sessions/${key}`, { method: "DELETE", headers: auth });
    },
    async health() {
      return (await (await fetch(`${base}/health`)).json()) as any;
    },
  };
}

afterAll(async () => {
  for (const s of servers) {
    await s.sessions.endAll();
    s.stop(true);
  }
});

const key = (name: string) => `${name}-${crypto.randomUUID().replaceAll("-", "")}`;

async function containers(instance: string) {
  const p = Bun.spawn(["docker", "ps", "-aq", "--filter", `label=onespace.sandbox=${instance}`], { stdout: "pipe", env: dockerEnv() });
  return (await new Response(p.stdout).text()).split(/\s+/).filter(Boolean);
}

const lastJson = (stdout: string) => JSON.parse(stdout.trim().split("\n").pop()!);

describe("sessions: settings and parts", () => {
  test("defaults: 20 minutes idle, 2 hours of age, 8 sessions; each settable", () => {
    const d = loadConfig({ SANDBOX_SECRET: SECRET });
    expect(d.sessions).toMatchObject({ idleMs: 20 * 60_000, maxAgeMs: 2 * 60 * 60_000, max: 8, warm: 2 });
    expect(d.sessions.diskMb).toBe(d.maxInputMb + d.ceilings.outputMb);
    const c = loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_SESSION_IDLE_MS: "1000", SANDBOX_SESSION_MAX_AGE_MS: "5000", SANDBOX_MAX_SESSIONS: "3", SANDBOX_SESSION_DISK_MB: "7", SANDBOX_WORKSPACE_MB: "50" });
    expect(c.sessions).toEqual({ idleMs: 1000, maxAgeMs: 5000, max: 3, diskMb: 7, warm: 2, workspaceMb: 50 });
    // plans/24: /workspace holds up to 200 MB from the app by default.
    expect(d.sessions.workspaceMb).toBe(200);
    // SANDBOX_WARM: 0 turns the pool off; a bad value keeps the default.
    expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_WARM: "0" }).sessions.warm).toBe(0);
    expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_WARM: "5" }).sessions.warm).toBe(5);
    expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_WARM: "-1" }).sessions.warm).toBe(2);
    expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_INSTANCE: "a b/c" }).instance).toBe("a_b_c");
  });
  test("a session key is an opaque hash, nothing else", () => {
    expect(SESSION_KEY.test("a".repeat(64))).toBe(true);
    expect(SESSION_KEY.test("Ab_-09".repeat(4))).toBe(true);
    for (const bad of ["short", "x".repeat(129), "has space in it here", "../../../etc/passwd/x", "ws:chat:person-123456"]) expect(SESSION_KEY.test(bad)).toBe(false);
  });
  test("docker stats memory → bytes", () => {
    expect(parseMemUsage("45.5MiB / 512MiB")).toBe(Math.round(45.5 * 1024 * 1024));
    expect(parseMemUsage("1.2GB / 2GB")).toBe(1.2e9);
    expect(parseMemUsage("0B / 0B")).toBe(0);
    expect(parseMemUsage("--")).toBeNull();
  });
});

describe.skipIf(!canRun)("sessions (POST /sessions/:key/run)", () => {
  let r: Awaited<ReturnType<typeof runner>>;
  beforeAll(async () => {
    r = await runner();
  });

  test(
    "two runs in one session share a variable; another key doesn't see it",
    async () => {
      const a = key("share");
      const first = await r.run(a, "x = 41\nimport os\nmarker = os.getpid()");
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ ok: true, session: "new", image: IMAGE });
      const second = await r.run(a, "x += 1\nprint(x)");
      expect(second.body).toMatchObject({ ok: true, session: "continued", stdout: "42\n" });
      const other = await r.run(key("other"), "print('x' in globals())");
      expect(other.body).toMatchObject({ ok: true, session: "new", stdout: "False\n" });
      // Like a notebook: a last line that is an expression shows its value; an error says what it is.
      expect((await r.run(a, "x * 2")).body.stdout).toBe("84\n");
      const err = await r.run(a, "y = 1\nundefined_name");
      expect(err.body).toMatchObject({ ok: false, exitCode: 1, exception: "NameError: name 'undefined_name' is not defined", session: "continued" });
      expect(err.body.stderr).toContain("<cell");
      expect(err.body.stderr).not.toContain("entry.py");
      // An error doesn't end the session: what ran before it stays.
      expect((await r.run(a, "print(x, y)")).body).toMatchObject({ ok: true, stdout: "42 1\n", session: "continued" });
      // sys.exit doesn't end it either.
      expect((await r.run(a, "import sys\nsys.exit(3)")).body).toMatchObject({ ok: false, exitCode: 3 });
      expect((await r.run(a, "print(x)")).body).toMatchObject({ stdout: "42\n", session: "continued" });
    },
    T,
  );

  test(
    "runs into one session are serialized",
    async () => {
      const k = key("serial");
      const [a, b] = await Promise.all([r.run(k, "import time\ntime.sleep(1)\nv = 'set'"), (async () => (await Bun.sleep(100), r.run(k, "print(v)")))()]);
      expect(a.body).toMatchObject({ ok: true, session: "new" });
      expect(b.body).toMatchObject({ ok: true, session: "continued", stdout: "set\n" });
    },
    T,
  );

  test(
    "a run that times out ends the session; the next run says new",
    async () => {
      const k = key("timeout");
      await r.run(k, "kept = 1");
      const t0 = Date.now();
      const out = await r.run(k, "while True:\n    pass", { limits: { timeoutMs: 1500 } });
      expect(Date.now() - t0).toBeLessThan(1500 + 8000);
      expect(out.body).toMatchObject({ ok: false, timedOut: true, sessionEnded: "timeout", session: "continued" });
      const next = await r.run(k, "print('kept' in globals())");
      expect(next.body).toMatchObject({ ok: true, session: "new", stdout: "False\n" });
      // No container left over from the ended session: one per live session.
      expect((await containers(r.instance)).length).toBe(r.srv.sessions.size);
    },
    T,
  );

  test(
    "files sent once are reused by sha256; a file the session doesn't have is asked for by name",
    async () => {
      const k = key("files");
      const content = "a,b\n1,2\n";
      const first = await r.run(k, "print(open('/input/d.csv').read(), end='')", { files: [{ name: "d.csv", content }] });
      expect(first.body).toMatchObject({ ok: true, stdout: content, received: ["d.csv"] });
      const sha = first.body.inputs[0].sha256;
      // Only its hash this time: nothing is sent, nothing written.
      const again = await r.run(k, "print(open('/input/d.csv').read(), end='')", { files: [{ name: "d.csv", sha256: sha }] });
      expect(again.body).toMatchObject({ ok: true, stdout: content, received: [] });
      // The same bytes under another name: copied inside the session.
      const copy = await r.run(k, "import os\nprint(sorted(os.listdir('/input')))", { files: [{ name: "copy.csv", sha256: sha }] });
      expect(copy.body).toMatchObject({ received: ["copy.csv"], stdout: "['copy.csv', 'd.csv']\n" });
      // A changed file under the same name replaces it.
      const changed = await r.run(k, "print(open('/input/d.csv').read(), end='')", { files: [{ name: "d.csv", content: "new\n" }] });
      expect(changed.body).toMatchObject({ stdout: "new\n", received: ["d.csv"] });
      expect(changed.body.inputs.map((f: any) => f.name).sort()).toEqual(["copy.csv", "d.csv"]);
      // A hash the session doesn't have: 409 with the names to send, before anything runs.
      const missing = await r.run(k, "print('ran')", { files: [{ name: "z.csv", sha256: "0".repeat(64) }] });
      expect(missing.status).toBe(409);
      expect(missing.body).toMatchObject({ reason: "missingFiles", missing: ["z.csv"], session: "continued" });
      // A key with no session has no files: the app sends them with their data.
      const fresh = await r.run(key("fresh"), "print(1)", { files: [{ name: "d.csv", sha256: sha }] });
      expect(fresh.status).toBe(409);
      expect(fresh.body).toMatchObject({ reason: "missingFiles", session: "new" });
      // The session's /input is read-only to the code.
      expect((await r.run(k, "try:\n    open('/input/x', 'w')\n    print('wrote')\nexcept OSError:\n    print('read-only')")).body.stdout).toBe("read-only\n");
    },
    T,
  );

  test(
    "/output: only the files new or changed since the last run come back",
    async () => {
      const k = key("outputs");
      const w = (pairs: [string, string][]) => pairs.map(([n, c]) => `open('/output/${n}', 'w').write(${JSON.stringify(c)})`).join("\n") + "\nNone";
      const one = await r.run(k, w([["a.txt", "a"], ["b.txt", "b"]]));
      expect(one.body.files.map((f: any) => f.name).sort()).toEqual(["a.txt", "b.txt"]);
      const two = await r.run(k, w([["a.txt", "a"], ["b.txt", "b2"], ["c.txt", "c"]]));
      expect(two.body.files.map((f: any) => f.name).sort()).toEqual(["b.txt", "c.txt"]);
      expect(Buffer.from(two.body.files.find((f: any) => f.name === "b.txt").b64, "base64").toString()).toBe("b2");
      const three = await r.run(k, "import os\nos.remove('/output/a.txt')");
      expect(three.body.files).toEqual([]);
      expect(three.body.removed).toEqual(["a.txt"]);
      expect((await r.run(k, "print(1)")).body).toMatchObject({ files: [], removed: [] });
    },
    T,
  );

  test(
    "still no network inside a session; the isolation holds",
    async () => {
      const k = key("net");
      const out = await r.run(
        k,
        `import json, os, socket
res = {}
res["ifaces"] = sorted(n for _, n in socket.if_nameindex())
def tcp(host, port):
    try:
        s = socket.create_connection((host, port), timeout=3); s.close(); return "connected"
    except Exception as e:
        return type(e).__name__
res["internet"] = tcp("1.1.1.1", 443)
res["host_runner"] = tcp("127.0.0.1", ${new URL(r.base).port})
res["docker_bridge"] = tcp("172.17.0.1", ${new URL(r.base).port})
try:
    socket.gethostbyname("example.com"); res["dns"] = "resolved"
except Exception as e:
    res["dns"] = type(e).__name__
res["uid"] = os.getuid()
res["mounts"] = sorted({l.split()[1] for l in open("/proc/mounts") if l.split()[1].startswith(("/input", "/code", "/output", "/tmp", "/session", "/bridge"))})
res["ro"] = {m: "ro" in o.split(",") for _, m, _, o, *_ in (l.split() for l in open("/proc/mounts")) if m in ("/input", "/session", "/bridge", "/")}
res["session_writable"] = os.access("/session", os.W_OK)
print(json.dumps(res))`,
      );
      const res = lastJson(out.body.stdout);
      expect(res.ifaces).toEqual(["lo"]);
      for (const k of ["internet", "host_runner", "docker_bridge"]) expect(res[k]).not.toBe("connected");
      expect(res.dns).not.toBe("resolved");
      expect(res.uid).toBe(10001);
      expect(res.mounts).toEqual(["/bridge", "/input", "/output", "/session", "/tmp"]);
      expect(res.ro).toEqual({ "/": true, "/input": true, "/session": true, "/bridge": true });
      expect(res.session_writable).toBe(false);
    },
    T,
  );

  test(
    "a session keeps variables, not processes: what a run leaves running is killed after it",
    async () => {
      const k = key("procs");
      const one = await r.run(k, "import subprocess\np = subprocess.Popen(['sleep', '60'])\nprint(p.pid > 0)");
      expect(one.body.stdout).toBe("True\n");
      // Gone, and reaped (no zombie left counting against the pids limit).
      const two = await r.run(
        k,
        "import os\ndef state(pid):\n    try:\n        return open(f'/proc/{pid}/stat').read().rsplit(') ', 1)[1][0]\n    except OSError:\n        return 'gone'\nprint(state(p.pid), [x for x in os.listdir('/proc') if x.isdigit() and state(x) == 'Z'])",
      );
      expect(two.body).toMatchObject({ ok: true, session: "continued", stdout: "gone []\n" });
    },
    T,
  );

  test(
    "a fork bomb is contained in a session too",
    async () => {
      const k = key("fork");
      await r.run(k, "kept = 'yes'", { limits: { pids: 32, timeoutMs: 10_000 } });
      const out = await r.run(
        k,
        "import os\nn = 0\nerr = None\ntry:\n    for _ in range(10000):\n        if os.fork() == 0:\n            import time; time.sleep(30); os._exit(0)\n        n += 1\nexcept OSError as e:\n    err = type(e).__name__\nprint(n, err)",
        { limits: { timeoutMs: 10_000 } },
      );
      expect(out.status).toBe(200);
      if (out.body.sessionEnded) {
        // Under gVisor the bomb fills the pids cgroup gVisor's own threads share, and the sandbox
        // exits (see runner.test.ts): the session ends, nothing else is touched, the next run is new.
        expect(out.body.runtime).toBe("runsc");
        expect(out.body).toMatchObject({ ok: false, sessionEnded: "exited" });
        expect((await r.run(k, "print('kept' in globals())")).body).toMatchObject({ ok: true, session: "new", stdout: "False\n" });
      } else {
        const [n, err] = out.body.stdout.trim().split(" ");
        expect(n).toMatch(/^\d+$/);
        expect(Number(n)).toBeLessThan(32);
        expect(err).not.toBe("None");
        // The children were killed after the run (a session keeps variables, not processes).
        const after = await r.run(k, "import os\nprint(kept, len([p for p in os.listdir('/proc') if p.isdigit()]))");
        expect(after.body.session).toBe("continued");
        const [kept, procs] = after.body.stdout.trim().split(" ");
        expect(kept).toBe("yes");
        expect(Number(procs)).toBeLessThanOrEqual(3);
      }
      expect((await containers(r.instance)).length).toBe(r.srv.sessions.size);
    },
    T,
  );

  test(
    "a memory bomb ends the session; the next run says new",
    async () => {
      const k = key("oom");
      await r.run(k, "kept = 1", { limits: { memoryMb: 256 } });
      const out = await r.run(k, "chunks = []\nwhile True:\n    chunks.append(bytearray(16 * 1024 * 1024))", { limits: { timeoutMs: 30_000 } });
      expect(out.body.ok).toBe(false);
      expect(out.body.timedOut).toBe(false);
      expect(["oom", "exited"]).toContain(out.body.sessionEnded);
      const next = await r.run(k, "print('kept' in globals())");
      expect(next.body).toMatchObject({ ok: true, session: "new", stdout: "False\n" });
    },
    T,
  );

  test(
    "Arabic in charts works as in one-shot runs; import onespace works",
    async () => {
      const out = await r.run(
        key("arabic"),
        [
          "import json, matplotlib.pyplot as plt, onespace, matplotlib",
          "fig, ax = plt.subplots()",
          "t = ax.set_title('تطور الراتب (ريال) 7%')",
          "res = {'shaped': any(0xFE70 <= ord(c) <= 0xFEFF for c in t.get_text()), 'base_left': any(0x0600 <= ord(c) <= 0x06FF for c in t.get_text())}",
          "pre = onespace.ar('الراتب')",
          "res['twice'] = ax.set_xlabel(pre).get_text() == pre",
          "res['family'] = list(matplotlib.rcParams['font.family'])",
          "fig.savefig('/output/a.png')",
          "print(json.dumps(res))",
        ].join("\n"),
      );
      expect(out.body.ok).toBe(true);
      expect(lastJson(out.body.stdout)).toEqual({ shaped: true, base_left: false, twice: true, family: ["Noto Sans Arabic", "DejaVu Sans"] });
      expect(out.body.files.map((f: any) => f.name)).toEqual(["a.png"]);
    },
    T,
  );

  test(
    "DELETE ends a session; GET /sessions shows key, age, idle and memory, and nothing of its content",
    async () => {
      const k = key("listed");
      await r.run(k, "secret_value = 'do-not-list-me'");
      const list = await r.list();
      const mine = list.sessions.find((s: any) => s.key === k);
      expect(mine).toBeTruthy();
      expect(Object.keys(mine).sort()).toEqual(["ageMs", "busy", "idleMs", "key", "memoryBytes", "memoryLimitBytes", "runs"]);
      expect(mine.busy).toBe(false);
      expect(mine.ageMs).toBeGreaterThanOrEqual(mine.idleMs);
      expect(mine.memoryBytes === null || mine.memoryBytes > 0).toBe(true);
      expect(list.max).toBe(8);
      expect(JSON.stringify(list)).not.toContain("do-not-list-me");
      // The same secret as /run.
      expect((await fetch(`${r.base}/sessions`)).status).toBe(401);
      expect((await fetch(`${r.base}/sessions/${k}`, { method: "DELETE" })).status).toBe(401);
      expect((await fetch(`${r.base}/sessions/${k}/run`, { method: "POST", body: "{}" })).status).toBe(401);
      expect(await (await r.del(k)).json()).toEqual({ ended: true });
      expect(await (await r.del(k)).json()).toEqual({ ended: false });
      expect((await r.run(k, "print('secret_value' in globals())")).body).toMatchObject({ session: "new", stdout: "False\n" });
      // A malformed key is refused.
      expect((await r.run("bad key", "print(1)")).status).toBe(400);
      expect((await r.run("short", "print(1)")).status).toBe(400);
    },
    T,
  );
});

describe.skipIf(!canRun)("sessions: the bridge (each run's own token)", () => {
  const seen: { token: string | null; op: string }[] = [];
  let app: ReturnType<typeof Bun.serve> | undefined;
  let r: Awaited<ReturnType<typeof runner>>;
  beforeAll(async () => {
    app = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body: any = await req.json();
        seen.push({ token: req.headers.get("x-run-token"), op: body.op });
        return Response.json({ status: "ok", data: { token: req.headers.get("x-run-token") } });
      },
    });
    r = await runner();
  });
  afterAll(() => app?.stop(true));

  test(
    "a run's token works for that run only; between runs there is no socket",
    async () => {
      const url = `http://127.0.0.1:${app!.port}/sandbox/bridge`;
      const T1 = "run-one-" + "a".repeat(24);
      const T2 = "run-two-" + "b".repeat(24);
      const k = key("bridge");
      // Run 1: a call with its token, and a thread that tries again after the run has ended.
      const one = await r.run(
        k,
        `import onespace, threading, time
late = []
def later():
    time.sleep(1.5)
    try:
        late.append(str(onespace.read("list", "L1")))
    except Exception as e:
        late.append(type(e).__name__)
threading.Thread(target=later, daemon=True).start()
print(onespace.read("list", "L1")["token"])`,
        { bridge: { url, token: T1 } },
      );
      expect(one.body).toMatchObject({ ok: true, session: "new" });
      expect(one.body.stdout.trim()).toBe(T1);
      await Bun.sleep(2500);
      // Run 2, no bridge: no socket, the call fails, and the late call from run 1 failed too.
      const two = await r.run(k, `import os, onespace\nprint(os.path.exists("/bridge/bridge.sock"), late)\ntry:\n    onespace.read("list", "L1"); print("ran")\nexcept onespace.BridgeError:\n    print("no bridge")`);
      expect(two.body).toMatchObject({ ok: true, session: "continued" });
      expect(two.body.stdout).toBe("False ['BridgeError']\nno bridge\n");
      // Run 3 with its own token.
      const three = await r.run(k, `import onespace\nprint(onespace.read("list", "L1")["token"])`, { bridge: { url, token: T2 } });
      expect(three.body.stdout.trim()).toBe(T2);
      expect(seen.map((s) => s.token)).toEqual([T1, T2]);
    },
    T,
  );
});

describe.skipIf(!canRun)("sessions: room, idle and age", () => {
  test(
    "when full, the longest-idle session ends, never a busy one; all busy is refused",
    async () => {
      const r = await runner({ SANDBOX_MAX_SESSIONS: "3" });
      const [e1, e2, e3, e4, e5] = ["e1", "e2", "e3", "e4", "e5"].map(key);
      for (const k of [e1, e2, e3]) expect((await r.run(k!, `name = ${JSON.stringify(k)}`)).body.session).toBe("new");
      // e1 is the longest idle, but busy now: e2 is the one to go.
      const busy = r.run(e1!, "import time\ntime.sleep(3)\nprint(name)");
      await Bun.sleep(300);
      expect((await r.run(e4!, "print(1)")).body.session).toBe("new");
      const keys = (await r.list()).sessions.map((s: any) => s.key).sort();
      expect(keys).toEqual([e1, e3, e4].sort());
      expect((await busy).body).toMatchObject({ ok: true, session: "continued", stdout: `${e1}\n` });
      expect((await r.run(e2!, "print('name' in globals())")).body).toMatchObject({ session: "new", stdout: "False\n" }); // e2 evicted; e3 now goes
      // Every session busy: a new one is refused, nothing is ended.
      const keysNow = (await r.list()).sessions.map((s: any) => s.key);
      const sleeping = keysNow.map((k: string) => r.run(k, "import time\ntime.sleep(3)"));
      await Bun.sleep(500);
      const full = await r.run(e5!, "print(1)");
      expect(full.status).toBe(503);
      expect(full.body.reason).toBe("sessionsFull");
      for (const s of await Promise.all(sleeping)) expect(s.body).toMatchObject({ ok: true, session: "continued" });
      expect((await containers(r.instance)).length).toBe(3);
    },
    T,
  );

  test(
    "a session idle past SANDBOX_SESSION_IDLE_MS ends; the next run says new",
    async () => {
      const r = await runner({ SANDBOX_SESSION_IDLE_MS: "1500" });
      const k = key("idle");
      await r.run(k, "v = 1");
      expect((await r.run(k, "print(v)")).body.session).toBe("continued");
      await Bun.sleep(2500);
      expect((await r.list()).sessions).toEqual([]);
      expect(await containers(r.instance)).toEqual([]);
      expect((await r.run(k, "print('v' in globals())")).body).toMatchObject({ session: "new", stdout: "False\n" });
    },
    T,
  );

  test(
    "a session past SANDBOX_SESSION_MAX_AGE_MS ends even when used all along; never during a run",
    async () => {
      const r = await runner({ SANDBOX_SESSION_MAX_AGE_MS: "4000" });
      const k = key("age");
      const t0 = Date.now();
      await r.run(k, "v = 1");
      // A run going on past the age limit finishes in its session.
      await Bun.sleep(2000);
      const long = await r.run(k, "import time\ntime.sleep(3)\nprint(v)");
      expect(long.body).toMatchObject({ ok: true, session: "continued", stdout: "1\n" });
      expect(Date.now() - t0).toBeGreaterThan(4000);
      const next = await r.run(k, "print('v' in globals())");
      expect(next.body).toMatchObject({ session: "new", stdout: "False\n" });
    },
    T,
  );

  test(
    "/input and /output together are held to SANDBOX_SESSION_DISK_MB",
    async () => {
      const r = await runner({ SANDBOX_SESSION_DISK_MB: "1" });
      const k = key("disk");
      const big = "x".repeat(600 * 1024);
      expect((await r.run(k, "print(1)", { files: [{ name: "a.txt", content: big }] })).body.ok).toBe(true);
      const over = await r.run(k, "print(1)", { files: [{ name: "b.txt", content: big }] });
      expect(over.status).toBe(413);
      expect(over.body.reason).toBe("sessionDiskFull");
      // Outputs count too: 500 KB in /output, then a 600 KB file is too much.
      const k2 = key("disk2");
      await r.run(k2, "open('/output/o.bin', 'wb').write(b'0' * 500 * 1024)");
      expect((await r.run(k2, "print(1)", { files: [{ name: "a.txt", content: big }] })).status).toBe(413);
    },
    T,
  );
});

describe.skipIf(!canRun)("sessions: restarts and old images", () => {
  test(
    "a runner restart leaves no session container; the next run says new",
    async () => {
      const instance = `restart-${process.pid}-${Date.now()}`;
      const one = await runner({ SANDBOX_INSTANCE: instance });
      const k = key("restart");
      await one.run(k, "v = 1");
      await one.run(key("restart2"), "w = 2");
      expect((await containers(instance)).length).toBe(2);
      const folders = one.srv.sessions.root;
      expect(readdirSync(folders).length).toBe(2);
      // As if the process died: nothing ended cleanly.
      one.srv.sessions.forget();
      one.srv.stop(true);
      const two = await runner({ SANDBOX_INSTANCE: instance });
      expect(await containers(instance)).toEqual([]);
      expect(readdirSync(folders)).toEqual([]);
      expect((await two.run(k, "print('v' in globals())")).body).toMatchObject({ ok: true, session: "new", stdout: "False\n" });
    },
    T,
  );

  test.skipIf(!canRun)(
    "an image without sessions (6): sessions are refused with the reason, one-shot runs still work",
    async () => {
      if (!(await imagePresent("onespace-sandbox:6"))) return;
      const r = await runner({ SANDBOX_IMAGE: "onespace-sandbox:6" });
      const s = await r.run(key("old"), "print(1)");
      expect(s.status).toBe(503);
      expect(s.body.reason).toBe("sessionsUnsupported");
      const one = await fetch(`${r.base}/run`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ code: "print(6 * 7)" }) });
      expect(await one.json()).toMatchObject({ ok: true, stdout: "42\n" });
    },
    T,
  );
});

describe.skipIf(!canRun)("sessions: the isolation check runs once, before any cell", () => {
  /** Runs the image in session mode by hand, with this SANDBOX_EXPECT, and a socket that sends a cell. */
  async function sessionWith(expect: unknown) {
    const dir = mkdtempSync(join(tmpdir(), "sbx-sess-"));
    chmodSync(dir, 0o755);
    for (const sub of ["input", "bridge", "session"]) {
      mkdirSync(join(dir, sub));
      chmodSync(join(dir, sub), 0o755);
    }
    const lines: string[] = [];
    const server = createServer((sock) => {
      let buf = "";
      sock.on("data", (c) => {
        buf += c.toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          // Whatever it said, send it a cell: one that failed the check must not run it.
          if (lines.length === 1) sock.write(JSON.stringify({ op: "run", code: "print('RAN')" }) + "\n");
          else sock.end();
        }
      });
      sock.on("error", () => {});
    });
    const sockPath = join(dir, "session", "session.sock");
    await new Promise<void>((r) => server.listen(sockPath, () => r()));
    chmodSync(sockPath, 0o666);
    const runtime = await resolveRuntime({ runtime: "auto" });
    try {
      const args = [
        "run", "--rm", "--runtime", runtime, "--network", "none", "--read-only", "--user", "10001:10001", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1",
        "--pids-limit", String(runtime === "runsc" ? 128 : 64), "--ulimit", "nofile=256:256", "--ulimit", "core=0:0", "--ipc", "none",
        "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777",
        "--tmpfs", "/output:rw,nosuid,nodev,noexec,size=20m,mode=1777",
        "--tmpfs", "/dev/shm:rw,nosuid,nodev,noexec,size=1m,mode=1777",
        ...["input", "bridge", "session"].flatMap((s) => ["--mount", `type=bind,source=${join(dir, s)},target=/${s},readonly`]),
        "--env", `SANDBOX_EXPECT=${JSON.stringify(expect)}`,
        IMAGE, "--session",
      ];
      const p = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe", env: dockerEnv() });
      const timer = setTimeout(() => p.kill(9), 60_000);
      await p.exited;
      clearTimeout(timer);
      return lines.map((l) => JSON.parse(l));
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test(
    "passes: hello, then the cell runs; fails: it says which checks and never runs the cell",
    async () => {
      const runtime = await resolveRuntime({ runtime: "auto" });
      const asked = expectations({ timeoutMs: 30_000, memoryMb: 512, cpus: 1, pids: 64, outputMb: 20 }, runtime);
      const ok = await sessionWith(asked);
      expect(ok[0]).toEqual({ hello: 1, checks: "passed" });
      expect(ok[1]).toMatchObject({ checks: "passed", exitCode: 0, stdout: "RAN\n" });
      // Ask for less than the container has, as if the engine had ignored a flag.
      const bad = await sessionWith({ ...asked, shmBytes: 1024, nofile: 64, tmpBytes: 1024 });
      expect(bad[0]).toMatchObject({ hello: 1, checks: "failed" });
      expect(bad[0].checkFailures).toEqual(expect.arrayContaining(["/dev/shm size", "nofile limit", "/tmp size"]));
      expect(bad.length).toBe(1);
      expect(JSON.stringify(bad)).not.toContain("RAN");
    },
    T,
  );
});


describe.skipIf(!canRun)("sessions: the warm pool (SANDBOX_WARM)", () => {
  /** The instance's containers by name, with the image each runs. */
  async function named(instance: string): Promise<Map<string, string>> {
    const p = Bun.spawn(["docker", "ps", "-a", "--filter", `label=onespace.sandbox=${instance}`, "--format", "{{.Names}}\t{{.Image}}"], { stdout: "pipe", env: dockerEnv() });
    const out = await new Response(p.stdout).text();
    return new Map(out.split("\n").filter(Boolean).map((l) => l.split("\t") as [string, string]));
  }
  async function until<T>(what: string, fn: () => Promise<T | false | null | undefined>, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await Bun.sleep(150);
    }
  }
  type R = Awaited<ReturnType<typeof runner>>;
  const ready = (r: R, n: number) =>
    until(`${n} warm`, async () => {
      const w = (await r.health()).warm;
      return w.ready === n && w.starting === 0;
    });
  /** The session folders whose /input holds this file. */
  const foldersWith = (r: R, file: string) => readdirSync(r.srv.sessions.root).filter((d) => readdirSync(join(r.srv.sessions.root, d, "input")).includes(file));

  test(
    "a new session takes a warm container (its folder and all) and the pool refills; GET /sessions doesn't list warm ones",
    async () => {
      const r = await runner({ SANDBOX_WARM: "2" });
      await ready(r, 2);
      const before = new Set(readdirSync(r.srv.sessions.root));
      const beforeNames = new Set((await named(r.instance)).keys());
      expect(before.size).toBe(2);
      expect(beforeNames.size).toBe(2);
      expect(await r.list()).toMatchObject({ sessions: [], warm: { wanted: 2, ready: 2, starting: 0 } });
      const k = key("warm");
      const first = await r.run(k, "import os\nv = 7\nprint(sorted(os.listdir('/input')))", { files: [{ name: "a.txt", content: "A" }] });
      expect(first.body).toMatchObject({ ok: true, session: "new", stdout: "['a.txt']\n" });
      // The session runs in one of the warm containers, in that container's folder.
      const [folder] = foldersWith(r, "a.txt");
      expect(before.has(folder!)).toBe(true);
      expect((await r.run(k, "print(v)")).body).toMatchObject({ session: "continued", stdout: "7\n" });
      await ready(r, 2);
      const names = new Set((await named(r.instance)).keys());
      expect(names.size).toBe(3);
      expect([...beforeNames].filter((n) => names.has(n)).length).toBe(2);
      const list = await r.list();
      expect(list.sessions.map((s: any) => s.key)).toEqual([k]);
      expect(list.sessions[0].runs).toBe(2);
      expect(list.warm).toMatchObject({ ready: 2 });
    },
    T,
  );

  test(
    "two sessions never share a container; a session sees no files or variables but its own; an ended one's container never comes back",
    async () => {
      const r = await runner({ SANDBOX_WARM: "2" });
      await ready(r, 2);
      const [a, b] = [key("wa"), key("wb")];
      const [ra, rb] = await Promise.all([
        r.run(a!, "secret = 'A'\nopen('/output/a.out', 'w').write('a')", { files: [{ name: "a.txt", content: "A" }] }),
        r.run(b!, "secret = 'B'", { files: [{ name: "b.txt", content: "B" }] }),
      ]);
      expect(ra.body).toMatchObject({ ok: true, session: "new" });
      expect(rb.body).toMatchObject({ ok: true, session: "new" });
      const fa = foldersWith(r, "a.txt");
      const fb = foldersWith(r, "b.txt");
      expect(fa.length).toBe(1);
      expect(fb.length).toBe(1);
      expect(fa[0]).not.toBe(fb[0]);
      const look = "import os\nprint(sorted(os.listdir('/input')), sorted(os.listdir('/output')), globals().get('secret'), sorted(k for k in os.environ if k.startswith('SANDBOX')))";
      expect((await r.run(b!, look)).body.stdout).toBe("['b.txt'] [] B []\n");
      // A ends: its container and folder go, and the next session gets another container.
      const withA = new Set((await named(r.instance)).keys());
      await r.del(a!);
      expect(foldersWith(r, "a.txt")).toEqual([]);
      const withoutA = new Set((await named(r.instance)).keys());
      const aName = [...withA].filter((n) => !withoutA.has(n));
      expect(aName.length).toBe(1);
      await ready(r, 2);
      const rc = await r.run(key("wc"), look);
      expect(rc.body).toMatchObject({ ok: true, session: "new", stdout: "[] [] None []\n" });
      expect((await named(r.instance)).has(aName[0]!)).toBe(false);
      expect((await r.run(b!, "print(secret)")).body.stdout).toBe("B\n");
    },
    T,
  );

  test(
    "SANDBOX_WARM=0: no warm containers, a session starts cold as before",
    async () => {
      const r = await runner({ SANDBOX_WARM: "0" });
      expect((await r.health()).warm).toEqual({ wanted: 0, ready: 0, starting: 0 });
      await Bun.sleep(500);
      expect(await containers(r.instance)).toEqual([]);
      expect((await r.run(key("cold"), "print(1)")).body).toMatchObject({ ok: true, session: "new" });
      await Bun.sleep(500);
      expect((await containers(r.instance)).length).toBe(1);
    },
    T,
  );

  test(
    "sessions + warm stay within SANDBOX_MAX_SESSIONS: the pool fills only free room, warm ones go first",
    async () => {
      const r = await runner({ SANDBOX_WARM: "2", SANDBOX_MAX_SESSIONS: "2" });
      let most = 0;
      let watching = true;
      const watch = (async () => {
        while (watching) {
          most = Math.max(most, (await containers(r.instance)).length);
          await Bun.sleep(100);
        }
      })();
      try {
        await ready(r, 2);
        const [s1, s2, s3] = ["m1", "m2", "m3"].map(key);
        await r.run(s1!, "v = 1");
        await ready(r, 1); // one session, one warm: full
        await r.run(s2!, "v = 2");
        await Bun.sleep(1000);
        expect((await r.health()).warm).toMatchObject({ ready: 0, starting: 0 });
        expect((await r.list()).sessions.length).toBe(2);
        // Full of sessions: a third ends the longest-idle one (as before), and still no warm one.
        expect((await r.run(s3!, "print(1)")).body.session).toBe("new");
        expect((await r.list()).sessions.map((s: any) => s.key).sort()).toEqual([s2, s3].sort());
        // Room again: one warm. A session with other limits: no warm one fits; the warm one goes
        // first, and the total stays within the max.
        await r.del(s2!);
        await ready(r, 1);
        const other = await r.run(key("m4"), "print(1)", { limits: { memoryMb: 256 } });
        expect(other.body).toMatchObject({ ok: true, session: "new", limits: { memoryMb: 256 } });
        await Bun.sleep(1500);
        expect((await r.list()).sessions.length).toBe(2);
        expect((await r.health()).warm).toMatchObject({ ready: 0, starting: 0 });
      } finally {
        watching = false;
        await watch;
      }
      expect(most).toBeLessThanOrEqual(2);
    },
    T,
  );

  test(
    "a runner restart removes warm containers and their folders",
    async () => {
      const instance = `warm-restart-${process.pid}-${Date.now()}`;
      const one = await runner({ SANDBOX_INSTANCE: instance, SANDBOX_WARM: "2" });
      await ready(one, 2);
      expect((await containers(instance)).length).toBe(2);
      const folders = one.srv.sessions.root;
      expect(readdirSync(folders).length).toBe(2);
      // As if the process died.
      one.srv.sessions.forget();
      one.srv.stop(true);
      const two = await runner({ SANDBOX_INSTANCE: instance });
      expect(await containers(instance)).toEqual([]);
      expect(readdirSync(folders)).toEqual([]);
      expect((await two.run(key("after"), "print(1)")).body).toMatchObject({ ok: true, session: "new" });
    },
    T,
  );

  test(
    "a clean stop ends warm containers too",
    async () => {
      const r = await runner({ SANDBOX_WARM: "2" });
      await ready(r, 2);
      await r.srv.sessions.endAll();
      expect(await containers(r.instance)).toEqual([]);
      expect(readdirSync(r.srv.sessions.root)).toEqual([]);
    },
    T,
  );

  test(
    "a warm container that dies is replaced, after a pause, and /health says so",
    async () => {
      const r = await runner({ SANDBOX_WARM: "1" });
      await ready(r, 1);
      const [dead] = [...(await named(r.instance)).keys()];
      await Bun.spawn(["docker", "rm", "-f", dead!], { stdout: "ignore", stderr: "ignore", env: dockerEnv() }).exited;
      const h = await until("the death to show", async () => {
        const w = (await r.health()).warm;
        return w.failures ? w : null;
      });
      expect(h).toMatchObject({ failures: 1, error: expect.stringContaining("ended") });
      await ready(r, 1);
      const names = [...(await named(r.instance)).keys()];
      expect(names.length).toBe(1);
      expect(names).not.toContain(dead);
      expect((await r.health()).warm.error).toBeUndefined();
      expect((await r.run(key("after-death"), "print(2)")).body).toMatchObject({ ok: true, session: "new", stdout: "2\n" });
    },
    T,
  );

  test(
    "warm containers are replaced at the session age limit",
    async () => {
      const r = await runner({ SANDBOX_WARM: "1", SANDBOX_SESSION_MAX_AGE_MS: "3000" });
      await ready(r, 1);
      const [first] = [...(await named(r.instance)).keys()];
      await until("a replacement", async () => {
        const names = [...(await named(r.instance)).keys()];
        return names.length === 1 && names[0] !== first && (await r.health()).warm.ready === 1;
      });
    },
    T,
  );

  test(
    "a rebuilt image (same tag, new id) replaces the warm containers",
    async () => {
      const tag = `onespace-sandbox:warm-test-${process.pid}`;
      const sh = (args: string[], stdin?: string) =>
        Bun.spawn(["docker", ...args], { stdin: stdin ? new Blob([stdin]) : "ignore", stdout: "ignore", stderr: "ignore", env: dockerEnv() }).exited;
      await sh(["tag", IMAGE, tag]);
      try {
        const r = await runner({ SANDBOX_IMAGE: tag, SANDBOX_WARM: "1", SANDBOX_SESSION_IDLE_MS: "4000" });
        await ready(r, 1);
        const [old] = [...(await named(r.instance)).keys()];
        expect(await sh(["build", "-q", "-t", tag, "-"], `FROM ${IMAGE}\nLABEL onespace.test.rebuild="${crypto.randomUUID()}"\n`)).toBe(0);
        await until("a warm container of the new image", async () => {
          const names = [...(await named(r.instance)).keys()];
          return names.length === 1 && names[0] !== old && (await r.health()).warm.ready === 1;
        });
        await r.srv.sessions.endAll();
      } finally {
        await sh(["rmi", "-f", tag]);
      }
    },
    T,
  );
});
