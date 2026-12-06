// plans/23 step 1: knowing when sandbox-runner is stale. judgeHealth (old protocol, old image, no
// isolation check, no bridge, unreachable, not configured), the cache, and bridgeReady (what run_tool
// asks before a run that needs the bridge). A fake runner answers /health; no Docker needed.

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { bridgeReady, EXPECTED_IMAGE, EXPECTED_RUNNER, forgetSandboxStatus, GVISOR_DOC, judgeHealth, sandboxStatus, shellReady, UPDATE_COMMAND } from "../onebase/lib/sandboxHealth";
import { callSandbox, callSession, SandboxUnavailable, SessionFilesMissing } from "../onebase/lib/sandboxClient";
import { unkey } from "../src/i18n/msg";
import { arabic, msg, wordIn } from "../src/i18n/msg";

const current = { ok: true, docker: true, image: true, runtime: "runsc", runner: EXPECTED_RUNNER, imageVersion: EXPECTED_IMAGE, features: ["checks", "bridge", "sessions", "exec", "cli"], checks: true };
const on = { configured: true };

describe("judgeHealth", () => {
  test("a current runner and image: working; gVisor is not weak", () => {
    const s = judgeHealth(current, on);
    expect(s).toMatchObject({ state: "working", old: [], bridge: true, runtime: "runsc", weak: false, runner: EXPECTED_RUNNER, imageVersion: EXPECTED_IMAGE });
    expect(s.command).toBe(UPDATE_COMMAND);
  });

  test("runc works but is weaker than gVisor", () => {
    expect(judgeHealth({ ...current, runtime: "runc" }, on)).toMatchObject({ state: "working", weak: true, runtime: "runc" });
  });

  test("a runner from before the bridge (protocol 0): out of date (runner), no bridge, no sessions", () => {
    const s = judgeHealth({ ...current, runner: 0 }, on);
    expect(s.state).toBe("outOfDate");
    expect(s.old).toEqual(["runner", "bridge", "sessions", "shell"]);
    expect(s).toMatchObject({ bridge: false, sessions: false });
  });

  test("a runner and image from before sessions (protocol 1, image 6): out of date; made tools still run", () => {
    const s = judgeHealth({ ...current, runner: 1, imageVersion: 6, features: ["checks", "bridge"] }, on);
    expect(s).toMatchObject({ state: "outOfDate", old: ["runner", "image", "sessions", "shell"], bridge: true, sessions: false });
    // A new runner on the old image: still no sessions.
    expect(judgeHealth({ ...current, imageVersion: 6, features: ["checks", "bridge"] }, on)).toMatchObject({ old: ["image", "sessions", "shell"], sessions: false, bridge: true });
    // The current pair: sessions.
    expect(judgeHealth(current, on)).toMatchObject({ state: "working", sessions: true, old: [] });
    expect([EXPECTED_RUNNER, EXPECTED_IMAGE]).toEqual([3, 9]);
  });

  test("plans/24: a runner and image from before the shell (protocol 2, image 7): out of date for the shell only", () => {
    const s = judgeHealth({ ...current, runner: 2, imageVersion: 7, features: ["checks", "bridge", "sessions"] }, on);
    expect(s).toMatchObject({ state: "outOfDate", old: ["runner", "image", "shell"], bridge: true, sessions: true, shell: false });
    // The new runner on image 7: still no shell; the current pair has it.
    expect(judgeHealth({ ...current, imageVersion: 7, features: ["checks", "bridge", "sessions"] }, on)).toMatchObject({ old: ["image", "shell"], shell: false, sessions: true });
    expect(judgeHealth(current, on)).toMatchObject({ state: "working", shell: true });
    for (const lang of ["ar", "en"] as const) expect(wordIn(lang, msg("sandbox.old.shell")).length).toBeGreaterThan(3);
  });

  test("plans/24 step 4: image 8 (a shell without the onespace command): out of date for the shell", () => {
    const s = judgeHealth({ ...current, imageVersion: 8, features: ["checks", "bridge", "sessions", "exec"] }, on);
    expect(s).toMatchObject({ state: "outOfDate", old: ["image", "shell"], bridge: true, sessions: true, shell: false });
  });

  test("an older image: out of date (image); the bridge still works when it has it", () => {
    const s = judgeHealth({ ...current, imageVersion: EXPECTED_IMAGE - 1 }, on);
    expect(s).toMatchObject({ state: "outOfDate", old: ["image"], bridge: true });
  });

  test("an image built before the labels: out of date on image, check and bridge", () => {
    const s = judgeHealth({ ...current, imageVersion: null, features: [], checks: false }, on);
    expect(s.state).toBe("outOfDate");
    expect(s.old).toEqual(["image", "checks", "bridge", "sessions", "shell"]);
  });

  test("no isolation check: out of date, and no bridge (runs there are refused anyway)", () => {
    const s = judgeHealth({ ...current, checks: false }, on);
    expect(s.old).toEqual(["checks", "bridge", "sessions", "shell"]);
    expect(s.bridge).toBe(false);
  });

  test("a runner from before the versions (2026-12-05): out of date on every count", () => {
    const s = judgeHealth({ ok: true, docker: true, image: true, runtime: "runc" }, on);
    expect(s).toMatchObject({ state: "outOfDate", old: ["runner", "image", "checks", "bridge", "sessions", "shell"], bridge: false, sessions: false, shell: false, runner: null, imageVersion: null, weak: true });
  });

  test("the image is missing: out of date (image)", () => {
    const s = judgeHealth({ ...current, ok: false, image: false, imageVersion: null, features: [], checks: false }, on);
    expect(s.state).toBe("outOfDate");
    expect(s.old).toContain("image");
  });

  test("no reply, no Docker or no runtime: not reachable", () => {
    expect(judgeHealth(null, on).state).toBe("unreachable");
    expect(judgeHealth("nope", on).state).toBe("unreachable");
    expect(judgeHealth({ ...current, ok: false, docker: false, runtime: null }, on).state).toBe("unreachable");
    expect(judgeHealth({ ...current, ok: false, runtime: null, runtimeError: "runtime runsc is not available" }, on).state).toBe("unreachable");
  });

  test("not configured: says so, whatever the reply", () => {
    expect(judgeHealth(current, { configured: false })).toMatchObject({ state: "unconfigured", bridge: false, runtime: null });
  });

  test("gVisor required (SANDBOX_REQUIRE_GVISOR) but the runtime is runc: required but missing", () => {
    const s = judgeHealth({ ...current, ok: false, runtime: "runc", requireGvisor: true, gvisor: null }, on);
    expect(s).toMatchObject({ state: "gvisorMissing", requireGvisor: true, weak: true, runtime: "runc", gvisorBridge: null, doc: GVISOR_DOC });
    // Even on an old image the missing gVisor is what stops runs.
    expect(judgeHealth({ ...current, runtime: "runc", requireGvisor: true, imageVersion: EXPECTED_IMAGE - 1 }, on).state).toBe("gvisorMissing");
    // Required and met.
    expect(judgeHealth({ ...current, requireGvisor: true, gvisor: { bridge: true, hostUds: "open", by: "runtimeArgs" } }, on)).toMatchObject({ state: "working", requireGvisor: true, weak: false, gvisorBridge: true });
    // Not reachable still wins: nothing is known about the runtime.
    expect(judgeHealth({ ...current, ok: false, runtime: null, requireGvisor: true }, on).state).toBe("unreachable");
  });

  test("under gVisor: whether the made tools' connection gets through (--host-uds=open)", () => {
    expect(judgeHealth({ ...current, gvisor: { bridge: false, hostUds: "none", by: "runtimeArgs" } }, on)).toMatchObject({ state: "working", weak: false, gvisorBridge: false });
    expect(judgeHealth({ ...current, gvisor: { bridge: null, hostUds: null, by: "selfTest", error: "image missing" } }, on).gvisorBridge).toBeNull();
    // A runner from before step 2 says nothing: not required, nothing known.
    expect(judgeHealth(current, on)).toMatchObject({ requireGvisor: false, gvisorBridge: null });
    // A gvisor field on a runc runtime is ignored.
    expect(judgeHealth({ ...current, runtime: "runc", gvisor: { bridge: false } }, on).gvisorBridge).toBeNull();
  });

  test("the gVisor sentences name SETUP.md, in both languages", () => {
    for (const key of ["sandbox.weakBody", "sandbox.gvisorMissingBody", "sandbox.gvisorNoBridge"] as const) {
      const m = msg(key, { runtime: "runc", doc: GVISOR_DOC, flag: "--host-uds=open" });
      expect(arabic(m)).toContain("deploy/SETUP.md");
      expect(wordIn("en", m)).toContain("deploy/SETUP.md");
    }
    expect(wordIn("en", msg("sandbox.gvisorNoBridge", { flag: "--host-uds=open", doc: GVISOR_DOC }))).toContain("--host-uds=open");
  });

  test("the out-of-date sentence names the command, in both languages", () => {
    const m = msg("sandbox.outOfDate", { command: UPDATE_COMMAND });
    expect(arabic(m)).toContain(UPDATE_COMMAND);
    expect(wordIn("en", m)).toContain(UPDATE_COMMAND);
    expect(wordIn("en", m)).toContain("out of date");
  });
});

describe("sandboxStatus and bridgeReady against a fake runner", () => {
  let reply: unknown = current;
  let hits = 0;
  let sessionReply: { status: number; body: unknown } = { status: 200, body: {} };
  const srv = Bun.serve({
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname.startsWith("/sessions/")) return Response.json(sessionReply.body, { status: sessionReply.status });
      // /run on a runner that requires gVisor and lacks it (sandbox-runner/src/server.ts).
      if (new URL(req.url).pathname === "/run") return Response.json({ error: "gVisor (runsc) is required here", reason: "gvisorRequired" }, { status: 503 });
      if (new URL(req.url).pathname !== "/health") return new Response("no", { status: 404 });
      hits++;
      return Response.json(reply);
    },
  });
  const saved = { url: process.env.SANDBOX_URL, secret: process.env.SANDBOX_SECRET };
  beforeEach(() => {
    process.env.SANDBOX_URL = `http://127.0.0.1:${srv.port}`;
    process.env.SANDBOX_SECRET = "fake-secret-for-health-tests";
    reply = current;
    hits = 0;
    forgetSandboxStatus();
  });
  afterAll(() => {
    srv.stop(true);
    for (const [k, v] of [["SANDBOX_URL", saved.url], ["SANDBOX_SECRET", saved.secret]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    forgetSandboxStatus();
  });

  test("working; the answer is cached, and fresh asks again", async () => {
    expect((await sandboxStatus()).state).toBe("working");
    await sandboxStatus();
    expect(hits).toBe(1);
    reply = { ...current, runner: 0 };
    expect((await sandboxStatus()).state).toBe("working");
    expect((await sandboxStatus({ fresh: true })).state).toBe("outOfDate");
    expect(hits).toBe(2);
  });

  test("bridgeReady: refuses on a runner known to be too old, not on a current one", async () => {
    expect(await bridgeReady()).toBe(true);
    forgetSandboxStatus();
    reply = { ok: true, docker: true, image: true, runtime: "runc" };
    expect(await bridgeReady()).toBe(false);
    // An old image that still has the bridge: made tools run.
    forgetSandboxStatus();
    reply = { ...current, imageVersion: EXPECTED_IMAGE - 1 };
    expect(await bridgeReady()).toBe(true);
    // plans/24: the same runner has no shell, so syncing /workspace refuses up front.
    expect(await shellReady()).toBe(true);
    forgetSandboxStatus();
    reply = { ...current, runner: 2, imageVersion: 7, features: ["checks", "bridge", "sessions"] };
    expect(await shellReady()).toBe(false);
    expect(await bridgeReady()).toBe(true);
  });

  test("not reachable or not configured: left to the run's own message", async () => {
    process.env.SANDBOX_URL = "http://127.0.0.1:1";
    expect((await sandboxStatus()).state).toBe("unreachable");
    expect(await bridgeReady()).toBe(true);
    delete process.env.SANDBOX_URL;
    expect((await sandboxStatus()).state).toBe("unconfigured");
    expect(await bridgeReady()).toBe(true);
  });

  test("a runner that requires gVisor and lacks it: the status says so, and a run is refused in the reader's language", async () => {
    reply = { ...current, ok: false, runtime: "runc", requireGvisor: true, gvisor: null };
    expect((await sandboxStatus()).state).toBe("gvisorMissing");
    // The run reaches the runner, which refuses with its reason; the app words it.
    expect(await bridgeReady()).toBe(true);
    const err = await callSandbox({ code: "print(1)", files: [], limits: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(SandboxUnavailable);
    const { msg: m } = unkey(err.message);
    expect(m).toEqual({ key: "sandbox.gvisorRequiredRun" });
    expect(wordIn("en", m!)).toContain("requires gVisor");
  });

  test("callSession (plans/23 step 3): the result; missing files to resend; busy and old runners in the reader's language", async () => {
    const run = { code: "print(1)", files: [{ name: "d.csv", sha256: "a".repeat(64) }], limits: {} };
    sessionReply = { status: 200, body: { ok: true, stdout: "1\n", session: "continued", received: [], removed: [] } };
    expect(await callSession("k".repeat(32), run)).toMatchObject({ ok: true, session: "continued" });
    sessionReply = { status: 409, body: { reason: "missingFiles", missing: ["d.csv"], session: "new" } };
    const missing = await callSession("k".repeat(32), run).catch((e) => e);
    expect(missing).toBeInstanceOf(SessionFilesMissing);
    expect(missing).toMatchObject({ missing: ["d.csv"], session: "new" });
    sessionReply = { status: 503, body: { reason: "sessionsFull", error: "every session is busy" } };
    const busy = await callSession("k".repeat(32), run).catch((e) => e);
    expect(busy).toBeInstanceOf(SandboxUnavailable);
    expect(unkey(busy.message).msg).toEqual({ key: "sandbox.sessionsFull" });
    // A runner from before sessions (no route) or an image without them: the admin console's sentence.
    for (const old of [{ status: 404, body: { error: "not found" } }, { status: 503, body: { reason: "sessionsUnsupported" } }]) {
      sessionReply = old;
      const e = await callSession("k".repeat(32), run).catch((x) => x);
      expect(e).toBeInstanceOf(SandboxUnavailable);
      const m = unkey(e.message).msg!;
      expect(m).toMatchObject({ key: "sandbox.outOfDate" });
      expect(wordIn("en", m)).toContain(UPDATE_COMMAND);
    }
  });

  test("the status carries no secret", async () => {
    const s = await sandboxStatus();
    expect(JSON.stringify(s)).not.toContain("fake-secret");
  });
});
