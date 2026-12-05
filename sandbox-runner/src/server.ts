// sandbox-runner: a small local HTTP service and the only process with Docker access.
// OneBase calls it with a shared secret; it never sees the database, only the files sent per run.
//
//   GET  /health  → { ok, docker, image, runtime, runtimeError?, requireGvisor, gvisor, runner, imageVersion, features, checks }
//                   (no secret needed, no details leaked)
//   POST /run     → RunResult                                 (Authorization: Bearer $SANDBOX_SECRET)
//        body: { code, files: [{ name, b64 }], limits?: { timeoutMs, memoryMb, cpus, pids, outputMb } }

import { timingSafeEqual } from "node:crypto";
import { loadConfig, type Config } from "./config";
import { BadRequest, RuntimeUnavailable, dockerAvailable, gvisorRequiredError, imageInfo, removeStaleContainers, resolveRuntime, runInContainer, setDockerHost } from "./docker";
import { checkGvisor, type GvisorCheck } from "./gvisor";

/**
 * This runner's API version. Bump it whenever the API changes (a route, or a request or result field
 * the app relies on); the app (app/onebase/lib/sandboxHealth.ts) holds the version it needs and says
 * "out of date" below it. 1: /health reports the versions; /run takes `bridge`.
 */
export const RUNNER_PROTOCOL = 1;

function authorized(req: Request, secret: string): boolean {
  const header = req.headers.get("authorization") ?? "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** A counting semaphore: at most `n` containers at once; the rest wait in order. */
function semaphore(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

/** Re-check an undecided gVisor check (bridge: null, e.g. the image wasn't built yet) at most this often. */
const GVISOR_RECHECK_MS = 60_000;

export async function startServer(cfg: Config = loadConfig(), opts: { checkGvisor?: typeof checkGvisor } = {}) {
  setDockerHost(cfg.dockerHost);
  await removeStaleContainers().catch(() => {});
  // Under runsc: does the bridge work (--host-uds=open)? Checked once at start-up; an undecided answer
  // is asked again in the background from /health. Without runsc, `gvisor` stays null.
  const check = opts.checkGvisor ?? checkGvisor;
  let gvisor: GvisorCheck | null = null;
  let gvisorAt = 0;
  let gvisorRunning: Promise<void> | null = null;
  const recheckGvisor = () =>
    (gvisorRunning ??= (async () => {
      try {
        if ((await resolveRuntime(cfg).catch(() => null)) === "runsc") gvisor = await check(cfg);
        else gvisor = null;
      } finally {
        gvisorAt = Date.now();
        gvisorRunning = null;
      }
    })());
  await recheckGvisor();
  // (TypeScript can't see the closure's assignment.)
  const first = gvisor as GvisorCheck | null;
  if (first) {
    const bridge = first.bridge === null ? `unknown (${first.error ?? "self-test did not run"})` : first.bridge ? "works" : "BLOCKED: runsc needs --host-uds=open (deploy/SETUP.md)";
    console.log(`gVisor: the bridge ${bridge}; host-uds ${first.hostUds ?? "not in runtimeArgs"}, by ${first.by}`);
  }
  const limit = semaphore(Math.max(1, cfg.maxConcurrency));
  const maxBody = Math.ceil(cfg.maxInputMb * 1024 * 1024 * 1.4) + 2 * 1024 * 1024;
  return Bun.serve({
    hostname: cfg.host,
    port: cfg.port,
    maxRequestBodySize: maxBody,
    idleTimeout: 0, // runs can take up to the timeout ceiling
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/health" && req.method === "GET") {
        const docker = await dockerAvailable();
        const info = docker ? await imageInfo(cfg.image) : null;
        const image = !!info;
        let runtime: string | null = null;
        let runtimeError: string | undefined;
        if (docker) {
          try {
            runtime = await resolveRuntime(cfg);
          } catch (e) {
            runtimeError = e instanceof RuntimeUnavailable ? e.message : "runtime check failed";
          }
        }
        if (gvisor?.bridge === null && !gvisorRunning && Date.now() - gvisorAt > GVISOR_RECHECK_MS) void recheckGvisor();
        const required = runtime !== null && !!gvisorRequiredError(cfg, runtime);
        return json({
          ok: docker && image && runtime !== null && !required,
          docker,
          image,
          runtime,
          ...(runtimeError ? { runtimeError } : {}),
          // SANDBOX_REQUIRE_GVISOR: on, runs are refused unless the runtime is runsc.
          requireGvisor: cfg.requireGvisor,
          // Under runsc: whether a script can reach the bridge socket (--host-uds=open), and how that
          // was found (gvisor.ts). null when the runtime isn't runsc.
          gvisor: runtime === "runsc" ? gvisor : null,
          runner: RUNNER_PROTOCOL,
          // From the image's own labels: null for an image built before they existed.
          imageVersion: info?.version ?? null,
          features: info?.features ?? [],
          // Whether the image runs entry.py's isolation check (a run on an image without it is refused).
          checks: !!info?.features.includes("checks"),
        });
      }
      if (url.pathname === "/run" && req.method === "POST") {
        if (!authorized(req, cfg.secret)) return json({ error: "unauthorized" }, 401);
        let body: any;
        try {
          body = await req.json();
        } catch {
          return json({ error: "invalid JSON" }, 400);
        }
        try {
          return json(await limit(() => runInContainer(cfg, body)));
        } catch (e) {
          if (e instanceof BadRequest) return json({ error: e.message }, 400);
          if (e instanceof RuntimeUnavailable) return json({ error: e.message, ...(e.reason ? { reason: e.reason } : {}) }, 503);
          console.error("run failed:", e);
          return json({ error: "run failed" }, 500);
        }
      }
      return json({ error: "not found" }, 404);
    },
  });
}

if (import.meta.main) {
  const cfg = loadConfig();
  const server = await startServer(cfg);
  const runtime = await resolveRuntime(cfg).catch((e) => `UNAVAILABLE (${e.message})`);
  console.log(`sandbox-runner (protocol ${RUNNER_PROTOCOL}) on http://${server.hostname}:${server.port} engine=${cfg.dockerHost ?? "default"} image=${cfg.image} runtime=${runtime}`);
}
