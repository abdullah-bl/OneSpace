// HTTP client for sandbox-runner (the only process with Docker access). OneBase never touches
// Docker: it sends the code and the exported input bytes, and gets stdout + /output back.

import { keyed, msg } from "./say";
// (A cycle with sandboxHealth.ts, which reads sandboxConfig; UPDATE_COMMAND is only read at call time.)
import { UPDATE_COMMAND } from "./sandboxHealth";

export type SandboxLimits = { timeoutMs: number; memoryMb: number; cpus: number; pids: number; outputMb: number };

export type SandboxResult = {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  oomKilled: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  files: { name: string; size: number; sha256: string; b64: string }[];
  outputBytes: number;
  outputTruncated: boolean;
  error?: string;
  limits: SandboxLimits;
  runtime: string;
  image: string;
  inputs: { name: string; size: number; sha256: string }[];
};

export class SandboxUnavailable extends Error {}

export function sandboxConfig() {
  const url = process.env.SANDBOX_URL?.replace(/\/+$/, "");
  const secret = process.env.SANDBOX_SECRET;
  return url && secret ? { url, secret } : null;
}

/**
 * plans/21 §6: where sandbox-runner sends a made tool's calls (the app's own bridge route). The runner
 * must reach it; the sandbox itself never does. SANDBOX_BRIDGE_URL when the runner sees the app under
 * another address, else the app's public URL (ONEBASE_URL / APP_ORIGIN). Null: scripts get no bridge.
 */
export function bridgeUrl(): string | null {
  const explicit = process.env.SANDBOX_BRIDGE_URL?.trim();
  if (explicit) return explicit;
  const base = (process.env.ONEBASE_URL ?? process.env.APP_ORIGIN)?.trim().replace(/\/+$/, "");
  return base ? `${base}/sandbox/bridge` : null;
}

type RunBody = { code: string; limits: Partial<SandboxLimits>; bridge?: { url: string; token: string } };

/** POSTs a run to the runner; the runner's refusals become SandboxUnavailable in the reader's language
 *  where they have a key. `onRefused` sees a refusal first (sessions: missing files). */
async function post(path: string, req: { limits: Partial<SandboxLimits>; files: unknown[] } & Record<string, unknown>, onRefused?: (status: number, body: any) => void, method = "POST"): Promise<any> {
  const cfg = sandboxConfig();
  if (!cfg) throw new SandboxUnavailable("بيئة التحليل غير مفعّلة على الخادم بعد؛ أبلغ مدير المنصة.");
  const timeout = (req.limits.timeoutMs ?? 60_000) + 90_000;
  let res: Response;
  try {
    res = await fetch(`${cfg.url}${path}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.secret}` },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw new SandboxUnavailable("تعذّر الوصول إلى بيئة التحليل الآن؛ أعد المحاولة بعد قليل، وإن تكرر فأبلغ مدير المنصة.");
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) onRefused?.(res.status, body);
  // plans/23 step 2: the runner requires gVisor (SANDBOX_REQUIRE_GVISOR=on) and doesn't have it.
  if (res.status === 503 && body?.reason === "gvisorRequired") throw new SandboxUnavailable(keyed(msg("sandbox.gvisorRequiredRun")));
  if (!res.ok || !body) throw new SandboxUnavailable(`رفضت بيئة التحليل الطلب (${res.status}${body?.error ? `: ${body.error}` : ""})`);
  return body;
}

export async function callSandbox(req: RunBody & { files: { name: string; b64: string }[] }): Promise<SandboxResult> {
  return (await post("/run", req)) as SandboxResult;
}

// ---------------------------------------------------------------- sessions (plans/23 step 3)

/** A session run's result: a one-shot result, plus whether the session is new (nothing from earlier
 *  runs is there) or continued, the files it wrote into /input, and the /output files gone since. */
export type SandboxSessionResult = SandboxResult & {
  session: "new" | "continued";
  received: string[];
  removed: string[];
  /** The cell's error in one line (the traceback is in stderr). */
  exception?: string;
  /** Set when this run ended the session (timeout, out of memory…): the next run starts a new one. */
  sessionEnded?: string;
};

/** The session doesn't have these files (it is new, or they changed): send them again with their data. */
export class SessionFilesMissing extends Error {
  constructor(
    readonly missing: string[],
    readonly session: "new" | "continued",
  ) {
    super(`the session needs these files: ${missing.join(", ")}`);
  }
}

/**
 * A run in the session `key` (an opaque hash the app makes from workspace + chat + person; the runner
 * never sees names). A file the session already has goes as `{ name, sha256 }` only; when the session
 * lacks one this throws SessionFilesMissing, and the caller sends those with `b64`.
 */
export async function callSession(
  key: string,
  req: RunBody & { files: ({ name: string; b64: string } | { name: string; sha256: string })[] },
): Promise<SandboxSessionResult> {
  return (await post(`/sessions/${encodeURIComponent(key)}/run`, req, (status, body) => {
    if (status === 409 && body?.reason === "missingFiles") throw new SessionFilesMissing(Array.isArray(body.missing) ? body.missing.map(String) : [], body.session === "continued" ? "continued" : "new");
    // plans/23 step 4: the caller falls back to a one-shot run on these (SessionsUnavailable.reason).
    if (status === 503 && body?.reason === "sessionsFull") throw new SessionsUnavailable("sessionsFull", keyed(msg("sandbox.sessionsFull")));
    if (status === 413 && body?.reason === "sessionDiskFull") throw new SessionsUnavailable("sessionDiskFull", keyed(msg("sandbox.sessionsFull")));
    // A runner or image from before sessions: the same sentence the admin console shows.
    if ((status === 503 && body?.reason === "sessionsUnsupported") || status === 404) throw new SessionsUnavailable("sessionsUnsupported", keyed(msg("sandbox.outOfDate", { command: UPDATE_COMMAND })));
  })) as SandboxSessionResult;
}

/** The runner can't run this in a session now (all busy, its disk quota, or no sessions at all): a one-shot run still can. */
export class SessionsUnavailable extends SandboxUnavailable {
  constructor(
    readonly reason: "sessionsFull" | "sessionDiskFull" | "sessionsUnsupported",
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- the workspace (plans/24)

/** A /workspace file to sync: with its bytes, or only its sha256 when the session has those bytes (at any path). */
export type WorkspaceFileReq = { path: string; sha256: string; b64?: string };

/** The runner's answer to a sync (sandbox-runner/src/sessions.ts SyncResult). */
export type WorkspaceSyncResult = {
  session: "new" | "continued";
  added: string[];
  replaced: string[];
  removed: string[];
  unchanged: number;
  errors: Record<string, string>;
  workspaceBytes: number;
  workspaceFiles: number;
  limitBytes: number;
};

/** The session lacks the bytes of these paths: send them again with `b64`. */
export class WorkspaceFilesMissing extends Error {
  constructor(
    readonly missing: string[],
    readonly session: "new" | "continued",
  ) {
    super(`the workspace needs these files: ${missing.join(", ")}`);
  }
}

/** The runner says /workspace would be over its size (SANDBOX_WORKSPACE_MB differs between the app and the runner). */
export class WorkspaceFull extends SandboxUnavailable {
  constructor(
    readonly bytes: number,
    readonly limitBytes: number,
  ) {
    super(keyed(msg("sandbox.workspaceFull", { mb: Math.round(bytes / 1048576), limit: Math.round(limitBytes / 1048576) })));
  }
}

/**
 * PUT /sessions/:key/files: makes the session's /workspace hold exactly `files` (`complete`) by path and
 * sha256; only what differs is written, and bytes the session already has at another path are copied
 * there. Starts the session when there is none (with `limits`).
 */
export async function syncWorkspaceFiles(key: string, req: { files: WorkspaceFileReq[]; complete: boolean; limits: Partial<SandboxLimits> }): Promise<WorkspaceSyncResult> {
  return (await post(
    `/sessions/${encodeURIComponent(key)}/files`,
    req,
    (status, body) => {
      if (status === 409 && body?.reason === "missingFiles") throw new WorkspaceFilesMissing(Array.isArray(body.missing) ? body.missing.map(String) : [], body.session === "continued" ? "continued" : "new");
      if (status === 413 && body?.reason === "workspaceFull") throw new WorkspaceFull(Number(body.bytes) || 0, Number(body.limitBytes) || 0);
      if (status === 503 && body?.reason === "sessionsFull") throw new SessionsUnavailable("sessionsFull", keyed(msg("sandbox.sessionsFull")));
      // A runner or image from before the shell (protocol 3, image 8): the admin console's sentence.
      if ((status === 503 && (body?.reason === "sessionsUnsupported" || body?.reason === "execUnsupported")) || status === 404 || status === 405) throw new SessionsUnavailable("sessionsUnsupported", keyed(msg("sandbox.outOfDate", { command: UPDATE_COMMAND })));
    },
    "PUT",
  )) as WorkspaceSyncResult;
}

/** A file under /workspace a command added, changed or removed (sandbox-runner/src/sessions.ts ExecChange).
 *  `b64` holds its bytes, unless the command's changes went past the output size (`dataOmitted`). */
export type ExecChange = { path: string; kind: "added" | "changed" | "removed"; size: number | null; sha256: string | null; b64?: string; dataOmitted?: boolean };

/** The runner's answer to one shell command (sandbox-runner/src/sessions.ts ExecResult). */
export type ExecResult = {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  oomKilled: boolean;
  durationMs: number;
  /** The first and last ~15 KB, with a line saying how many bytes were cut between them. */
  stdout: string;
  stderr: string;
  stdoutCutBytes: number;
  stderrCutBytes: number;
  /** At most 50, by path; `changesTotal` counts them all. */
  changes: ExecChange[];
  changesTotal: number;
  changesTruncated: boolean;
  workspaceBytes: number;
  error?: string;
  session: "new" | "continued";
  /** This command ended the session (timeout, out of memory…): the next one starts a new one. */
  sessionEnded?: string;
};

/**
 * POST /sessions/:key/exec (plans/24 step 3): one shell command in the session's /workspace, after
 * syncWorkspace put the files there. `bridge`: this command's own token (madeTools.beginCommand).
 */
export async function execInSession(key: string, req: { command: string; timeoutSeconds: number; limits: Partial<SandboxLimits>; bridge?: { url: string; token: string } }): Promise<ExecResult> {
  // No `files`: the sync went first (PUT /files), so the runner syncs nothing here.
  const body = { ...req, limits: { ...req.limits, timeoutMs: req.timeoutSeconds * 1000 } };
  return (await post(`/sessions/${encodeURIComponent(key)}/exec`, body as unknown as Parameters<typeof post>[1], (status, body) => {
    if (status === 503 && body?.reason === "sessionsFull") throw new SessionsUnavailable("sessionsFull", keyed(msg("sandbox.sessionsFull")));
    if ((status === 503 && (body?.reason === "sessionsUnsupported" || body?.reason === "execUnsupported")) || status === 404) throw new SessionsUnavailable("sessionsUnsupported", keyed(msg("sandbox.outOfDate", { command: UPDATE_COMMAND })));
  })) as ExecResult;
}

/** Ends a session on the runner (DELETE /sessions/:key). False when the runner can't be reached or had no such session. */
export async function endSession(key: string): Promise<boolean> {
  const cfg = sandboxConfig();
  if (!cfg) return false;
  try {
    const res = await fetch(`${cfg.url}/sessions/${encodeURIComponent(key)}`, { method: "DELETE", headers: { Authorization: `Bearer ${cfg.secret}` }, signal: AbortSignal.timeout(15_000) });
    const body: any = await res.json().catch(() => null);
    return res.ok && !!body?.ended;
  } catch {
    return false;
  }
}
