// plans/23 step 1: knowing when sandbox-runner is stale. judgeHealth (old protocol, old image, no
// isolation check, no bridge, unreachable, not configured), the cache, and bridgeReady (what run_tool
// asks before a run that needs the bridge). A fake runner answers /health; no Docker needed.

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { bridgeReady, EXPECTED_IMAGE, EXPECTED_RUNNER, forgetSandboxStatus, judgeHealth, sandboxStatus, UPDATE_COMMAND } from "../onebase/lib/sandboxHealth";
import { arabic, msg, wordIn } from "../src/i18n/msg";

const current = { ok: true, docker: true, image: true, runtime: "runsc", runner: EXPECTED_RUNNER, imageVersion: EXPECTED_IMAGE, features: ["checks", "bridge"], checks: true };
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

  test("an older runner protocol: out of date (runner), and no bridge", () => {
    const s = judgeHealth({ ...current, runner: EXPECTED_RUNNER - 1 }, on);
    expect(s.state).toBe("outOfDate");
    expect(s.old).toContain("runner");
    expect(s.old).toContain("bridge");
    expect(s.bridge).toBe(false);
  });

  test("an older image: out of date (image); the bridge still works when it has it", () => {
    const s = judgeHealth({ ...current, imageVersion: EXPECTED_IMAGE - 1 }, on);
    expect(s).toMatchObject({ state: "outOfDate", old: ["image"], bridge: true });
  });

  test("an image built before the labels: out of date on image, check and bridge", () => {
    const s = judgeHealth({ ...current, imageVersion: null, features: [], checks: false }, on);
    expect(s.state).toBe("outOfDate");
    expect(s.old).toEqual(["image", "checks", "bridge"]);
  });

  test("no isolation check: out of date, and no bridge (runs there are refused anyway)", () => {
    const s = judgeHealth({ ...current, checks: false }, on);
    expect(s.old).toEqual(["checks", "bridge"]);
    expect(s.bridge).toBe(false);
  });

  test("a runner from before the versions (2026-12-05): out of date on every count", () => {
    const s = judgeHealth({ ok: true, docker: true, image: true, runtime: "runc" }, on);
    expect(s).toMatchObject({ state: "outOfDate", old: ["runner", "image", "checks", "bridge"], bridge: false, runner: null, imageVersion: null, weak: true });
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
  const srv = Bun.serve({
    port: 0,
    fetch(req) {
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
  });

  test("not reachable or not configured: left to the run's own message", async () => {
    process.env.SANDBOX_URL = "http://127.0.0.1:1";
    expect((await sandboxStatus()).state).toBe("unreachable");
    expect(await bridgeReady()).toBe(true);
    delete process.env.SANDBOX_URL;
    expect((await sandboxStatus()).state).toBe("unconfigured");
    expect(await bridgeReady()).toBe(true);
  });

  test("the status carries no secret", async () => {
    const s = await sandboxStatus();
    expect(JSON.stringify(s)).not.toContain("fake-secret");
  });
});
