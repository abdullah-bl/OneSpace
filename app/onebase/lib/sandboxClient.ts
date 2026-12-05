// HTTP client for sandbox-runner (the only process with Docker access). OneBase never touches
// Docker: it sends the code and the exported input bytes, and gets stdout + /output back.

import { keyed, msg } from "./say";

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

export async function callSandbox(req: { code: string; files: { name: string; b64: string }[]; limits: Partial<SandboxLimits>; bridge?: { url: string; token: string } }): Promise<SandboxResult> {
  const cfg = sandboxConfig();
  if (!cfg) throw new SandboxUnavailable("بيئة التحليل غير مفعّلة على الخادم بعد؛ أبلغ مدير المنصة.");
  const timeout = (req.limits.timeoutMs ?? 60_000) + 90_000;
  let res: Response;
  try {
    res = await fetch(`${cfg.url}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.secret}` },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw new SandboxUnavailable("تعذّر الوصول إلى بيئة التحليل الآن؛ أعد المحاولة بعد قليل، وإن تكرر فأبلغ مدير المنصة.");
  }
  const body: any = await res.json().catch(() => null);
  // plans/23 step 2: the runner requires gVisor (SANDBOX_REQUIRE_GVISOR=on) and doesn't have it.
  if (res.status === 503 && body?.reason === "gvisorRequired") throw new SandboxUnavailable(keyed(msg("sandbox.gvisorRequiredRun")));
  if (!res.ok || !body) throw new SandboxUnavailable(`رفضت بيئة التحليل الطلب (${res.status}${body?.error ? `: ${body.error}` : ""})`);
  return body as SandboxResult;
}
