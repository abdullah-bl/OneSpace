// The bridge (plans/21 §6): a script in the sandbox calls OneSpace, never the network.
//
// The container still has no network (--network none). For a run that carries `bridge`, the runner
// opens a unix socket in that run's own directory and mounts the directory read-only at /bridge.
// The script's helper (image/helpers.py: onespace.connect/read/write) writes one JSON line to the
// socket; the runner forwards it, unchanged, to OneSpace's bridge address with the run's one-run
// token, and writes OneSpace's reply back as one JSON line. OneSpace decides everything (who the run
// is, what it may read or change); the runner only carries the calls, counts them and caps sizes.
// The socket closes with the run, and OneSpace refuses the token after it.

import { createServer, type Server, type Socket } from "node:net";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export type BridgeSpec = { url: string; token: string };

/** Per run: calls through the bridge, one request's size, one reply's size, one call's time. */
export const BRIDGE_LIMITS = { calls: 200, requestBytes: 1024 * 1024, replyBytes: 4 * 1024 * 1024, callMs: 60_000 };
export const SOCKET_NAME = "bridge.sock";

/** A bridge spec from the request, or null; anything malformed is refused (BadRequest upstream). */
export function checkBridge(raw: unknown): BridgeSpec | null | string {
  if (raw === undefined || raw === null) return null;
  const b = raw as Partial<BridgeSpec>;
  if (typeof b.url !== "string" || typeof b.token !== "string") return "bridge needs url and token";
  let u: URL;
  try {
    u = new URL(b.url);
  } catch {
    return "bridge url is not a URL";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "bridge url must be http(s)";
  if (b.token.length < 16 || b.token.length > 256 || !/^[\w.-]+$/.test(b.token)) return "bridge token is malformed";
  return { url: u.toString(), token: b.token };
}

const line = (x: unknown) => JSON.stringify(x) + "\n";

/**
 * Opens the run's bridge socket in `dir/bridge/` (to be mounted read-only at /bridge). Returns the
 * directory and a close function. `limits` is for tests.
 *
 * A session (plans/23) mounts its `bridge/` directory once, when the session starts, and each run that
 * carries a bridge opens its own socket there with that run's token; close() removes the socket, so
 * between runs there is no socket and nothing holds a token.
 */
export async function openBridge(dir: string, spec: BridgeSpec, limits = BRIDGE_LIMITS): Promise<{ dir: string; close: () => Promise<void>; calls: () => number }> {
  const bridgeDir = join(dir, "bridge");
  mkdirSync(bridgeDir, { mode: 0o755, recursive: true });
  const path = join(bridgeDir, SOCKET_NAME);
  rmSync(path, { force: true });
  let calls = 0;
  let closed = false;
  const open = new Set<Socket>();

  const forward = async (body: string): Promise<string> => {
    if (closed) return line({ status: "error", error: "the run has ended" });
    if (++calls > limits.calls) return line({ status: "error", error: `too many calls in one run (limit ${limits.calls})` });
    try {
      const res = await fetch(spec.url, {
        method: "POST",
        // Not Authorization: the app reads that header as a session token.
        headers: { "Content-Type": "application/json", "X-Run-Token": spec.token },
        body,
        signal: AbortSignal.timeout(limits.callMs),
      });
      const text = await res.text();
      if (text.length > limits.replyBytes) return line({ status: "error", error: "the reply is too large" });
      try {
        // Re-encoded: one line, whatever OneSpace sent.
        return line(JSON.parse(text));
      } catch {
        return line({ status: "error", error: `OneSpace answered ${res.status}` });
      }
    } catch {
      return line({ status: "error", error: "OneSpace did not answer" });
    }
  };

  const server: Server = createServer((sock) => {
    open.add(sock);
    sock.on("close", () => open.delete(sock));
    sock.on("error", () => {});
    let buf = Buffer.alloc(0);
    let done = false;
    sock.on("data", (chunk: Buffer) => {
      if (done) return;
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(10);
      if (nl < 0 && buf.length <= limits.requestBytes) return;
      done = true;
      if (nl < 0 || nl > limits.requestBytes) {
        sock.end(line({ status: "error", error: "the request is too large" }));
        return;
      }
      void forward(buf.subarray(0, nl).toString("utf8")).then((reply) => sock.end(reply));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve());
  });
  // The container user (10001) connects: a socket needs write permission to connect to it.
  chmodSync(path, 0o666);
  return {
    dir: bridgeDir,
    calls: () => calls,
    close: async () => {
      closed = true;
      for (const s of open) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(path, { force: true });
    },
  };
}
