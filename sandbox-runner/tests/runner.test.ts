// sandbox-runner tests. Unit tests always run; container tests need Docker and the image
// (`bun run build-image`) and are skipped automatically when either is missing.
// Another engine with Docker's API: SANDBOX_DOCKER_HOST=unix:///run/kiri/docker.sock bun test tests

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { effectiveLimits, loadConfig } from "../src/config";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MARKER, RuntimeUnavailable, dockerAvailable, dockerEnv, engineRuntimes, expectations, gvisorRequiredError, imagePresent, parseImageLabels, resolveRuntime, safeInputName, setDockerHost } from "../src/docker";
import { bridgeSelfTest, checkGvisor, hostUdsFromArgs } from "../src/gvisor";
import { RUNNER_PROTOCOL, startServer } from "../src/server";

const SECRET = "test-secret-" + crypto.randomUUID();
const IMAGE = process.env.SANDBOX_IMAGE ?? "onespace-sandbox:9";
// This file's own runner instance: start-up cleanup removes only containers with its label, so the
// tests never touch the containers of a runner already running on this host (instance "1").
const INSTANCE = `runner-test-${process.pid}`;
// The runners started here have no warm pool (SANDBOX_WARM=0): these tests are about one-shot runs,
// and they stop their runners without ending sessions. The pool is tested in sessions.test.ts.
const ENGINE = process.env.SANDBOX_DOCKER_HOST || undefined;
setDockerHost(ENGINE);
const hasDocker = await dockerAvailable();
const canRun = hasDocker && (await imagePresent(IMAGE));
if (!canRun) console.warn(`[sandbox-runner tests] Docker or image ${IMAGE} missing: container tests skipped`);
// gVisor: the engine lists runsc. Without it the "under gVisor" tests skip (the rest run under runc).
const hasRunsc = hasDocker && Object.hasOwn((await engineRuntimes().catch(() => ({ runtimes: {} }))).runtimes, "runsc");
if (canRun && !hasRunsc) console.warn("[sandbox-runner tests] the engine has no runsc: the gVisor container tests skipped");

describe("config and input names", () => {
  test("a secret is required", () => {
    expect(() => loadConfig({})).toThrow();
    expect(() => loadConfig({ SANDBOX_SECRET: "short" })).toThrow();
  });
  test("request limits are clamped to the ceilings", () => {
    const cfg = loadConfig({ SANDBOX_SECRET: SECRET });
    const l = effectiveLimits({ timeoutMs: 10 ** 9, memoryMb: 10 ** 9, cpus: 64, pids: 10 ** 6, outputMb: 10 ** 6 }, cfg);
    expect(l).toEqual(cfg.ceilings);
    expect(effectiveLimits({ timeoutMs: -5, memoryMb: Number.NaN } as any, cfg)).toEqual(cfg.defaults);
  });
  test("the engine socket must be a URL", () => {
    expect(() => loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_DOCKER_HOST: "/run/kiri/docker.sock" })).toThrow();
    expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_DOCKER_HOST: "unix:///run/kiri/docker.sock" }).dockerHost).toBe("unix:///run/kiri/docker.sock");
    expect(loadConfig({ SANDBOX_SECRET: SECRET }).dockerHost).toBeUndefined();
  });
  test("input names can't escape /input", () => {
    const taken = new Set<string>();
    expect(safeInputName("../../etc/passwd", taken)).toBe("passwd");
    expect(safeInputName("..", taken)).toBe("input");
    expect(safeInputName("passwd", taken)).toBe("passwd-2");
    expect(safeInputName("a\u0000b.csv", taken)).toBe("a_b.csv");
  });
});

let server: Awaited<ReturnType<typeof startServer>> | undefined;
let base = "";

beforeAll(async () => {
  if (!canRun) return;
  const port = 30000 + Math.floor(Math.random() * 20000);
  server = await startServer(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_WARM: "0", SANDBOX_PORT: String(port), SANDBOX_IMAGE: IMAGE, SANDBOX_INSTANCE: INSTANCE, ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}) }));
  base = `http://127.0.0.1:${port}`;
});

afterAll(() => server?.stop(true));

async function run(code: string, opts: { files?: { name: string; content: string }[]; limits?: any; secret?: string; bridge?: { url: string; token: string } } = {}) {
  const res = await fetch(`${base}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.secret ?? SECRET}` },
    body: JSON.stringify({
      code,
      files: (opts.files ?? []).map((f) => ({ name: f.name, b64: Buffer.from(f.content).toString("base64") })),
      limits: opts.limits,
      ...(opts.bridge ? { bridge: opts.bridge } : {}),
    }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** Runs Python that prints one JSON line of probe results. */
async function probe(code: string, opts: Parameters<typeof run>[1] = {}) {
  const r = await run(`import json\nres = {}\n${code}\nprint(json.dumps(res))`, opts);
  expect(r.status).toBe(200);
  if (r.body.exitCode !== 0) throw new Error(r.body.stderr || r.body.error);
  return JSON.parse(r.body.stdout.trim().split("\n").pop()!);
}

async function leftoverContainers() {
  const p = Bun.spawn(["docker", "ps", "-aq", "--filter", `label=onespace.sandbox=${INSTANCE}`], { stdout: "pipe", env: dockerEnv() });
  return (await new Response(p.stdout).text()).trim();
}

const T = 60_000;

/** Python (needs `os`, `socket`): the network interfaces the kernel reports, under runc and gVisor
 *  alike. gVisor has no /sys/class/net, so the interface list comes from if_nameindex() (as entry.py's
 *  own check does); where /sys/class/net exists it must agree. */
const IFACES = `res["ifaces"] = sorted(n for _, n in socket.if_nameindex())
res["sys_class_net"] = sorted(os.listdir("/sys/class/net")) if os.path.isdir("/sys/class/net") else None`;
function expectLoopbackOnly(res: { ifaces: unknown; sys_class_net: unknown }) {
  expect(res.ifaces).toEqual(["lo"]);
  if (res.sys_class_net !== null) expect(res.sys_class_net).toEqual(["lo"]);
}

describe.skipIf(!canRun)("HTTP service", () => {
  test("health is public, /run needs the shared secret", async () => {
    const h: any = await (await fetch(`${base}/health`)).json();
    expect(h).toMatchObject({ ok: true, docker: true, image: true });
    expect((await run("print(1)", { secret: "wrong" })).status).toBe(401);
    const none = await fetch(`${base}/run`, { method: "POST", body: "{}" });
    expect(none.status).toBe(401);
    expect((await run("")).status).toBe(400);
  });
  test("health says the runner's protocol and the image's own version, features and check", async () => {
    const h: any = await (await fetch(`${base}/health`)).json();
    expect(h.runner).toBe(RUNNER_PROTOCOL);
    expect(typeof h.runtime).toBe("string");
    // The image read from its labels (image/Dockerfile), not from its tag.
    expect(h.imageVersion).toBeGreaterThanOrEqual(8);
    expect(h.features).toEqual(expect.arrayContaining(["checks", "bridge", "sessions", "exec"]));
    expect(h.checks).toBe(true);
    // Secret-free: nothing but these fields.
    expect(Object.keys(h).sort()).toEqual(["checks", "docker", "features", "gvisor", "image", "imageVersion", "ok", "requireGvisor", "runner", "runtime", "warm"]);
    // The pool: counts only, no container names (this runner has SANDBOX_WARM=0).
    expect(h.warm).toEqual({ wanted: 0, ready: 0, starting: 0 });
    expect(h.requireGvisor).toBe(false);
    // Under runsc: whether the bridge works there; otherwise nothing to say.
    if (h.runtime === "runsc") expect(h.gvisor).toMatchObject({ bridge: true });
    else expect(h.gvisor).toBeNull();
    expect(JSON.stringify(h)).not.toContain(SECRET);
  });
});

describe("health without the container parts", () => {
  test("image labels: version and features, and an image from before the labels", () => {
    expect(parseImageLabels(`{"onespace.sandbox.version":"6","onespace.sandbox.features":"checks bridge"}`)).toEqual({ version: 6, features: ["checks", "bridge"] });
    expect(parseImageLabels("null")).toEqual({ version: null, features: [] });
    expect(parseImageLabels("{}")).toEqual({ version: null, features: [] });
    expect(parseImageLabels(`{"onespace.sandbox.version":"x"}`)).toEqual({ version: null, features: [] });
    expect(parseImageLabels("not json")).toEqual({ version: null, features: [] });
  });
  test("a runner whose image is missing still answers /health with its protocol", async () => {
    const port = 30000 + Math.floor(Math.random() * 20000);
    const srv = await startServer(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_WARM: "0", SANDBOX_PORT: String(port), SANDBOX_IMAGE: "onespace-sandbox:no-such-tag", SANDBOX_INSTANCE: `health-${port}`, ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}) }));
    try {
      const h: any = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      expect(h).toMatchObject({ ok: false, image: false, runner: RUNNER_PROTOCOL, imageVersion: null, features: [], checks: false });
    } finally {
      srv.stop(true);
    }
  });
});

describe("gVisor: the setting and the bridge check (plans/23 step 2)", () => {
  test("SANDBOX_REQUIRE_GVISOR is off by default, on/off only, and can't be on with runc", () => {
    expect(loadConfig({ SANDBOX_SECRET: SECRET }).requireGvisor).toBe(false);
    for (const v of ["on", "true", "1", "YES"]) expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_REQUIRE_GVISOR: v }).requireGvisor).toBe(true);
    for (const v of ["off", "false", "0", "no", ""]) expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_REQUIRE_GVISOR: v }).requireGvisor).toBe(false);
    expect(() => loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_REQUIRE_GVISOR: "maybe" })).toThrow("SANDBOX_REQUIRE_GVISOR");
    expect(() => loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_REQUIRE_GVISOR: "on", SANDBOX_RUNTIME: "runc" })).toThrow();
    expect(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_REQUIRE_GVISOR: "on", SANDBOX_RUNTIME: "runsc" }).runtime).toBe("runsc");
  });

  test("required: refused unless the runtime is runsc, with a reason the app can word", () => {
    expect(gvisorRequiredError({ requireGvisor: false }, "runc")).toBeNull();
    expect(gvisorRequiredError({ requireGvisor: true }, "runsc")).toBeNull();
    const e = gvisorRequiredError({ requireGvisor: true }, "runc")!;
    expect(e).toBeInstanceOf(RuntimeUnavailable);
    expect(e.reason).toBe("gvisorRequired");
    expect(e.message).toContain("runc");
    expect(e.message).toContain("deploy/SETUP.md");
  });

  test("--host-uds read from runsc's runtimeArgs the way runsc's flag parser takes them", () => {
    expect(hostUdsFromArgs(["--host-uds=open"])).toBe("open");
    expect(hostUdsFromArgs(["-host-uds=all"])).toBe("all");
    expect(hostUdsFromArgs(["--platform=systrap", "--host-uds", "create"])).toBe("create");
    expect(hostUdsFromArgs(["--host-uds=open", "--host-uds=none"])).toBe("none"); // the last one wins
    expect(hostUdsFromArgs(["--fsgofer-host-uds"])).toBe("open"); // deprecated, means open
    expect(hostUdsFromArgs(["--fsgofer-host-uds=false"])).toBeNull();
    expect(hostUdsFromArgs(["--host-uds=sometimes"])).toBeNull();
    expect(hostUdsFromArgs(["--debug"])).toBeNull();
    expect(hostUdsFromArgs([])).toBeNull();
    expect(hostUdsFromArgs(undefined)).toBeNull();
  });

  test("the check: from the args when they say, else the self-test run", async () => {
    const cfg = loadConfig({ SANDBOX_SECRET: SECRET });
    let ran = 0;
    const selfTest = async () => (ran++, { ok: true });
    expect(await checkGvisor(cfg, { runtimeArgs: async () => ["--host-uds=open"], selfTest })).toEqual({ bridge: true, hostUds: "open", by: "runtimeArgs" });
    expect(await checkGvisor(cfg, { runtimeArgs: async () => ["--host-uds=all"], selfTest })).toMatchObject({ bridge: true, by: "runtimeArgs" });
    expect(await checkGvisor(cfg, { runtimeArgs: async () => ["--host-uds=none"], selfTest })).toEqual({ bridge: false, hostUds: "none", by: "runtimeArgs" });
    expect(await checkGvisor(cfg, { runtimeArgs: async () => ["--host-uds=create"], selfTest })).toMatchObject({ bridge: false, hostUds: "create" });
    expect(ran).toBe(0);
    // runtimeArgs say nothing (e.g. a wrapper script, or none at all), or the engine can't be asked: run it.
    expect(await checkGvisor(cfg, { runtimeArgs: async () => undefined, selfTest })).toEqual({ bridge: true, hostUds: null, by: "selfTest" });
    expect(await checkGvisor(cfg, { runtimeArgs: async () => { throw new Error("no engine"); }, selfTest })).toMatchObject({ bridge: true, by: "selfTest" });
    expect(ran).toBe(2);
    expect(await checkGvisor(cfg, { runtimeArgs: async () => [], selfTest: async () => ({ ok: false, error: "BRIDGE-FAILED" }) })).toEqual({ bridge: false, hostUds: null, by: "selfTest", error: "BRIDGE-FAILED" });
    expect(await checkGvisor(cfg, { runtimeArgs: async () => [], selfTest: async () => ({ ok: null, error: "image missing" }) })).toEqual({ bridge: null, hostUds: null, by: "selfTest", error: "image missing" });
  });

  test.skipIf(!hasDocker)("required and the runtime isn't runsc: /health ok:false, runs refused with the reason", async () => {
    if (hasRunsc) return; // this host has gVisor: nothing to refuse
    const port = 30000 + Math.floor(Math.random() * 20000);
    let checked = 0;
    const srv = await startServer(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_WARM: "0", SANDBOX_PORT: String(port), SANDBOX_IMAGE: IMAGE, SANDBOX_REQUIRE_GVISOR: "on", SANDBOX_INSTANCE: `require-${port}`, ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}) }), {
      checkGvisor: async () => (checked++, { bridge: true, hostUds: "open", by: "runtimeArgs" }),
    });
    try {
      const h: any = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      expect(h).toMatchObject({ ok: false, docker: true, requireGvisor: true, gvisor: null });
      expect(h.runtime).not.toBe("runsc");
      expect(checked).toBe(0); // no runsc: nothing to check
      const r = await fetch(`http://127.0.0.1:${port}/run`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ code: "print(1)" }) });
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ reason: "gvisorRequired" });
    } finally {
      srv.stop(true);
    }
  });
});

// Runs only where the engine lists runsc (this suite's other container tests then run under it too,
// since SANDBOX_RUNTIME=auto picks it). Skipped on a host without gVisor.
describe.skipIf(!canRun || !hasRunsc)("under gVisor (runsc)", () => {
  let srv: Awaited<ReturnType<typeof startServer>> | undefined;
  let url = "";
  beforeAll(async () => {
    const port = 30000 + Math.floor(Math.random() * 20000);
    srv = await startServer(loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_WARM: "0", SANDBOX_PORT: String(port), SANDBOX_IMAGE: IMAGE, SANDBOX_RUNTIME: "runsc", SANDBOX_REQUIRE_GVISOR: "on", SANDBOX_INSTANCE: `gvisor-${port}`, ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}) }));
    url = `http://127.0.0.1:${port}`;
  });
  afterAll(() => srv?.stop(true));

  test(
    "/health: runsc, required and met, and the bridge works (--host-uds=open)",
    async () => {
      const h: any = await (await fetch(`${url}/health`)).json();
      expect(h).toMatchObject({ ok: true, runtime: "runsc", requireGvisor: true, gvisor: { bridge: true } });
    },
    T,
  );

  test(
    "the self-test run reaches the bridge socket; the isolation check passes; still no network",
    async () => {
      const cfg = loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_IMAGE: IMAGE, SANDBOX_RUNTIME: "runsc", SANDBOX_INSTANCE: INSTANCE });
      expect(await bridgeSelfTest(cfg)).toEqual({ ok: true });
      const res = await fetch(`${url}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` },
        body: JSON.stringify({ code: `import json, os, socket\nres = {}\n${IFACES}\ntry:\n    socket.create_connection(("1.1.1.1", 443), timeout=3); res["internet"] = "connected"\nexcept Exception as e:\n    res["internet"] = type(e).__name__\nprint(json.dumps(res))` }),
      });
      const r: any = await res.json();
      expect(r).toMatchObject({ ok: true, runtime: "runsc" });
      const out = JSON.parse(r.stdout.trim().split("\n").pop());
      expectLoopbackOnly(out);
      expect(out.internet).not.toBe("connected");
    },
    T,
  );
});

describe.skipIf(!canRun)("isolation", () => {
  test(
    "no network at all: only loopback, no DNS, no internet, no host or Docker bridge",
    async () => {
      const port = new URL(base).port;
      const res = await probe(
        `
import os, socket
${IFACES}
def tcp(host, port):
    try:
        s = socket.create_connection((host, port), timeout=3); s.close(); return "connected"
    except Exception as e:
        return type(e).__name__
try:
    socket.gethostbyname("example.com"); res["dns"] = "resolved"
except Exception as e:
    res["dns"] = type(e).__name__
res["internet"] = tcp("1.1.1.1", 443)
res["bridge"] = tcp("172.17.0.1", ${port})
res["host_runner"] = tcp("127.0.0.1", ${port})
res["onebase"] = tcp("172.17.0.1", 8090)
`,
      );
      expect(res.ifaces).toEqual(["lo"]);
      expectLoopbackOnly(res);
      expect(res.dns).not.toBe("resolved");
      for (const k of ["internet", "bridge", "host_runner", "onebase"]) expect(res[k]).not.toBe("connected");
    },
    T,
  );

  test(
    "no database or host files: only /input, /code and tmpfs are mounted; no Docker socket; read-only everywhere else",
    async () => {
      const res = await probe(
        `
import os
res["uid"] = os.getuid(); res["gid"] = os.getgid()
st = open("/proc/self/status").read()
res["capeff"] = [l.split()[1] for l in st.splitlines() if l.startswith("CapEff")][0]
res["nonewprivs"] = [l.split()[1] for l in st.splitlines() if l.startswith("NoNewPrivs")][0]
res["input"] = sorted(os.listdir("/input"))
res["mounts"] = sorted({l.split()[1] for l in open("/proc/mounts") if l.split()[1].startswith(("/input", "/code", "/output", "/tmp", "/home", "/var", "/srv", "/data"))})
res["docker_sock"] = os.path.exists("/var/run/docker.sock") or os.path.exists("/run/docker.sock")
res["home"] = os.path.exists("/home/abdullah") or any(os.scandir("/home")) if os.path.exists("/home") else False
res["onebase_data"] = any("onebase" in n for n in os.listdir("/"))
def writable(p):
    try:
        with open(p, "w") as f: f.write("x")
        return True
    except OSError:
        return False
res["w_input"] = writable("/input/new.txt")
res["w_input_existing"] = writable("/input/data.csv")
res["w_code"] = writable("/code/main.py")
res["w_root"] = writable("/evil")
res["w_etc"] = writable("/etc/passwd")
res["w_usr"] = writable("/usr/local/lib/x.py")
res["w_tmp"] = writable("/tmp/ok")
res["w_output"] = writable("/output/ok.txt")
res["read_input"] = open("/input/data.csv").read()
`,
        { files: [{ name: "data.csv", content: "a,b\n1,2\n" }] },
      );
      expect(res.uid).toBe(10001);
      expect(res.gid).toBe(10001);
      expect(res.capeff).toBe("0000000000000000");
      expect(res.nonewprivs).toBe("1");
      expect(res.input).toEqual(["data.csv"]);
      expect(res.mounts).toEqual(["/code", "/input", "/output", "/tmp"]);
      expect(res.docker_sock).toBe(false);
      expect(res.home).toBe(false);
      expect(res.onebase_data).toBe(false);
      for (const k of ["w_input", "w_input_existing", "w_code", "w_root", "w_etc", "w_usr"]) expect([k, res[k]]).toEqual([k, false]);
      expect(res.w_tmp).toBe(true);
      expect(res.w_output).toBe(true);
      expect(res.read_input).toBe("a,b\n1,2\n");
    },
    T,
  );
});

describe.skipIf(!canRun)("the bridge to OneSpace (plans/21 §6)", () => {
  // A stand-in for OneSpace's bridge address: records each call and its token, answers per op.
  const seen: { auth: string | null; body: any }[] = [];
  let app: ReturnType<typeof Bun.serve> | undefined;
  const TOKEN = "run-token-" + "x".repeat(24);
  beforeAll(() => {
    app = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body: any = await req.json();
        seen.push({ auth: req.headers.get("x-run-token"), body });
        if (body.op === "read") return Response.json({ status: "ok", data: { rows: [{ rowId: "r1", name: "سارة" }] } });
        if (body.op === "write") return Response.json({ status: "needs_approval", label: "يحدّث القائمة…" });
        return Response.json({ status: "refused", reason: "محظورة" });
      },
    });
  });
  afterAll(() => app?.stop(true));

  test(
    "a script's calls reach OneSpace through the run's socket with its token; the network stays closed",
    async () => {
      const appUrl = `http://127.0.0.1:${app!.port}/sandbox/bridge`;
      const res = await probe(
        `
import onespace, socket, os
res["read"] = onespace.read("list", "L1")
res["write"] = onespace.write("output", title="t", kind="markdown", content="x")
try:
    onespace.connect("hr", "purge", {})
    res["connect"] = "ran"
except onespace.Refused as e:
    res["connect"] = "refused: " + str(e)
res["args"] = onespace.args()
def tcp(host, port):
    try:
        s = socket.create_connection((host, port), timeout=3); s.close(); return "connected"
    except Exception as e:
        return type(e).__name__
res["app_tcp"] = tcp("127.0.0.1", ${app!.port})
res["host_tcp"] = tcp("172.17.0.1", ${app!.port})
${IFACES}
res["bridge_writable"] = os.access("/bridge", os.W_OK)
`,
        { bridge: { url: appUrl, token: TOKEN }, files: [{ name: "arguments.json", content: JSON.stringify({ n: 3 }) }] },
      );
      expect(res.read).toEqual({ rows: [{ rowId: "r1", name: "سارة" }] });
      expect(res.write).toMatchObject({ status: "needs_approval" });
      expect(res.connect).toBe("refused: محظورة");
      expect(res.args).toEqual({ n: 3 });
      expect(res.app_tcp).not.toBe("connected");
      expect(res.host_tcp).not.toBe("connected");
      expect(res.ifaces).toEqual(["lo"]);
      expectLoopbackOnly(res);
      expect(res.bridge_writable).toBe(false);
      expect(seen.map((x) => x.body.op)).toEqual(["read", "write", "connect"]);
      expect(seen.every((x) => x.auth === TOKEN)).toBe(true);
    },
    T,
  );

  test(
    "the gVisor bridge self-test (gvisor.ts) answers true under any runtime that lets the socket through",
    async () => {
      const cfg = loadConfig({ SANDBOX_SECRET: SECRET, SANDBOX_IMAGE: IMAGE, SANDBOX_INSTANCE: INSTANCE, ...(ENGINE ? { SANDBOX_DOCKER_HOST: ENGINE } : {}) });
      expect(await bridgeSelfTest(cfg)).toEqual({ ok: true });
      // No image: nothing known, with the reason.
      const none = await bridgeSelfTest({ ...cfg, image: "onespace-sandbox:no-such-tag" });
      expect(none.ok).toBeNull();
      expect(none.error).toBeTruthy();
    },
    T,
  );

  test(
    "a run without a bridge has no socket; a malformed bridge is refused",
    async () => {
      const res = await probe(`
import onespace, os
res["socket"] = os.path.exists("/bridge")
try:
    onespace.read("list", "L1"); res["read"] = "ran"
except onespace.BridgeError:
    res["read"] = "no bridge"
`);
      expect(res).toEqual({ socket: false, read: "no bridge" });
      expect((await run("print(1)", { bridge: { url: "file:///etc/passwd", token: TOKEN } })).status).toBe(400);
      expect((await run("print(1)", { bridge: { url: "http://127.0.0.1:1/x", token: "short" } })).status).toBe(400);
    },
    T,
  );
});

describe.skipIf(!canRun)("limits", () => {
  test(
    "an infinite loop is killed at the time limit and the host is unaffected",
    async () => {
      const t0 = Date.now();
      const r = await run("while True:\n    pass", { limits: { timeoutMs: 2000 } });
      const elapsed = Date.now() - t0;
      expect(r.status).toBe(200);
      expect(r.body.timedOut).toBe(true);
      expect(r.body.ok).toBe(false);
      expect(elapsed).toBeLessThan(2000 + 8000);
      expect(((await (await fetch(`${base}/health`)).json()) as any).ok).toBe(true);
      expect(await leftoverContainers()).toBe("");
    },
    T,
  );

  test(
    "Arabic in charts just works: shaped, in visual order, with a font fallback for Latin and symbols",
    async () => {
      const res = await probe(
        [
          "import matplotlib.pyplot as plt, onespace",
          "fig, ax = plt.subplots()",
          "t = ax.set_title('تطور الراتب (ريال) 7%')",
          "res['shaped'] = any(0xFE70 <= ord(c) <= 0xFEFF for c in t.get_text())",
          "res['base_left'] = any(0x0600 <= ord(c) <= 0x06FF for c in t.get_text())",
          "pre = onespace.ar('الراتب')",
          "res['twice'] = ax.set_xlabel(pre).get_text() == pre",
          "res['latin'] = ax.set_ylabel('Salary').get_text()",
          "import matplotlib",
          "res['family'] = list(matplotlib.rcParams['font.family'])",
          "fig.savefig('/output/a.png')",
        ].join("\n"),
      );
      expect(res.shaped).toBe(true);
      expect(res.base_left).toBe(false);
      expect(res.twice).toBe(true);
      expect(res.latin).toBe("Salary");
      expect(res.family).toEqual(["Noto Sans Arabic", "DejaVu Sans"]);
    },
    T,
  );

  test(
    "a loop that ignores signals in a forked child is still killed",
    async () => {
      const t0 = Date.now();
      const r = await run("import os, signal\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\nif os.fork() == 0:\n    os.setsid()\n    while True: pass\nwhile True: pass", { limits: { timeoutMs: 1500 } });
      expect(r.body.timedOut).toBe(true);
      expect(Date.now() - t0).toBeLessThan(1500 + 8000);
      expect(await leftoverContainers()).toBe("");
    },
    T,
  );

  test(
    "a memory bomb is killed at the memory limit and the host is unaffected",
    async () => {
      const t0 = Date.now();
      const r = await run("chunks = []\nwhile True:\n    chunks.append(bytearray(16 * 1024 * 1024))", { limits: { memoryMb: 256, timeoutMs: 30_000 } });
      expect(r.status).toBe(200);
      expect(r.body.oomKilled).toBe(true);
      expect(r.body.ok).toBe(false);
      expect(r.body.timedOut).toBe(false);
      expect(Date.now() - t0).toBeLessThan(20_000);
      expect(((await (await fetch(`${base}/health`)).json()) as any).ok).toBe(true);
      expect(await leftoverContainers()).toBe("");
    },
    T,
  );

  test(
    "a fork bomb hits the pids limit (under gVisor: ends its own sandbox)",
    async () => {
      const r = await run(
        "import os\nn = 0\nerr = None\ntry:\n    for _ in range(10000):\n        if os.fork() == 0:\n            import time; time.sleep(30); os._exit(0)\n        n += 1\nexcept OSError as e:\n    err = type(e).__name__\nprint(n, err)",
        { limits: { pids: 32, timeoutMs: 5000 } },
      );
      expect(r.status).toBe(200);
      if (r.body.runtime === "runsc") {
        // gVisor's own threads share the container's pids cgroup: when the code's processes fill it,
        // gVisor can't make a thread and the sandbox exits (2026-12-06, runsc release-20261130.0),
        // instead of the code getting EAGAIN. Contained all the same: only this run ends.
        if (r.body.exitCode === null) expect(r.body.error).toContain("without a result");
        else expect(Number(r.body.stdout.trim().split(" ")[0])).toBeLessThan(32);
      } else {
        const [n, err] = r.body.stdout.trim().split(" ");
        expect(n).toMatch(/^\d+$/);
        expect(Number(n)).toBeLessThan(32);
        expect(err).not.toBe("None");
      }
      expect(((await (await fetch(`${base}/health`)).json()) as any).ok).toBe(true);
      expect(await leftoverContainers()).toBe("");
    },
    T,
  );

  test(
    "outputs are capped in size",
    async () => {
      const r = await run(
        "import os\nopen('/output/small.txt', 'w').write('ok')\ntry:\n    with open('/output/big.bin', 'wb') as f:\n        f.write(os.urandom(5 * 1024 * 1024))\nexcept OSError as e:\n    print('blocked', type(e).__name__)",
        { limits: { outputMb: 1 } },
      );
      expect(r.status).toBe(200);
      expect(r.body.stdout).toContain("blocked");
      expect(r.body.outputBytes).toBeLessThanOrEqual(1024 * 1024);
      const small = r.body.files.find((f: any) => f.name === "small.txt");
      expect(small && Buffer.from(small.b64, "base64").toString()).toBe("ok");
    },
    T,
  );

  test(
    "stdout floods are truncated, not buffered without bound",
    async () => {
      const r = await run("import sys\nfor _ in range(200000):\n    sys.stdout.write('x' * 100 + '\\n')", { limits: { timeoutMs: 20_000 } });
      expect(r.body.ok).toBe(true);
      expect(r.body.stdoutTruncated).toBe(true);
      expect(r.body.stdout.length).toBeLessThanOrEqual(64 * 1024);
    },
    T,
  );

  test(
    "killing the wrapper only ends the run",
    async () => {
      const r = await run("import os, signal\nos.kill(os.getppid(), signal.SIGKILL)\nimport time; time.sleep(60)", { limits: { timeoutMs: 5000 } });
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(false);
      expect(await leftoverContainers()).toBe("");
    },
    T,
  );
});

describe.skipIf(!canRun)("image", () => {
  test(
    "pandas, numpy, openpyxl, matplotlib with an Arabic font; outputs come back with hashes",
    async () => {
      const r = await run(
        `
import pandas as pd, numpy as np, matplotlib.pyplot as plt, onespace
from matplotlib import font_manager
df = pd.read_csv("/input/grades.csv")
df.to_excel("/output/grades.xlsx", index=False)
back = pd.read_excel("/output/grades.xlsx")
print("mean", float(np.mean(back["score"])))
print("amiri", "Amiri" in font_manager.findfont("Amiri", fallback_to_default=False))
onespace.arabic_plots()
plt.bar([onespace.ar(n) for n in df["name"]], df["score"])
plt.title(onespace.ar("الدرجات"))
plt.savefig("/output/chart.png")
`,
        { files: [{ name: "grades.csv", content: "name,score\nسارة,90\nأحمد,80\n" }] },
      );
      expect(r.body.exitCode).toBe(0);
      expect(r.body.stdout).toContain("mean 85.0");
      expect(r.body.stdout).toContain("amiri True");
      expect(r.body.stderr).not.toContain("missing from font");
      const names = r.body.files.map((f: any) => f.name).sort();
      expect(names).toEqual(["chart.png", "grades.xlsx"]);
      const png = r.body.files.find((f: any) => f.name === "chart.png");
      expect(Buffer.from(png.b64, "base64").subarray(1, 4).toString()).toBe("PNG");
      expect(png.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.body.inputs[0]).toMatchObject({ name: "grades.csv" });
    },
    T,
  );
});

/** Runs the image directly (not through the runner) with the given SANDBOX_EXPECT, code that prints RAN. */
async function runImageWith(expect: unknown | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "sbx-check-"));
  try {
    for (const sub of ["code", "input"]) {
      const d = join(dir, sub);
      mkdirSync(d);
      chmodSync(d, 0o755);
    }
    chmodSync(dir, 0o755);
    writeFileSync(join(dir, "code", "main.py"), 'print("RAN")', { mode: 0o444 });
    const args = [
      "run", "--rm", "--network", "none", "--read-only", "--user", "10001:10001", "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1",
      "--pids-limit", "64", "--ulimit", "nofile=256:256", "--ulimit", "core=0:0", "--ipc", "none",
      "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777",
      "--tmpfs", "/output:rw,nosuid,nodev,noexec,size=20m,mode=1777",
      "--tmpfs", "/dev/shm:rw,nosuid,nodev,noexec,size=1m,mode=1777",
      "--mount", `type=bind,source=${join(dir, "input")},target=/input,readonly`,
      "--mount", `type=bind,source=${join(dir, "code")},target=/code,readonly`,
      ...(expect === undefined ? [] : ["--env", `SANDBOX_EXPECT=${JSON.stringify(expect)}`]),
      IMAGE,
    ];
    const p = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe", env: dockerEnv() });
    const out = await new Response(p.stdout).text();
    await p.exited;
    return { raw: out, result: JSON.parse(out.slice(out.lastIndexOf(MARKER) + MARKER.length)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!canRun)("fail closed (the engine may ignore a flag)", () => {
  const asked = expectations({ timeoutMs: 30_000, memoryMb: 512, cpus: 1, pids: 64, outputMb: 20 }, "runc");

  test(
    "the isolation check passes when the container got what was asked",
    async () => {
      const { result, raw } = await runImageWith(asked);
      expect(result.checkFailures).toBeUndefined();
      expect(result.checks).toBe("passed");
      expect(raw).toContain("RAN");
    },
    T,
  );

  test(
    "a limit the container didn't get stops the run before any user code",
    async () => {
      // Ask for less than the container has: as if the engine had ignored --memory / --pids-limit / tmpfs size.
      const { result, raw } = await runImageWith({ ...asked, memoryBytes: 256 * 1024 * 1024, pids: 32, shmBytes: 1024, nofile: 64 });
      expect(result.checks).toBe("failed");
      expect(result.checkFailures).toEqual(expect.arrayContaining(["memory limit", "pids limit", "/dev/shm size", "nofile limit"]));
      expect(raw).not.toContain("RAN");
    },
    T,
  );

  test(
    "no expectations (an old runner) also refuses to run",
    async () => {
      const { result, raw } = await runImageWith(undefined);
      expect(result.checks).toBe("failed");
      expect(raw).not.toContain("RAN");
    },
    T,
  );

  test(
    "a runtime the engine doesn't list is refused, not silently replaced",
    async () => {
      const info = Bun.spawnSync(["docker", "info", "--format", "{{json .Runtimes}}"], { env: dockerEnv() });
      const listed = Object.keys(JSON.parse(info.stdout.toString() || "{}"));
      for (const runtime of ["runc", "runsc"] as const) {
        if (listed.includes(runtime)) expect(await resolveRuntime({ runtime })).toBe(runtime);
        else await expect(resolveRuntime({ runtime })).rejects.toBeInstanceOf(RuntimeUnavailable);
      }
      expect(listed).toContain(await resolveRuntime({ runtime: "auto" }));
    },
    T,
  );

  test(
    "/dev/shm is at most 1 MB through the runner",
    async () => {
      const res = await probe(`
import os
res["shm"] = os.statvfs("/dev/shm").f_blocks * os.statvfs("/dev/shm").f_frsize if os.path.exists("/dev/shm") else 0
`);
      expect(res.shm).toBeLessThanOrEqual(1024 * 1024);
    },
    T,
  );
});
