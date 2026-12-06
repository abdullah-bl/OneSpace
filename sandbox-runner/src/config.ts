// Runner configuration from the environment, and the hard ceilings every request is clamped to.

import { tmpdir } from "node:os";
import { join } from "node:path";

export type Limits = {
  /** Wall-clock limit for the user code, in ms. */
  timeoutMs: number;
  /** Memory (RAM, no swap) for the whole container, in MB. */
  memoryMb: number;
  /** CPU cores (fractional allowed). */
  cpus: number;
  /** Max processes/threads in the container. */
  pids: number;
  /** Max total size of /output (and of any single file the code writes), in MB. */
  outputMb: number;
};

export type Config = {
  secret: string;
  host: string;
  port: number;
  image: string;
  /** Container engine's API socket (DOCKER_HOST for the docker CLI), e.g. unix:///run/kiri/docker.sock. Unset: the CLI's default. */
  dockerHost?: string;
  /** "auto" picks gVisor (runsc) when the engine has it registered, else the engine's default runtime.
   *  A runtime named here that the engine doesn't list is refused (no silent fallback). */
  runtime: "auto" | "runc" | "runsc";
  /** SANDBOX_REQUIRE_GVISOR (default off): when on and the runtime isn't runsc, /health says ok:false
   *  and every run is refused (503, reason "gvisorRequired"). plans/23 What 6 leaves the choice to production. */
  requireGvisor: boolean;
  workdir: string;
  /** SANDBOX_INSTANCE: this runner's container label. Start-up cleanup removes only containers with it,
   *  so each runner on one Docker host needs its own. */
  instance: string;
  maxConcurrency: number;
  maxInputMb: number;
  defaults: Limits;
  ceilings: Limits;
  /** plans/23 step 3: sessions (one container that keeps its Python variables between runs). */
  sessions: {
    /** SANDBOX_MAX_SESSIONS: sessions at once; when full the longest-idle one ends, never a busy one. */
    max: number;
    /** SANDBOX_SESSION_IDLE_MS: a session with no run for this long ends. */
    idleMs: number;
    /** SANDBOX_SESSION_MAX_AGE_MS: a session ends this long after it started (never during a run). */
    maxAgeMs: number;
    /** SANDBOX_SESSION_DISK_MB: a session's /input and /output together. */
    diskMb: number;
    /** SANDBOX_WARM (default 2; 0 turns it off): session containers started ahead, with no files and no
     *  owner, already past the isolation check. They count toward `max` like sessions (sessions.ts). */
    warm: number;
    /** SANDBOX_WORKSPACE_MB (default 200; plans/24): what a session's /workspace may hold from the app
     *  (PUT /sessions/:key/files refuses more). Its tmpfs is this plus the output size, so a command
     *  has room to write; it takes the session's memory as it fills. */
    workspaceMb: number;
  };
};

/** A whole number, 0 allowed (unset, empty or not a number: the default). */
const count = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : d;
};

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n > 0 ? n : d;
};

/** on/off (also true/false, yes/no, 1/0); unset or empty is off; anything else is refused. */
function onOff(v: string | undefined, name: string): boolean {
  const s = (v ?? "").trim().toLowerCase();
  if (["", "off", "false", "no", "0"].includes(s)) return false;
  if (["on", "true", "yes", "1"].includes(s)) return true;
  throw new Error(`${name} must be on or off`);
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const secret = env.SANDBOX_SECRET ?? "";
  if (secret.length < 16) throw new Error("SANDBOX_SECRET must be set (at least 16 characters)");
  const dockerHost = env.SANDBOX_DOCKER_HOST;
  if (dockerHost && !/^(unix|tcp|ssh|npipe):\/\//.test(dockerHost)) throw new Error("SANDBOX_DOCKER_HOST must be a URL like unix:///run/kiri/docker.sock");
  const runtime = (env.SANDBOX_RUNTIME ?? "auto") as Config["runtime"];
  if (!["auto", "runc", "runsc"].includes(runtime)) throw new Error("SANDBOX_RUNTIME must be auto, runc or runsc");
  const requireGvisor = onOff(env.SANDBOX_REQUIRE_GVISOR, "SANDBOX_REQUIRE_GVISOR");
  if (requireGvisor && runtime === "runc") throw new Error("SANDBOX_REQUIRE_GVISOR=on needs SANDBOX_RUNTIME auto or runsc, not runc");
  const ceilings: Limits = {
    timeoutMs: num(env.SANDBOX_MAX_TIMEOUT_MS, 120_000),
    memoryMb: num(env.SANDBOX_MAX_MEMORY_MB, 2048),
    cpus: num(env.SANDBOX_MAX_CPUS, 2),
    pids: num(env.SANDBOX_MAX_PIDS, 256),
    outputMb: num(env.SANDBOX_MAX_OUTPUT_MB, 50),
  };
  return {
    secret,
    host: env.SANDBOX_HOST ?? "127.0.0.1",
    port: num(env.SANDBOX_PORT, 8787),
    image: env.SANDBOX_IMAGE ?? "onespace-sandbox:9",
    dockerHost: env.SANDBOX_DOCKER_HOST || undefined,
    runtime,
    requireGvisor,
    workdir: env.SANDBOX_WORKDIR ?? join(tmpdir(), "onespace-sandbox"),
    instance: (env.SANDBOX_INSTANCE || "1").replace(/[^\w.-]/g, "_"),
    maxConcurrency: Math.floor(num(env.SANDBOX_MAX_CONCURRENCY, 2)),
    maxInputMb: num(env.SANDBOX_MAX_INPUT_MB, 100),
    defaults: clamp({ timeoutMs: 30_000, memoryMb: 512, cpus: 1, pids: 64, outputMb: 20 }, ceilings),
    ceilings,
    sessions: {
      max: Math.floor(num(env.SANDBOX_MAX_SESSIONS, 8)),
      idleMs: num(env.SANDBOX_SESSION_IDLE_MS, 20 * 60_000),
      maxAgeMs: num(env.SANDBOX_SESSION_MAX_AGE_MS, 2 * 60 * 60_000),
      diskMb: num(env.SANDBOX_SESSION_DISK_MB, num(env.SANDBOX_MAX_INPUT_MB, 100) + ceilings.outputMb),
      warm: count(env.SANDBOX_WARM, 2),
      workspaceMb: num(env.SANDBOX_WORKSPACE_MB, 200),
    },
  };
}

/** Request limits → effective limits: missing values take the default, everything is capped by the ceiling. */
export function effectiveLimits(req: Partial<Limits> | undefined, cfg: Pick<Config, "defaults" | "ceilings">): Limits {
  const merged = { ...cfg.defaults };
  for (const k of Object.keys(merged) as (keyof Limits)[]) {
    const v = req?.[k];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) merged[k] = v;
  }
  return clamp(merged, cfg.ceilings);
}

function clamp(l: Limits, c: Limits): Limits {
  return {
    timeoutMs: Math.max(100, Math.min(Math.floor(l.timeoutMs), c.timeoutMs)),
    memoryMb: Math.max(64, Math.min(Math.floor(l.memoryMb), c.memoryMb)),
    cpus: Math.max(0.1, Math.min(l.cpus, c.cpus)),
    pids: Math.max(16, Math.min(Math.floor(l.pids), c.pids)),
    outputMb: Math.max(1, Math.min(Math.floor(l.outputMb), c.outputMb)),
  };
}
