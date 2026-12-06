// plans/23 step 3: sessions. One container per session that keeps its Python variables between runs.
//
// The app names a session with an opaque key (a hash of workspace + chat + person; the runner never
// sees names). The first run with a key starts the session: one container with the same isolation as
// a one-shot run (docker.ts containerArgs: no network, read-only root, memory/CPU/pids ceilings held
// for the session's life), running `entry.py --session`. Its isolation check runs once, before
// anything else; a session that fails it never runs a cell. The container connects to a unix socket
// the runner listens on in the session's own folder (/session, read-only; under gVisor runsc needs
// --host-uds=open, as for the bridge), says hello, and then runs one cell per run.
//
//   - Runs into one session are serialized. Each run has its own time limit; a run that times out ends
//     the whole session (the container is removed), never just the cell, and the next run says "new".
//   - Files: a run sends only the files the session doesn't have yet; the others are named with their
//     sha256 (`{ name, sha256 }`). A name the session doesn't have answers 409 `missingFiles`.
//   - /input and /output together are held to SANDBOX_SESSION_DISK_MB.
//   - The bridge: each run that carries one opens its own socket in the session's /bridge with that
//     run's token, and closes it when the run ends. Between runs there is no socket and no token.
//   - At most SANDBOX_MAX_SESSIONS: a new one ends the longest-idle session, never a busy one; when all
//     are busy it is refused (503 `sessionsFull`). Idle and age limits end sessions between runs.
//   - Sessions live in memory only. At start-up the runner removes every container with its instance
//     label (docker.ts removeStaleContainers) and this instance's session folders.
//
// plans/23 step 6: the warm pool (SANDBOX_WARM, default 2). The runner keeps that many session
// containers started ahead: each with its own fresh folder (input, bridge, session), its own socket,
// the same `docker run` as a session (containerArgs: limits, labels, runtime, --network none), and
// already past its isolation check (the hello). It has no key, no files and no owner. A new session
// takes a ready one whose limits, runtime and image match (the folder becomes the session's: files go
// into its /input after start, as they always did; bind mounts show them live), else starts cold; either
// way a replacement starts in the background. A warm container is handed to one session only: when
// that session ends, the container and its folder go, never back to the pool.
//   - Room: warm containers hold memory like sessions, so sessions + warm stay within
//     SANDBOX_MAX_SESSIONS. The pool fills only free room (never ends a session for it), and a new
//     session that finds no ready one drops warm ones first, before it ends an idle session.
//
// plans/24 step 1: the shell (image 8, feature "exec"). Every session container also has /workspace, a
// tmpfs (SANDBOX_WORKSPACE_MB + the output size). POST /sessions/:key/exec sends a command down the same
// socket as a cell; entry.py runs `bash -lc` in /workspace in a fresh process and replies with the output
// (first and last 15 KB) and the files the command added, changed or removed. PUT /sessions/:key/files
// syncs /workspace by path and sha256: the session plans (refusing unsafe paths, missing data, or more
// than the limit) and then reads only the bytes it asked for. A command over its time ends the session.
//   - Replaced when older than the session age limit, when the image changes (its id, so a rebuild
//     under the same tag counts), when new sessions ask for other limits, and when one dies; a start
//     that fails or dies backs off (1 s, doubling to 5 min) and /health reports it.

import { createServer, type Server, type Socket } from "node:net";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { checkBridge, openBridge, type BridgeSpec } from "./bridge";
import { effectiveLimits, type Config, type Limits } from "./config";
import {
  BadRequest,
  containerArgs,
  docker,
  dockerEnv,
  gvisorRequiredError,
  imageInfo,
  readCapped,
  resolveRuntime,
  safeInputName,
  sha256,
  type OutputFile,
  type RunRequest,
  type RunResult,
} from "./docker";

/** The app's session key: an opaque hash, nothing else. */
export const SESSION_KEY = /^[A-Za-z0-9_-]{16,128}$/;
/** Session containers carry this label besides the instance label. */
export const SESSION_LABEL = "onespace.sandbox.session=1";
/** Time for a session's container to start and pass its isolation check. */
const START_MS = 30_000;
/** On top of a run's own time limit, for the reply to arrive. */
const CELL_GRACE_MS = 1_500;
const MB = 1024 * 1024;

/** Why a session ended (reported to the app on the run that ended it, and to GET /sessions callers). */
export type EndReason = "timeout" | "oom" | "exited" | "output" | "idle" | "age" | "evicted" | "deleted" | "startFailed" | "shutdown" | "stale" | "syncFailed";

/** A file of a session run: its bytes (`b64`), or only its `sha256` when the session already has it. */
export type SessionFile = { name: string; b64?: string; sha256?: string };
export type SessionRunRequest = Omit<RunRequest, "files"> & { files?: SessionFile[] };
export type SessionRunResult = RunResult & {
  /** "new": this run started the session (nothing from earlier runs is there); "continued": it ran in one. */
  session: "new" | "continued";
  /** The files this run wrote into /input (`inputs` lists every file the session has). */
  received: string[];
  /** /output files gone since the last run (`files` holds only the new or changed ones). */
  removed: string[];
  /** The cell's error in one line, e.g. "NameError: name 'x' is not defined" (the traceback is in stderr). */
  exception?: string;
  /** Set when this run ended the session: the next run starts a new one. */
  sessionEnded?: EndReason;
};

// ---------------------------------------------------------------- the shell (plans/24 step 1, image 8)

/** A shell command's own time when the request names none (plans/24: 60 s, at most the ceiling). */
const EXEC_TIMEOUT_MS = 60_000;
/** On top of a command's time: the container ends it itself, then lists the changes. */
const EXEC_GRACE_MS = 15_000;
/** stdout and stderr each keep their first and last this many bytes (plans/24: ~15 KB each). */
const EXEC_KEEP_BYTES = 15 * 1024;
const COMMAND_MAX = 64 * 1024;
/** Files named in one sync (each way). */
const SYNC_FILES_MAX = 20_000;
/** A sync's plan and its result each arrive within this (plus 1 s per 10 MB sent). */
const SYNC_MS = 30_000;

/** A /workspace file to sync: its bytes (`b64`), or only its `sha256` when the session has it already. */
export type WorkspaceFile = { path: string; sha256?: string; b64?: string };
export type SyncRequest = { files?: WorkspaceFile[]; remove?: string[]; complete?: boolean; limits?: Partial<Limits> };
export type SyncResult = {
  session: "new" | "continued";
  added: string[];
  replaced: string[];
  removed: string[];
  /** Listed files the session had already, with the same sha256 (nothing written). */
  unchanged: number;
  /** Path → why it was not applied (rare: a disk error, or a link put there after the check). */
  errors: Record<string, string>;
  workspaceBytes: number;
  workspaceFiles: number;
  limitBytes: number;
};
type DecodedSync = { files: { path: string; sha256: string; bytes?: Buffer }[]; remove: string[]; complete: boolean; bytes: number };

export type ExecRequest = SyncRequest & { command: string; timeoutSeconds?: number; bridge?: { url: string; token: string } };
/** A file under /workspace the command added, changed or removed (/workspace/.tmp/ never counts). */
export type ExecChange = { path: string; kind: "added" | "changed" | "removed"; size: number | null; sha256: string | null; b64?: string; dataOmitted?: boolean };
export type ExecResult = {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  oomKilled: boolean;
  durationMs: number;
  /** The first and last ~15 KB, with a line saying how many bytes were cut between them. */
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  /** All the command wrote, and how much of it is not in `stdout` / `stderr`. */
  stdoutBytes: number;
  stderrBytes: number;
  stdoutCutBytes: number;
  stderrCutBytes: number;
  /** At most 50, by path; `changesTotal` counts them all. */
  changes: ExecChange[];
  changesTotal: number;
  changesTruncated: boolean;
  workspaceBytes: number;
  error?: string;
  limits: Limits;
  runtime: string;
  image: string;
  session: "new" | "continued";
  sessionEnded?: EndReason;
  /** The sync this request carried, done before the command. */
  synced?: SyncResult;
};

/** Why a /workspace path is refused, or null: relative, inside, no `.`/`..`, not the scratch folder. */
export function workspacePathError(p: unknown): string | null {
  if (typeof p !== "string" || !p) return "not a path";
  if (p.startsWith("/")) return "absolute: give it relative to /workspace";
  if (p.includes("\0")) return "has a NUL";
  if (Buffer.byteLength(p) > 1024) return "too long";
  const parts = p.split("/");
  if (parts.some((x) => x === "" || x === "." || x === "..")) return "outside /workspace";
  if (parts.some((x) => Buffer.byteLength(x) > 255)) return "a name is too long";
  if (parts[0] === ".tmp") return "the scratch folder is never synced";
  return null;
}

const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;
const workspaceFullMessage = (bytes: number, limit: number) =>
  `the workspace would hold ${mb(Number(bytes) || 0)}, over its limit of ${mb(Number(limit) || 0)} (SANDBOX_WORKSPACE_MB); send fewer files`;

const execFailed = (s: Pick<Session, "limits" | "runtime">, image: string, limits: Limits, extra: Partial<ExecResult>): ExecResult => ({
  ok: false,
  exitCode: null,
  timedOut: false,
  oomKilled: false,
  durationMs: 0,
  stdout: "",
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutBytes: 0,
  stderrBytes: 0,
  stdoutCutBytes: 0,
  stderrCutBytes: 0,
  changes: [],
  changesTotal: 0,
  changesTruncated: false,
  workspaceBytes: 0,
  limits: { ...s.limits, timeoutMs: limits.timeoutMs },
  runtime: s.runtime,
  image,
  session: "new",
  ...extra,
});

/** A refusal with an HTTP status and a reason the app can act on. */
export class SessionRefused extends Error {
  constructor(
    public status: number,
    public reason: string,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

type LineEvent = { kind: "line"; line: string } | { kind: "closed" } | { kind: "timeout" } | { kind: "overflow" };

/** One JSON line at a time from the session's socket, with a size cap per line. */
class Lines {
  private chunks: Buffer[] = [];
  private size = 0;
  private queue: LineEvent[] = [];
  private waiter: ((e: LineEvent) => void) | null = null;
  closed = false;
  /** Called once when the socket closes (a warm container watches for its death with it). */
  onClose: (() => void) | null = null;
  max = MB;

  constructor(readonly sock: Socket) {
    sock.on("data", (c: Buffer) => this.onData(c));
    sock.on("close", () => {
      this.closed = true;
      this.push({ kind: "closed" });
      const cb = this.onClose;
      this.onClose = null;
      cb?.();
    });
    sock.on("error", () => {});
  }

  private onData(c: Buffer) {
    let start = 0;
    for (;;) {
      const nl = c.indexOf(10, start);
      if (nl < 0) {
        const rest = c.subarray(start);
        this.size += rest.length;
        if (this.size > this.max) {
          this.chunks = [];
          this.size = 0;
          this.push({ kind: "overflow" });
          this.sock.destroy();
          return;
        }
        if (rest.length) this.chunks.push(rest);
        return;
      }
      this.chunks.push(c.subarray(start, nl));
      const line = Buffer.concat(this.chunks).toString("utf8");
      this.chunks = [];
      this.size = 0;
      this.push({ kind: "line", line });
      start = nl + 1;
    }
  }

  private push(e: LineEvent) {
    const w = this.waiter;
    if (w) {
      this.waiter = null;
      w(e);
    } else this.queue.push(e);
  }

  next(timeoutMs: number): Promise<LineEvent> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.closed) return Promise.resolve({ kind: "closed" });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        resolve({ kind: "timeout" });
      }, timeoutMs);
      this.waiter = (e) => {
        clearTimeout(timer);
        resolve(e);
      };
    });
  }

  send(obj: unknown) {
    this.sock.write(JSON.stringify(obj) + "\n");
  }
}

/** A session container: a session's, or a warm one's before it has an owner. */
type Box = {
  /** The container's name. */
  name: string;
  /** Its own folder: input, bridge, session (each mounted read-only). */
  dir: string;
  /** Memory, CPU, pids and the /output size: fixed when the container starts, held for its life. */
  limits: Limits;
  runtime: string;
  ended: EndReason | null;
  server: Server | null;
  lines: Lines | null;
  proc: Subprocess | null;
};

/** A warm container: started, past its isolation check once `ready`, no key, no files. */
type Warm = Box & { shape: string; imageId: string; created: number; ready: boolean };

type Session = Box & {
  key: string;
  created: number;
  lastUsed: number;
  /** Runs queued or running: a session with any is busy (never evicted, never expired). */
  pending: number;
  runs: number;
  started: boolean;
  /** Its container came from the warm pool (already running when the first run comes). */
  warm: boolean;
  inputs: Map<string, { size: number; sha256: string }>;
  outputUsed: number;
  queue: Promise<unknown>;
};

/** What a warm container must match to be taken: the limits held for a container's life, and the runtime. */
const shapeOf = (l: Limits, runtime: string) => `${l.memoryMb}/${l.cpus}/${l.pids}/${l.outputMb}/${runtime}`;
const WARM_BACKOFF_MS = 1_000;
const WARM_BACKOFF_MAX_MS = 5 * 60_000;
/** A warm container up this long before it died counts as having worked (the back-off starts over). */
const WARM_HEALTHY_MS = 60_000;

type Decoded = { name: string; bytes?: Buffer; sha256: string };

const failed = (s: Pick<Session, "limits" | "runtime" | "inputs">, image: string, limits: Limits, extra: Partial<SessionRunResult>): SessionRunResult => ({
  ok: false,
  exitCode: null,
  timedOut: false,
  oomKilled: false,
  durationMs: 0,
  stdout: "",
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
  files: [],
  outputBytes: 0,
  outputTruncated: false,
  limits: { ...s.limits, timeoutMs: limits.timeoutMs },
  runtime: s.runtime,
  image,
  inputs: [...s.inputs].map(([name, f]) => ({ name, ...f })),
  session: "new",
  received: [],
  removed: [],
  ...extra,
});

/** "45.3MiB / 512MiB" (docker stats) → bytes. */
export function parseMemUsage(s: string): number | null {
  const m = /^\s*([\d.]+)\s*([KMGT]?i?B)/i.exec(s);
  if (!m) return null;
  const unit = m[2]!.toUpperCase();
  const pow = { B: 0, KB: 1, KIB: 1, MB: 2, MIB: 2, GB: 3, GIB: 3, TB: 4, TIB: 4 }[unit];
  if (pow === undefined) return null;
  return Math.round(Number(m[1]) * (unit.includes("I") ? 1024 : 1000) ** pow);
}

export class Sessions {
  private map = new Map<string, Session>();
  private timer: ReturnType<typeof setInterval>;
  private imageCache: { image: string; at: number; ok: boolean; features: string[]; id: string } | null = null;
  readonly root: string;
  // The warm pool.
  private warm: Warm[] = [];
  /** The limits new sessions asked for last: warm containers are started with these. */
  private warmLimits: Limits;
  private filling: Promise<void> | null = null;
  /** fillPool was called while a fill ran: look again when it ends. */
  private fillAgain = false;
  private warmFailures = 0;
  private warmRetryAt = 0;
  private warmRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private warmError: string | null = null;
  /** endAll / forget: no more warm containers. */
  private stopped = false;

  constructor(
    private cfg: Config,
    private limit: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn(),
  ) {
    this.root = join(cfg.workdir, `sessions-${cfg.instance}`);
    this.warmLimits = { ...cfg.defaults };
    const every = Math.max(100, Math.min(10_000, cfg.sessions.idleMs / 4, cfg.sessions.maxAgeMs / 4));
    this.timer = setInterval(() => void this.sweep(), every);
    (this.timer as any).unref?.();
  }

  /** Start-up: no session survives a restart. The containers are removed by removeStaleContainers;
   *  this removes this instance's session folders. */
  resetFolder() {
    rmSync(this.root, { recursive: true, force: true });
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  get size() {
    return this.map.size;
  }

  /** POST /sessions/:key/run */
  async run(key: string, req: SessionRunRequest): Promise<SessionRunResult> {
    if (typeof key !== "string" || !SESSION_KEY.test(key)) throw new BadRequest("session key is malformed");
    if (!req || typeof req !== "object") throw new BadRequest("code is required");
    if (typeof req?.code !== "string" || !req.code.trim()) throw new BadRequest("code is required");
    if (req.code.length > 512 * 1024) throw new BadRequest("code is too long");
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length > 100) throw new BadRequest("too many input files");
    const bridge = checkBridge(req.bridge);
    if (typeof bridge === "string") throw new BadRequest(bridge);
    const limits = effectiveLimits(req.limits, this.cfg);
    const taken = new Set<string>();
    let newBytes = 0;
    const decoded: Decoded[] = files.map((f) => {
      const name = safeInputName(f?.name, taken);
      if (typeof f?.b64 === "string") {
        const bytes = Buffer.from(f.b64, "base64");
        newBytes += bytes.length;
        return { name, bytes, sha256: sha256(bytes) };
      }
      if (typeof f?.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256)) return { name, sha256: f.sha256 };
      throw new BadRequest("input file without data");
    });
    if (newBytes > this.cfg.maxInputMb * MB) throw new BadRequest("inputs are too large");
    const runtime = await resolveRuntime(this.cfg);
    const required = gvisorRequiredError(this.cfg, runtime);
    if (required) throw required;
    await this.requireSessionImage();
    return this.dispatch(
      key,
      limits,
      runtime,
      (s) => {
        const missing = decoded.filter((f) => !f.bytes && !(s && this.resolves(s, f))).map((f) => f.name);
        if (missing.length) throw new SessionRefused(409, "missingFiles", "the session doesn't have these files: send them with their data", { missing, session: s ? "continued" : "new" });
        if (!s && newBytes > this.cfg.sessions.diskMb * MB) throw new SessionRefused(413, "sessionDiskFull", "the files are larger than a session may hold");
      },
      (s, isNew) => this.runIn(s, req, decoded, limits, bridge, isNew),
      (s, error) => failed(s, this.cfg.image, limits, { error, sessionEnded: "startFailed" }),
      () => this.run(key, req),
    );
  }

  /** POST /sessions/:key/exec (plans/24 step 1, image 8): a shell command in the session's /workspace.
   *  `files` / `remove` / `complete` first sync /workspace (as PUT /sessions/:key/files). */
  async exec(key: string, req: ExecRequest): Promise<ExecResult> {
    if (typeof key !== "string" || !SESSION_KEY.test(key)) throw new BadRequest("session key is malformed");
    if (!req || typeof req !== "object") throw new BadRequest("command is required");
    if (typeof req.command !== "string" || !req.command.trim()) throw new BadRequest("command is required");
    if (Buffer.byteLength(req.command) > COMMAND_MAX) throw new BadRequest("command is too long");
    const bridge = checkBridge(req.bridge);
    if (typeof bridge === "string") throw new BadRequest(bridge);
    const t = req.timeoutSeconds;
    if (t !== undefined && (typeof t !== "number" || !Number.isFinite(t) || t <= 0)) throw new BadRequest("timeoutSeconds must be a positive number");
    const limits = effectiveLimits({ ...req.limits, timeoutMs: t !== undefined ? t * 1000 : (req.limits?.timeoutMs ?? EXEC_TIMEOUT_MS) }, this.cfg);
    const sync = req.files !== undefined || req.remove !== undefined || req.complete ? this.decodeSync(req) : null;
    const runtime = await resolveRuntime(this.cfg);
    const required = gvisorRequiredError(this.cfg, runtime);
    if (required) throw required;
    await this.requireSessionImage("exec");
    return this.dispatch(
      key,
      limits,
      runtime,
      (s) => {
        if (!s && sync) this.newSessionMissing(sync);
      },
      async (s, isNew) => {
        const synced = sync ? await this.syncIn(s, sync, isNew) : undefined;
        const bridgeHandle = bridge ? await openBridge(s.dir, bridge) : null;
        try {
          s.runs++;
          return await this.command(s, req.command, limits, isNew, synced);
        } finally {
          await bridgeHandle?.close().catch(() => {});
        }
      },
      (s, error) => execFailed(s, this.cfg.image, limits, { error, sessionEnded: "startFailed" }),
      () => this.exec(key, req),
    );
  }

  /** PUT /sessions/:key/files: makes /workspace match by path and sha256 (only what differs is written).
   *  Starts the session when there is none. */
  async sync(key: string, req: SyncRequest): Promise<SyncResult> {
    if (typeof key !== "string" || !SESSION_KEY.test(key)) throw new BadRequest("session key is malformed");
    if (!req || typeof req !== "object") throw new BadRequest("files are required");
    const sync = this.decodeSync(req);
    const limits = effectiveLimits(req.limits, this.cfg);
    const runtime = await resolveRuntime(this.cfg);
    const required = gvisorRequiredError(this.cfg, runtime);
    if (required) throw required;
    await this.requireSessionImage("exec");
    return this.dispatch(
      key,
      limits,
      runtime,
      (s) => {
        if (!s) this.newSessionMissing(sync);
      },
      (s, isNew) => this.syncIn(s, sync, isNew),
      (_s, error) => {
        throw new SessionRefused(503, "startFailed", error);
      },
      () => this.sync(key, req),
    );
  }

  /** A new session has no files: one named only by its sha256 must come with its data (409 before
   *  anything starts), unless another file of this sync carries the same bytes. */
  private newSessionMissing(sync: DecodedSync) {
    const withData = new Set(sync.files.filter((f) => f.bytes).map((f) => f.sha256));
    const missing = sync.files.filter((f) => !f.bytes && !withData.has(f.sha256)).map((f) => f.path);
    if (missing.length) throw new SessionRefused(409, "missingFiles", "the session doesn't have these files: send them with their data", { missing, session: "new" });
  }

  /** Checks a sync's paths and data before anything reaches the session. */
  private decodeSync(req: { files?: unknown; remove?: unknown; complete?: unknown }): DecodedSync {
    if (req.files !== undefined && !Array.isArray(req.files)) throw new BadRequest("files must be a list");
    if (req.remove !== undefined && !Array.isArray(req.remove)) throw new BadRequest("remove must be a list");
    const raw = (req.files ?? []) as any[];
    const remove = (req.remove ?? []) as unknown[];
    if (raw.length > SYNC_FILES_MAX || remove.length > SYNC_FILES_MAX) throw new BadRequest(`at most ${SYNC_FILES_MAX} files in one sync`);
    const bad: Record<string, string> = {};
    const seen = new Set<string>();
    let bytes = 0;
    const files: DecodedSync["files"] = [];
    for (const f of raw) {
      const path = f?.path;
      const why = workspacePathError(path);
      if (why) {
        bad[String(path)] = why;
        continue;
      }
      if (seen.has(path)) throw new BadRequest(`${path} is listed twice`);
      seen.add(path);
      let data: Buffer | undefined;
      if (typeof f.b64 === "string") {
        data = Buffer.from(f.b64, "base64");
        bytes += data.length;
        const sha = sha256(data);
        if (f.sha256 !== undefined && f.sha256 !== sha) throw new BadRequest(`${path}: the data does not match its sha256`);
        files.push({ path, sha256: sha, bytes: data });
      } else if (typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256)) files.push({ path, sha256: f.sha256 });
      else throw new BadRequest(`${path}: a file needs b64 or sha256`);
    }
    for (const p of remove) {
      const why = workspacePathError(p);
      if (why) bad[String(p)] = why;
    }
    if (Object.keys(bad).length) throw new SessionRefused(400, "badPath", `these paths are not allowed: ${Object.entries(bad).map(([p, w]) => `${p} (${w})`).join(", ")}`, { paths: bad });
    const limit = this.cfg.sessions.workspaceMb * MB;
    if (bytes > limit) throw new SessionRefused(413, "workspaceFull", workspaceFullMessage(bytes, limit), { bytes, limitBytes: limit });
    return { files, remove: remove as string[], complete: req.complete === true, bytes };
  }

  /** Runs one sync in the session: the plan, the bytes it asks for, the result. */
  private async syncIn(s: Session, sync: DecodedSync, isNew: boolean): Promise<SyncResult> {
    const lines = s.lines!;
    const limitBytes = this.cfg.sessions.workspaceMb * MB;
    lines.send({
      op: "sync",
      files: sync.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.bytes?.length ?? 0, data: !!f.bytes })),
      remove: sync.remove,
      complete: sync.complete,
      limitBytes,
    });
    const broke = async (why: string): Promise<never> => {
      await this.end(s, "syncFailed");
      throw new SessionRefused(500, "syncFailed", `the files could not be synced (${why}); the session ended`, { sessionEnded: "syncFailed" });
    };
    const waitMs = SYNC_MS + Math.ceil(sync.bytes / (10 * MB)) * 1000;
    const plan = await lines.next(waitMs);
    if (plan.kind !== "line") return broke(plan.kind);
    let p: any;
    try {
      p = JSON.parse(plan.line);
    } catch {
      return broke("unreadable reply");
    }
    if (p?.phase !== "plan") return broke("unexpected reply");
    const session = isNew ? "new" : "continued";
    if (!p.ok) {
      if (p.reason === "missingFiles") throw new SessionRefused(409, "missingFiles", "the session doesn't have these files: send them with their data", { missing: p.missing ?? [], session });
      if (p.reason === "workspaceFull") throw new SessionRefused(413, "workspaceFull", workspaceFullMessage(p.bytes, p.limitBytes), { bytes: p.bytes, limitBytes: p.limitBytes, session });
      if (p.reason === "badPath") {
        const paths = (p.paths ?? {}) as Record<string, string>;
        throw new SessionRefused(400, "badPath", `these paths are not allowed: ${Object.entries(paths).map(([k, w]) => `${k} (${w})`).join(", ")}`, { paths, session });
      }
      return broke(String(p.reason));
    }
    const byPath = new Map(sync.files.map((f) => [f.path, f]));
    for (const path of Array.isArray(p.need) ? p.need : []) {
      const f = byPath.get(path);
      if (!f?.bytes) return broke("asked for a file without data");
      lines.sock.write(JSON.stringify({ path, size: f.bytes.length }) + "\n");
      lines.sock.write(f.bytes);
    }
    const done = await lines.next(waitMs);
    if (done.kind !== "line") return broke(done.kind);
    let d: any;
    try {
      d = JSON.parse(done.line);
    } catch {
      return broke("unreadable reply");
    }
    if (d?.phase !== "done") return broke("unexpected reply");
    const strings = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
    return {
      session,
      added: strings(d.added),
      replaced: strings(d.replaced),
      removed: strings(d.removed),
      unchanged: typeof d.unchanged === "number" ? d.unchanged : 0,
      errors: d.errors && typeof d.errors === "object" ? d.errors : {},
      workspaceBytes: Number(d.workspaceBytes) || 0,
      workspaceFiles: Number(d.workspaceFiles) || 0,
      limitBytes,
    };
  }

  /** Runs one shell command and turns its reply into a result. A command over its time ends the session. */
  private async command(s: Session, command: string, limits: Limits, isNew: boolean, synced: SyncResult | undefined): Promise<ExecResult> {
    const lines = s.lines!;
    const dataMax = s.limits.outputMb * MB;
    lines.max = Math.ceil(dataMax * 1.4) + 2 * MB;
    const started = Date.now();
    lines.send({ op: "exec", command, timeoutMs: limits.timeoutMs, keepBytes: EXEC_KEEP_BYTES, dataMax });
    // The container ends a command at its limit itself (and says so, with the output so far); this is
    // the backstop, with time to list the changes.
    const ev = await lines.next(limits.timeoutMs + EXEC_GRACE_MS);
    const base = { session: (isNew ? "new" : "continued") as ExecResult["session"], ...(synced ? { synced } : {}) };
    const fail = async (reason: EndReason, extra: Partial<ExecResult>) => {
      const already = s.ended;
      await this.end(s, reason);
      return execFailed(s, this.cfg.image, limits, { ...base, durationMs: Date.now() - started, sessionEnded: already ?? reason, ...extra });
    };
    if (ev.kind === "timeout") return fail("timeout", { timedOut: true, error: "killed: wall-clock limit (the session ended)" });
    if (ev.kind === "overflow") return fail("output", { error: "output exceeded the limit (the session ended)" });
    if (ev.kind === "closed") {
      if (s.ended) return fail(s.ended, { error: `the session ended (${s.ended})` });
      await proc(s.proc, 3_000);
      const state = await docker(["inspect", "--format", "{{.State.OOMKilled}} {{.State.ExitCode}}", s.name]);
      const [oom, exit] = state.stdout.trim().split(" ");
      if (oom === "true") return fail("oom", { oomKilled: true, error: "killed: out of memory (the session ended)" });
      return fail("exited", { error: `the session's process ended (exit ${exit ?? "?"})` });
    }
    let r: any;
    try {
      r = JSON.parse(ev.line);
    } catch {
      return fail("exited", { error: "the session sent an unreadable result" });
    }
    if (r?.checks !== "passed") return fail("exited", { error: "the session sent an unreadable result" });
    const exitCode = typeof r.exitCode === "number" ? r.exitCode : null;
    const changes: ExecChange[] = (Array.isArray(r.changes) ? r.changes : []).map((c: any) => ({
      path: String(c.path),
      kind: c.kind === "removed" ? "removed" : c.kind === "changed" ? "changed" : "added",
      size: typeof c.size === "number" ? c.size : null,
      sha256: typeof c.sha256 === "string" ? c.sha256 : null,
      ...(typeof c.b64 === "string" ? { b64: c.b64 } : {}),
      ...(c.dataOmitted ? { dataOmitted: true } : {}),
    }));
    const result: ExecResult = {
      ok: exitCode === 0 && !r.timedOut,
      exitCode,
      timedOut: !!r.timedOut,
      oomKilled: !!r.oomKilled,
      durationMs: typeof r.durationMs === "number" ? r.durationMs : Date.now() - started,
      stdout: String(r.stdout ?? ""),
      stderr: String(r.stderr ?? ""),
      stdoutTruncated: !!r.stdoutTruncated,
      stderrTruncated: !!r.stderrTruncated,
      stdoutBytes: Number(r.stdoutBytes) || 0,
      stderrBytes: Number(r.stderrBytes) || 0,
      stdoutCutBytes: Number(r.stdoutCutBytes) || 0,
      stderrCutBytes: Number(r.stderrCutBytes) || 0,
      changes,
      changesTotal: typeof r.changesTotal === "number" ? r.changesTotal : changes.length,
      changesTruncated: !!r.changesTruncated,
      workspaceBytes: Number(r.workspaceBytes) || 0,
      limits: { ...s.limits, timeoutMs: limits.timeoutMs },
      runtime: s.runtime,
      image: this.cfg.image,
      ...base,
    };
    // A command over its time ends the session, as a run does (plans/23): what it left half-done
    // can't be trusted. Its output so far and its changes are still reported.
    if (result.timedOut) {
      await this.end(s, "timeout");
      return { ...result, error: "killed: wall-clock limit (the session ended)", sessionEnded: "timeout" };
    }
    return result;
  }

  /** Synchronous from the lookup to the queueing: two requests with one key never start two sessions.
   *  `check` runs before a session is made (it may refuse); `work` runs in the session, in its turn. */
  private dispatch<T>(
    key: string,
    limits: Limits,
    runtime: string,
    check: (s: Session | undefined) => void,
    work: (s: Session, isNew: boolean) => Promise<T>,
    startFailed: (s: Session, error: string) => T,
    again: () => Promise<T>,
  ): Promise<T> {
    let s = this.map.get(key);
    if (s && s.pending === 0 && Date.now() - s.created > this.cfg.sessions.maxAgeMs) {
      void this.end(s, "age");
      s = undefined;
    }
    check(s);
    if (!s) {
      const warm = this.takeWarm(limits, runtime);
      if (!warm) this.makeRoom();
      s = this.create(key, limits, runtime, warm);
      // A replacement (or, with new limits, warm containers of the new size) starts in the background.
      this.fillPool();
    }
    const session = s;
    session.pending++;
    const mine = session.queue.then(() => this.inSession(session, work, startFailed, again));
    session.queue = mine.catch(() => {});
    return mine.finally(() => {
      session.pending--;
      session.lastUsed = Date.now();
      if (!session.ended && session.pending === 0 && Date.now() - session.created > this.cfg.sessions.maxAgeMs) void this.end(session, "age");
    });
  }

  private resolves(s: Session, f: Decoded): boolean {
    if (s.inputs.get(f.name)?.sha256 === f.sha256) return true;
    for (const v of s.inputs.values()) if (v.sha256 === f.sha256) return true;
    return false;
  }

  /** Room for one more session: drops warm containers first, then ends the longest-idle session when
   *  full; refuses when every session is busy. */
  private makeRoom() {
    // Starting ones first (they aren't ready yet), then the oldest.
    while (this.map.size + this.warm.length >= this.cfg.sessions.max && this.warm.length) {
      const w = this.warm.find((x) => !x.ready) ?? this.warm[0]!;
      void this.discard(w, "evicted");
    }
    if (this.map.size < this.cfg.sessions.max) return;
    let oldest: Session | null = null;
    for (const s of this.map.values()) if (s.pending === 0 && (!oldest || s.lastUsed < oldest.lastUsed)) oldest = s;
    if (!oldest) throw new SessionRefused(503, "sessionsFull", `every session is busy (at most ${this.cfg.sessions.max}); try again shortly`);
    void this.end(oldest, "evicted");
  }

  private create(key: string, limits: Limits, runtime: string, warm: Warm | null): Session {
    const now = Date.now();
    const s: Session = {
      key,
      name: warm?.name ?? `onespace-sbx-s-${crypto.randomUUID()}`,
      dir: warm?.dir ?? "",
      limits,
      runtime,
      created: now,
      lastUsed: now,
      pending: 0,
      runs: 0,
      started: false,
      warm: !!warm,
      ended: null,
      inputs: new Map(),
      outputUsed: 0,
      server: warm?.server ?? null,
      lines: warm?.lines ?? null,
      proc: warm?.proc ?? null,
      queue: Promise.resolve(),
    };
    this.map.set(key, s);
    return s;
  }

  /** The run image must have sessions (image 7), or for the shell `exec` (image 8). */
  private async requireSessionImage(feature: "sessions" | "exec" = "sessions") {
    const now = Date.now();
    if (!(this.imageCache?.image === this.cfg.image && now - this.imageCache.at < 30_000)) {
      const info = await imageInfo(this.cfg.image);
      this.imageCache = { image: this.cfg.image, at: now, ok: !!info?.features.includes("sessions"), features: info?.features ?? [], id: info?.id ?? "" };
    }
    if (!this.imageCache!.ok) throw new SessionRefused(503, "sessionsUnsupported", `the run image ${this.cfg.image} has no sessions (image 7 or later); rebuild it`);
    if (feature === "exec" && !this.imageCache!.features.includes("exec"))
      throw new SessionRefused(503, "execUnsupported", `the run image ${this.cfg.image} has no shell (image 8 or later); rebuild it`);
  }

  /** Runs `work` in the session, in its turn and within the runner's limit on code running at once;
   *  starts the session's container first when it has none. A session that ended while this waited
   *  (the one before timed out, an eviction, DELETE): starts over in a new one (`again`). */
  private async inSession<T>(s: Session, work: (s: Session, isNew: boolean) => Promise<T>, startFailed: (s: Session, error: string) => T, again: () => Promise<T>): Promise<T> {
    if (s.ended) return again();
    const ENDED = Symbol("ended");
    const r = await this.limit(async (): Promise<T | typeof ENDED> => {
      if (s.ended) return ENDED;
      const isNew = !s.started;
      if (!s.started) {
        s.started = true;
        // A warm container that died after it was taken: gone, and this session starts cold.
        if (s.warm && (!s.lines || s.lines.closed)) await this.dropContainer(s);
        const error = s.lines ? null : await this.start(s);
        if (error) {
          await this.end(s, "startFailed");
          return startFailed(s, error);
        }
      }
      return work(s, isNew);
    });
    // Outside the limit: starting over takes its own turn (no waiting on a slot this one holds).
    return r === ENDED ? again() : r;
  }

  private async runIn(s: Session, req: SessionRunRequest, decoded: Decoded[], limits: Limits, bridgeSpec: BridgeSpec | null, isNew: boolean): Promise<SessionRunResult> {
    const received = this.writeInputs(s, decoded);
    const bridge = bridgeSpec ? await openBridge(s.dir, bridgeSpec) : null;
    const started = Date.now();
    try {
      s.runs++;
      return await this.cell(s, req.code, limits, isNew, received, started);
    } finally {
      await bridge?.close().catch(() => {});
    }
  }

  /** Writes the run's files into the session's /input, within the session's disk limit. */
  private writeInputs(s: Session, decoded: Decoded[]): string[] {
    const inputDir = join(s.dir, "input");
    let after = 0;
    const next = new Map(s.inputs);
    for (const f of decoded) {
      if (!f.bytes && !this.resolves(s, f)) throw new SessionRefused(409, "missingFiles", "the session doesn't have these files: send them with their data", { missing: [f.name], session: "continued" });
      next.set(f.name, { size: f.bytes?.length ?? [...s.inputs.values()].find((v) => v.sha256 === f.sha256)!.size, sha256: f.sha256 });
    }
    for (const v of next.values()) after += v.size;
    if (after + s.outputUsed > this.cfg.sessions.diskMb * MB) throw new SessionRefused(413, "sessionDiskFull", "the session's files are over its disk limit; start a new session");
    const received: string[] = [];
    for (const f of decoded) {
      if (s.inputs.get(f.name)?.sha256 === f.sha256) continue;
      const path = join(inputDir, f.name);
      rmSync(path, { force: true });
      if (f.bytes) writeFileSync(path, f.bytes, { mode: 0o444 });
      else {
        const [from] = [...s.inputs].find(([, v]) => v.sha256 === f.sha256)!;
        copyFileSync(join(inputDir, from), path);
        chmodSync(path, 0o444);
      }
      s.inputs.set(f.name, next.get(f.name)!);
      received.push(f.name);
    }
    return received;
  }

  /** Starts a session container (a session's or a warm one) and waits for its hello. Returns an error,
   *  or null when it runs. */
  private async start(s: Box): Promise<string | null> {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    s.dir = mkdtempSync(join(this.root, "s-"));
    chmodSync(s.dir, 0o755);
    for (const sub of ["input", "bridge", "session"]) mkdirSync(join(s.dir, sub), { mode: 0o755 });
    const sockPath = join(s.dir, "session", "session.sock");
    let connected: (sock: Socket) => void = () => {};
    const connection = new Promise<Socket>((r) => (connected = r));
    const server = createServer((sock) => {
      // One connection per session: the kernel's. Any other is refused.
      if (s.lines || s.ended) return void sock.destroy();
      s.lines = new Lines(sock);
      connected(sock);
    });
    s.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(sockPath, () => resolve());
    });
    // The container user (10001) connects: a socket needs write permission to connect to it.
    chmodSync(sockPath, 0o666);
    const args = containerArgs(this.cfg, {
      name: s.name,
      limits: s.limits,
      runtime: s.runtime,
      mounts: { "/input": join(s.dir, "input"), "/bridge": join(s.dir, "bridge"), "/session": join(s.dir, "session") },
      labels: [SESSION_LABEL],
      command: ["--session"],
      // plans/24: the shell's /workspace (what the app syncs, plus room for a command's output).
      workspaceMb: this.cfg.sessions.workspaceMb + s.limits.outputMb,
    });
    const proc = Bun.spawn(["docker", ...args], { stdout: "ignore", stderr: "pipe", stdin: "ignore", env: dockerEnv() });
    s.proc = proc;
    const stderr = readCapped(proc.stderr, 64 * 1024, () => {});
    const hello = await Promise.race([
      connection.then(() => s.lines!.next(START_MS)),
      proc.exited.then((code) => ({ kind: "exited" as const, code })),
      Bun.sleep(START_MS).then(() => ({ kind: "timeout" as const })),
    ]);
    if (hello.kind === "line") {
      let h: any = null;
      try {
        h = JSON.parse(hello.line);
      } catch {}
      if (h?.checks === "passed") return null;
      const failures = Array.isArray(h?.checkFailures) ? h.checkFailures.map(String).join("; ") : "the image did not run the isolation check (rebuild it)";
      console.error("sandbox isolation check failed (session):", failures);
      return `sandbox isolation check failed: ${failures}`;
    }
    if (hello.kind === "exited") return `the session's container exited (${hello.code}) before it started: ${(await stderr).text.slice(0, 500)}`;
    if (hello.kind === "timeout" && !s.lines) return s.runtime === "runsc" ? "the session did not start in time (under gVisor, runsc needs --host-uds=open)" : "the session did not start in time";
    return "the session did not start";
  }

  /** Runs one cell and turns its reply into a result. */
  private async cell(s: Session, code: string, limits: Limits, isNew: boolean, received: string[], started: number): Promise<SessionRunResult> {
    const lines = s.lines!;
    const outputBytes = s.limits.outputMb * MB;
    lines.max = Math.ceil(outputBytes * 1.4) + 2 * MB;
    lines.send({ op: "run", code });
    const ev = await lines.next(limits.timeoutMs + CELL_GRACE_MS);
    const base = { session: (isNew ? "new" : "continued") as SessionRunResult["session"], received };
    const fail = async (reason: EndReason, extra: Partial<SessionRunResult>) => {
      const already = s.ended;
      await this.end(s, reason);
      return failed(s, this.cfg.image, limits, { ...base, durationMs: Date.now() - started, sessionEnded: already ?? reason, ...extra });
    };
    if (ev.kind === "timeout") return fail("timeout", { timedOut: true, error: "killed: wall-clock limit (the session ended)" });
    if (ev.kind === "overflow") return fail("output", { outputTruncated: true, error: "output exceeded the limit (the session ended)" });
    if (ev.kind === "closed") {
      if (s.ended) return fail(s.ended, { error: `the session ended (${s.ended})` });
      // The kernel died mid-cell: out of memory, or the code ended its own process.
      await proc(s.proc, 3_000);
      const state = await docker(["inspect", "--format", "{{.State.OOMKilled}} {{.State.ExitCode}}", s.name]);
      const [oom, exit] = state.stdout.trim().split(" ");
      if (oom === "true") return fail("oom", { oomKilled: true, error: "killed: out of memory (the session ended)" });
      return fail("exited", { error: `the session's Python process ended (exit ${exit ?? "?"})` });
    }
    let r: any;
    try {
      r = JSON.parse(ev.line);
    } catch {
      return fail("exited", { error: "the session sent an unreadable result" });
    }
    if (r?.checks !== "passed") return fail("exited", { error: "the session sent an unreadable result" });
    s.outputUsed = typeof r.outputUsed === "number" ? r.outputUsed : s.outputUsed;
    const outFiles: OutputFile[] = (Array.isArray(r.files) ? r.files : []).map((f: any) => {
      const bytes = Buffer.from(String(f.b64), "base64");
      return { name: String(f.name), size: bytes.length, sha256: sha256(bytes), b64: String(f.b64) };
    });
    const exitCode = typeof r.exitCode === "number" ? r.exitCode : null;
    return {
      ok: exitCode === 0,
      exitCode,
      timedOut: false,
      oomKilled: !!r.oomKilled,
      durationMs: typeof r.durationMs === "number" ? r.durationMs : Date.now() - started,
      stdout: String(r.stdout ?? ""),
      stderr: String(r.stderr ?? ""),
      stdoutTruncated: !!r.stdoutTruncated,
      stderrTruncated: !!r.stderrTruncated,
      files: outFiles,
      outputBytes: outFiles.reduce((a, f) => a + f.size, 0),
      outputTruncated: !!r.outputTruncated,
      limits: { ...s.limits, timeoutMs: limits.timeoutMs },
      runtime: s.runtime,
      image: this.cfg.image,
      inputs: [...s.inputs].map(([name, f]) => ({ name, ...f })),
      ...base,
      removed: Array.isArray(r.removed) ? r.removed.map(String) : [],
      ...(typeof r.exception === "string" && r.exception ? { exception: r.exception } : {}),
    };
  }

  /** Ends a session: removes its container (SIGKILL) and its folder. Runs waiting on it start a new one. */
  async end(s: Session, reason: EndReason) {
    if (s.ended) return;
    s.ended = reason;
    if (this.map.get(s.key) === s) this.map.delete(s.key);
    // Room freed: the pool may refill (never with this container).
    this.fillPool();
    s.lines?.sock.destroy();
    s.server?.close();
    if (s.proc || s.started) await docker(["rm", "-f", s.name]).catch(() => {});
    await proc(s.proc, 5_000);
    if (s.dir) rmSync(s.dir, { recursive: true, force: true });
  }

  /** A taken warm container that died before the first run: removed, so the session can start cold in
   *  a new container and folder of its own. */
  private async dropContainer(s: Session) {
    await this.removeBox(s);
    Object.assign(s, { name: `onespace-sbx-s-${crypto.randomUUID()}`, dir: "", server: null, lines: null, proc: null, warm: false });
  }

  // ---------------------------------------------------------------- the warm pool (plans/23 step 6)

  /** How many warm containers to keep now: SANDBOX_WARM, within the room sessions leave. */
  private warmTarget(): number {
    if (this.stopped) return 0;
    return Math.max(0, Math.min(this.cfg.sessions.warm, this.cfg.sessions.max - this.map.size));
  }

  /** A ready warm container that fits this session (limits, runtime, current image), taken out of the
   *  pool for good; null: start cold. Ones that can no longer fit any new session are dropped. */
  private takeWarm(limits: Limits, runtime: string): Warm | null {
    if (!this.cfg.sessions.warm) return null;
    const shape = shapeOf(limits, runtime);
    // New sessions ask for these limits now: the pool follows them.
    this.warmLimits = { ...limits };
    const imageId = this.imageCache?.id;
    let taken: Warm | null = null;
    for (const w of [...this.warm]) {
      const current = w.shape === shape && (!imageId || w.imageId === imageId);
      if (!current) void this.discard(w, "stale");
      else if (!taken && w.ready && !w.ended && w.lines && !w.lines.closed) taken = w;
    }
    if (!taken) return null;
    this.warm.splice(this.warm.indexOf(taken), 1);
    taken.lines!.onClose = null;
    this.warmFailures = 0;
    return taken;
  }

  /** Starts warm containers up to the target, one at a time, in the background. */
  fillPool() {
    if (this.stopped || !this.cfg.sessions.warm) return;
    if (this.filling) {
      this.fillAgain = true;
      return;
    }
    this.fillAgain = false;
    const fill = async () => {
      while (!this.stopped && this.warm.length < this.warmTarget()) {
        const wait = this.warmRetryAt - Date.now();
        if (wait > 0) {
          if (!this.warmRetryTimer) {
            this.warmRetryTimer = setTimeout(() => {
              this.warmRetryTimer = null;
              this.fillPool();
            }, wait);
            (this.warmRetryTimer as any).unref?.();
          }
          return;
        }
        const error = await this.startWarm().catch((e) => `the warm container did not start: ${e instanceof Error ? e.message : e}`);
        if (error) this.warmFailed(error);
      }
    };
    // Cleared after the assignment (a fill that returns at once must not leave `filling` set).
    this.filling = fill().finally(() => {
      this.filling = null;
      if (this.fillAgain) this.fillPool();
    });
  }

  /** A warm container failed to start or died: wait longer before the next (no restart loop). */
  private warmFailed(error: string) {
    this.warmFailures++;
    this.warmError = error;
    const wait = Math.min(WARM_BACKOFF_MAX_MS, WARM_BACKOFF_MS * 2 ** (this.warmFailures - 1));
    this.warmRetryAt = Date.now() + wait;
    console.error(`sandbox warm pool: ${error} (failure ${this.warmFailures}; next try in ${Math.round(wait / 1000)} s)`);
  }

  /** Starts one warm container and waits for its hello. Returns an error, or null (ready, or dropped
   *  while it started). */
  private async startWarm(): Promise<string | null> {
    const runtime = await resolveRuntime(this.cfg);
    const required = gvisorRequiredError(this.cfg, runtime);
    if (required) return required.message;
    this.imageCache = null; // a fresh look: a warm container must be of the image there now
    await this.requireSessionImage();
    if (this.stopped || this.warm.length >= this.warmTarget()) return null;
    const limits = { ...this.warmLimits };
    const w: Warm = {
      name: `onespace-sbx-w-${crypto.randomUUID()}`,
      dir: "",
      limits,
      runtime,
      ended: null,
      server: null,
      lines: null,
      proc: null,
      shape: shapeOf(limits, runtime),
      imageId: this.imageCache!.id,
      created: Date.now(),
      ready: false,
    };
    this.warm.push(w);
    const error = await this.start(w);
    if (w.ended) {
      // Dropped while it started (room for a session, new limits, shutdown): make sure it's gone.
      await this.removeBox(w);
      return null;
    }
    if (error) {
      await this.discard(w, "startFailed");
      return error;
    }
    w.ready = true;
    const readyAt = Date.now();
    // The error clears, but the count of failures doesn't yet: a container that starts and then dies
    // at once must still back off further each time. It resets when one is taken or lives a minute.
    this.warmError = null;
    w.lines!.onClose = () => {
      if (w.ended || !this.warm.includes(w)) return;
      if (Date.now() - readyAt > WARM_HEALTHY_MS) this.warmFailures = 0;
      void this.discard(w, "exited");
      this.warmFailed("a warm container ended by itself");
      this.fillPool();
    };
    return null;
  }

  /** Removes a warm container from the pool, then the container and its folder. */
  private async discard(w: Warm, reason: EndReason) {
    if (w.ended) return;
    w.ended = reason;
    const i = this.warm.indexOf(w);
    if (i >= 0) this.warm.splice(i, 1);
    if (w.lines) w.lines.onClose = null;
    await this.removeBox(w);
    if (reason !== "shutdown") this.fillPool();
  }

  /** Removes a container (SIGKILL) and its folder, and closes its socket. */
  private async removeBox(b: Box) {
    b.lines?.sock.destroy();
    b.server?.close();
    if (b.proc) await docker(["rm", "-f", b.name]).catch(() => {});
    await proc(b.proc, 5_000);
    if (b.dir) rmSync(b.dir, { recursive: true, force: true });
  }

  /** Warm containers past the age limit, or of an image no longer there, are replaced. */
  private async sweepWarm(now: number) {
    if (this.warm.length) {
      // A fresh look at the image at every sweep (at most every 10 s): a rebuild replaces the pool soon.
      this.imageCache = null;
      await this.requireSessionImage().catch(() => {});
      const cache = this.imageCache as Sessions["imageCache"];
      const imageId = cache?.ok ? cache.id : null;
      for (const w of [...this.warm]) {
        if (!w.ready) continue;
        if (now - w.created > this.cfg.sessions.maxAgeMs) await this.discard(w, "age");
        else if (imageId === null || w.imageId !== imageId) await this.discard(w, "stale");
      }
    }
    this.fillPool();
  }

  /** /health and GET /sessions: the pool, without names. */
  poolStatus() {
    return {
      wanted: this.cfg.sessions.warm,
      ready: this.warm.filter((w) => w.ready && !w.ended).length,
      starting: this.warm.filter((w) => !w.ready && !w.ended).length,
      ...(this.warmError ? { error: this.warmError, failures: this.warmFailures } : {}),
    };
  }

  /** DELETE /sessions/:key: ends it even if a run is going (that run reports the session ended). */
  async delete(key: string): Promise<boolean> {
    const s = this.map.get(key);
    if (!s) return false;
    await this.end(s, "deleted");
    return true;
  }

  /** Idle and age limits, between runs only. */
  async sweep() {
    const now = Date.now();
    for (const s of [...this.map.values()]) {
      if (s.pending > 0) continue;
      if (now - s.lastUsed > this.cfg.sessions.idleMs) await this.end(s, "idle");
      else if (now - s.created > this.cfg.sessions.maxAgeMs) await this.end(s, "age");
    }
    if (this.cfg.sessions.warm && !this.stopped) await this.sweepWarm(now);
  }

  /** GET /sessions: no content, only what an admin needs to see the load. */
  async list() {
    const now = Date.now();
    const live = [...this.map.values()];
    const memory = new Map<string, number | null>();
    const running = live.filter((s) => s.lines).map((s) => s.name);
    if (running.length) {
      const r = await docker(["stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}", ...running], 15_000).catch(() => null);
      for (const line of r?.stdout.split("\n") ?? []) {
        const [name, usage] = line.split("\t");
        if (name && usage) memory.set(name.trim(), parseMemUsage(usage));
      }
    }
    return live.map((s) => ({
      key: s.key,
      ageMs: now - s.created,
      idleMs: s.pending > 0 ? 0 : now - s.lastUsed,
      busy: s.pending > 0,
      runs: s.runs,
      memoryBytes: memory.get(s.name) ?? null,
      memoryLimitBytes: s.limits.memoryMb * MB,
    }));
  }

  /** Ends every session (shutdown, tests). */
  async endAll(reason: EndReason = "shutdown") {
    this.stopped = true;
    clearInterval(this.timer);
    if (this.warmRetryTimer) clearTimeout(this.warmRetryTimer);
    await Promise.all([...this.map.values()].map((s) => this.end(s, reason)));
    await Promise.all([...this.warm].map((w) => this.discard(w, "shutdown")));
    // A warm container still starting is removed by its own start (it sees it was dropped).
    await this.filling;
  }

  /** Stops the timers without touching the containers (as if the process died; tests of restart cleanup). */
  forget() {
    this.stopped = true;
    clearInterval(this.timer);
    if (this.warmRetryTimer) clearTimeout(this.warmRetryTimer);
    for (const s of [...this.map.values(), ...this.warm]) {
      if (s.lines) s.lines.onClose = null;
      s.lines?.sock.destroy();
      s.server?.close();
    }
    this.map.clear();
    this.warm = [];
  }
}

/** Waits for a docker CLI process to exit, at most `ms`. */
async function proc(p: Subprocess | null, ms: number) {
  if (!p) return;
  await Promise.race([p.exited, Bun.sleep(ms)]);
}
