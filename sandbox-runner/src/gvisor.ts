// plans/23 step 2: gVisor (runsc) by default where it can run, and knowing whether the bridge works
// under it. The bridge (bridge.ts), and later each session's socket, is a unix socket the runner opens
// on the host and mounts into the container. gVisor refuses to connect to host sockets unless runsc
// runs with --host-uds=open (or =all), so a runsc registered without it runs plain analysis but every
// made tool's call fails.
//
// At start-up, when the runtime is runsc, the runner checks this once: first from the engine's own
// runtime list (`docker info` shows the runtimeArgs the daemon passes to runsc), and when that doesn't
// say, by one tiny self-test run whose script connects to a bridge socket. /health reports the result
// as `gvisor`. Without runsc nothing here runs and `gvisor` is null.

import type { Config } from "./config";
import { engineRuntimes, runInContainer } from "./docker";

/** runsc's --host-uds values (runsc/config/flags.go, gVisor release-20261130.0): none|open|create|all. */
export type HostUds = "none" | "open" | "create" | "all";

export type GvisorCheck = {
  /** A script under runsc can reach the bridge socket. null: not known (the self-test couldn't run). */
  bridge: boolean | null;
  /** --host-uds as the engine passes it to runsc; null when its runtimeArgs don't say. */
  hostUds: HostUds | null;
  /** How `bridge` was found: from the runtime's args, or by running the self-test. */
  by: "runtimeArgs" | "selfTest";
  /** Why the self-test couldn't decide (no image, the isolation check failed…). */
  error?: string;
};

const VALUES: HostUds[] = ["none", "open", "create", "all"];

/**
 * --host-uds from runsc's runtime args, the last one winning, as Go's flag package reads them:
 * `-host-uds=open`, `--host-uds=open`, `--host-uds open`. The deprecated `--fsgofer-host-uds`
 * (a bool) means open. null: the args don't set it (runsc's default is none, but it may be set
 * elsewhere, e.g. a wrapper script as the runtime's path, so the caller tests it instead).
 */
export function hostUdsFromArgs(args: unknown): HostUds | null {
  if (!Array.isArray(args)) return null;
  let found: HostUds | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    const m = /^--?([\w-]+)(?:=(.*))?$/.exec(a);
    if (!m) continue;
    const [, name, inline] = m;
    if (name === "host-uds") {
      const v = (inline ?? String(args[++i] ?? "")).trim().toLowerCase();
      // runsc refuses to start with any other value; treat it as not set.
      found = VALUES.includes(v as HostUds) ? (v as HostUds) : null;
    } else if (name === "fsgofer-host-uds") {
      if (inline === undefined || /^(true|1|t)$/i.test(inline)) found = "open";
    }
  }
  return found;
}

/** Whether a --host-uds value lets a script connect to the host's socket. */
export const udsOpens = (v: HostUds) => v === "open" || v === "all";

/** The self-test script: connects to the run's bridge socket and asks once. */
export const SELF_TEST_CODE = `import socket
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.settimeout(10)
try:
    s.connect("/bridge/bridge.sock")
    s.sendall(b'{"op":"selfTest"}\\n')
    print("BRIDGE " + s.makefile().readline().strip())
except OSError as e:
    print("BRIDGE-FAILED " + type(e).__name__ + " " + str(e.errno))
`;

/**
 * One tiny run under the configured runtime, with a bridge to a throwaway address in this process
 * that answers the self-test. true: the script reached it; false: it couldn't connect; null with
 * `error`: the run itself failed (no image, isolation check), so nothing is known about the bridge.
 */
export async function bridgeSelfTest(cfg: Config): Promise<{ ok: boolean | null; error?: string }> {
  const answer = "pong-" + crypto.randomUUID();
  const fake = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ status: "ok", data: answer }) });
  try {
    const r = await runInContainer(cfg, {
      code: SELF_TEST_CODE,
      bridge: { url: `http://127.0.0.1:${fake.port}/self-test`, token: "self-test-" + crypto.randomUUID().replaceAll("-", "") },
      limits: { timeoutMs: 20_000, memoryMb: 256, cpus: 1, pids: 32, outputMb: 1 },
    });
    if (r.stdout.includes(answer)) return { ok: true };
    if (r.stdout.includes("BRIDGE-FAILED")) return { ok: false, error: r.stdout.trim().slice(0, 200) };
    return { ok: null, error: (r.error ?? r.stderr ?? "no result").slice(0, 200) };
  } catch (e) {
    return { ok: null, error: e instanceof Error ? e.message.slice(0, 200) : "self-test failed" };
  } finally {
    fake.stop(true);
  }
}

/**
 * Whether the bridge works under runsc. Reads runsc's args from the engine first; when they don't say
 * (or the engine can't be asked), runs the self-test. `deps` is for tests.
 */
export async function checkGvisor(
  cfg: Config,
  deps: { runtimeArgs?: () => Promise<unknown>; selfTest?: () => Promise<{ ok: boolean | null; error?: string }> } = {},
): Promise<GvisorCheck> {
  const readArgs = deps.runtimeArgs ?? (async () => (await engineRuntimes()).runtimes.runsc?.runtimeArgs);
  let hostUds: HostUds | null = null;
  try {
    hostUds = hostUdsFromArgs(await readArgs());
  } catch {}
  if (hostUds) return { bridge: udsOpens(hostUds), hostUds, by: "runtimeArgs" };
  const t = await (deps.selfTest ?? (() => bridgeSelfTest(cfg)))();
  return { bridge: t.ok, hostUds, by: "selfTest", ...(t.ok === true ? {} : t.error ? { error: t.error } : {}) };
}
