// plans/23 step 1: knowing when sandbox-runner is stale. The runner's /health says its own API version
// (`runner`), the run image's version and features read from the image itself (`imageVersion`,
// `features`, `checks`) and the runtime. This file holds what this version of the app expects, judges
// a /health reply against it, and caches the answer briefly (the admin console asks on every visit).
//
// On 2026-12-05 the dev runner was a day old: plain runs worked, made tools could not. So a plain run
// on an older runner still goes through; what needs a newer one (the bridge for run_tool) asks
// `bridgeReady()` first and refuses up front with the same sentence the admin console shows.

import { sandboxConfig } from "./sandboxClient";

/** The runner API this app needs (sandbox-runner/src/server.ts RUNNER_PROTOCOL). 2: sessions (plans/23
 *  step 3). 3: the shell (exec and /workspace sync, plans/24 step 1). */
export const EXPECTED_RUNNER = 3;
/** The run image this app needs (sandbox-runner/image/Dockerfile, label onespace.sandbox.version). 7:
 *  sessions. 8: the shell (feature "exec"). 9: the `onespace` command in the shell (feature "cli"). */
export const EXPECTED_IMAGE = 9;
/** The runner protocol that has sessions; with an image that lists the "sessions" feature. */
export const SESSIONS_RUNNER = 2;
/** The runner protocol that has the shell and /workspace (plans/24); with an image that lists "exec". */
export const SHELL_RUNNER = 3;
/** What fixes "out of date": run in deploy/ (it rebuilds the runner and the run image together). */
export const UPDATE_COMMAND = "docker compose up -d --build";

/** Where installing gVisor is written down (plans/23 step 2), for the admin console's notices. */
export const GVISOR_DOC = "deploy/SETUP.md, 4b";

/** gvisorMissing: the runner requires gVisor (SANDBOX_REQUIRE_GVISOR=on) and the runtime isn't runsc, so nothing runs. */
export type SandboxState = "working" | "outOfDate" | "unreachable" | "unconfigured" | "gvisorMissing";
/** What is older than the app needs. */
export type SandboxOld = "runner" | "image" | "checks" | "bridge" | "sessions" | "shell";

export type SandboxStatus = {
  state: SandboxState;
  old: SandboxOld[];
  /** The OCI runtime runs use (runsc = gVisor, runc = plain Docker), when the runner says. */
  runtime: string | null;
  /** The runtime is not gVisor: plain namespaces and seccomp, weaker against kernel exploits. */
  weak: boolean;
  /** The runner refuses runs on anything but gVisor (SANDBOX_REQUIRE_GVISOR=on). */
  requireGvisor: boolean;
  /** Under gVisor: whether a script reaches the bridge socket (runsc with --host-uds=open). null: not
   *  gVisor, or the runner doesn't know (yet). false: made tools can't reach OneSpace. */
  gvisorBridge: boolean | null;
  doc: string;
  /** made tools (run_tool) can run: a runner and image with the bridge and the isolation check. */
  bridge: boolean;
  /** Sessions (plans/23 step 3) can run: runner protocol 2 and an image with the "sessions" feature.
   *  Without them one-shot runs (`/run`) still work, on an older runner too. */
  sessions: boolean;
  /** The agent's shell and /workspace (plans/24) can run: runner protocol 3 and an image with "exec".
   *  Without them python, made tools and one-shot runs still work; only the shell is out of date. */
  shell: boolean;
  runner: number | null;
  imageVersion: number | null;
  expected: { runner: number; image: number };
  command: string;
  checkedAt: number;
};

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

/**
 * A /health reply (or null: no answer) → the status. Pure, for the tests. A runner from before the
 * versions existed sends none of the fields: it is out of date on every count.
 */
export function judgeHealth(body: unknown, opts: { configured: boolean; now?: number }): SandboxStatus {
  const base = { old: [] as SandboxOld[], runtime: null, weak: false, requireGvisor: false, gvisorBridge: null, doc: GVISOR_DOC, bridge: false, sessions: false, shell: false, runner: null, imageVersion: null, expected: { runner: EXPECTED_RUNNER, image: EXPECTED_IMAGE }, command: UPDATE_COMMAND, checkedAt: opts.now ?? Date.now() };
  if (!opts.configured) return { ...base, state: "unconfigured" };
  const h = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  // No reply, or the runner can't reach its container engine / runtime: nothing runs.
  if (!h || h.docker !== true || typeof h.runtime !== "string") return { ...base, state: "unreachable" };
  const runner = num(h.runner);
  const imageVersion = h.image === false ? null : num(h.imageVersion);
  const features = Array.isArray(h.features) ? h.features.map(String) : [];
  const checks = h.checks === true && h.image !== false;
  const old: SandboxOld[] = [];
  if ((runner ?? 0) < EXPECTED_RUNNER) old.push("runner");
  if (h.image === false || (imageVersion ?? 0) < EXPECTED_IMAGE) old.push("image");
  if (!checks) old.push("checks");
  const bridge = (runner ?? 0) >= 1 && checks && features.includes("bridge");
  if (!bridge) old.push("bridge");
  const sessions = (runner ?? 0) >= SESSIONS_RUNNER && checks && features.includes("sessions");
  if (!sessions) old.push("sessions");
  // plans/24 step 4: the shell includes the `onespace` command (image 9, feature "cli").
  const shell = (runner ?? 0) >= SHELL_RUNNER && checks && features.includes("exec") && features.includes("cli");
  if (!shell) old.push("shell");
  const runtime = h.runtime;
  // plans/23 step 2 (a runner from before it sends neither field: not required, nothing known).
  const requireGvisor = h.requireGvisor === true;
  const g = runtime === "runsc" && h.gvisor && typeof h.gvisor === "object" ? (h.gvisor as Record<string, unknown>) : null;
  const gvisorBridge = typeof g?.bridge === "boolean" ? g.bridge : null;
  const state: SandboxState = requireGvisor && runtime !== "runsc" ? "gvisorMissing" : old.length ? "outOfDate" : "working";
  return { ...base, state, old, runtime, weak: !!runtime && runtime !== "runsc", requireGvisor, gvisorBridge, bridge, sessions, shell, runner, imageVersion };
}

const FRESH_MS = 30_000;
const FAILED_MS = 5_000;
let cache: { key: string; at: number; status: SandboxStatus } | null = null;

/** The runner's status, cached for 30 s (5 s after a failure). `fresh` asks again now. */
export async function sandboxStatus(opts: { fresh?: boolean } = {}): Promise<SandboxStatus> {
  const cfg = sandboxConfig();
  const key = cfg?.url ?? "";
  const now = Date.now();
  if (!opts.fresh && cache && cache.key === key && now - cache.at < (cache.status.state === "unreachable" ? FAILED_MS : FRESH_MS)) return cache.status;
  let body: unknown = null;
  if (cfg) {
    try {
      const r = await fetch(`${cfg.url}/health`, { signal: AbortSignal.timeout(5_000) });
      body = await r.json().catch(() => null);
    } catch {
      body = null;
    }
  }
  const status = judgeHealth(body, { configured: !!cfg, now });
  cache = { key, at: now, status };
  return status;
}

/** For tests: forget the cached status. */
export function forgetSandboxStatus() {
  cache = null;
}

/**
 * Whether a run that needs the bridge may start. Only a runner that answered and is known to be too
 * old refuses here; not configured or not reachable is left to callSandbox's own message.
 */
export async function bridgeReady(): Promise<boolean> {
  const s = await sandboxStatus();
  return s.state !== "outOfDate" || s.bridge;
}

/** The same for the shell and /workspace (plans/24): only a runner known to be too old refuses here. */
export async function shellReady(): Promise<boolean> {
  const s = await sandboxStatus();
  return s.state !== "outOfDate" || s.shell;
}
