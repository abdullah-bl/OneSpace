// plans/24 step 4: each shell command's own bridge (plans/21 §6), for step 3's `bash`. Before a command,
// `openCommandBridge` makes a one-command token (only its hash is kept, on a toolRuns row with no
// skill) and gives the `bridge` to send with POST /sessions/:key/exec; the runner opens the command's
// socket at /bridge with it, so `onespace …` and any script the command runs (a made tool too) call
// OneSpace as this person or agent, with this turn's tools and scope, checked call by call
// (madeTools.bridgeCall, onespaceCli.ts). After the command `finish` closes the token (refused from
// then on, and after its time limit anyway) and returns what the calls did: the writes that ran at once
// (with «تراجع») and those waiting for approval, which `bash` returns as the turn's cards.

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { AutoRun, PendingWrite, ToolContext } from "../tools/types";
import { bridgeUrl } from "./sandboxClient";
import { plainText } from "./say";
import type { WorkspaceScope } from "./workspaceFiles";

/** The token is good for the command's time limit plus the time the runner needs around it. */
export const COMMAND_TOKEN_GRACE_MS = 30_000;

export type CommandBridgeOutcome = {
  /** Calls the command made through the bridge. */
  calls: number;
  refused: { tool: string; detail?: string }[];
  /** Writes that need a person's «نفّذ» (or the agent's approver): the turn shows them as cards. */
  proposals: PendingWrite[];
  /** Writes that ran at once, with their «تراجع». */
  autoRuns: AutoRun[];
  /** Spaces whose content the calls read or changed (sensitive data stays put, plans/21 rule 5). */
  spaceIds: string[];
  /** One line each for the model (empty when the command made no call). */
  lines: string[];
};

export type CommandBridge = {
  /** For the exec request; absent when the app has no bridge address (SANDBOX_BRIDGE_URL / ONEBASE_URL). */
  bridge?: { url: string; token: string };
  runId: string;
  finish: (ok: boolean, error?: string) => Promise<CommandBridgeOutcome>;
};

const sha = (x: string) => new Bun.CryptoHasher("sha256").update(x).digest("hex");

/**
 * Opens one command's bridge, as `t` (the person, or the member agent) in this turn: its allowed
 * tools, scope and what it read so far (`read`, or the turn's). `scope` is the workspace scope the
 * command's session was synced with (its chosen files and memory narrow `onespace search` and `get`
 * as they narrow files).
 */
export async function openCommandBridge(t: ToolContext, a: { sessionKey: string; scope: WorkspaceScope; command: string; timeoutMs: number; read?: { spaceIds: string[]; fileIds: string[] } }): Promise<CommandBridge> {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  // What the turn read so far, and (from `bash`) the spaces the session holds: the command read them all.
  const read = a.read ?? t.readSoFar?.() ?? { spaceIds: [], fileIds: [] };
  const runId = (await t.ctx.runMutation(internal.madeTools.beginCommand, {
    userId: t.userId,
    commandHash: sha(a.command),
    ...(t.threadId ? { threadId: t.threadId } : {}),
    tokenHash: sha(token),
    expiresAt: Date.now() + a.timeoutMs + COMMAND_TOKEN_GRACE_MS,
    ctx: {
      scopeSpaceIds: t.scopeSpaceIds as string[],
      // Outside a chat turn (no list given) the command may call nothing.
      allowedTools: t.allowedTools ?? [],
      asAgent: !!t.asAgent,
      ...(t.fromOutside ? { fromOutside: true } : {}),
      ...(t.agentId ? { agentId: t.agentId } : {}),
      ...(t.sharedSpaceId ? { sharedSpaceId: t.sharedSpaceId as string } : {}),
      read: { spaceIds: read.spaceIds.slice(0, 200), fileIds: read.fileIds.slice(0, 500) },
    },
    command: { sessionKey: a.sessionKey, ...(a.scope.fileIds ? { fileIds: a.scope.fileIds.map(String) } : {}), ...(a.scope.memory !== undefined ? { memory: a.scope.memory } : {}), ...(a.scope.chosenSpaceIds?.length ? { chosenSpaceIds: a.scope.chosenSpaceIds.map(String) } : {}) },
  })) as string;
  const url = bridgeUrl();
  return {
    ...(url ? { bridge: { url, token } } : {}),
    runId,
    finish: async (ok, error) => {
      const done = await t.ctx.runMutation(internal.madeTools.finish, { runId: runId as Id<"toolRuns">, ok, ...(error ? { error } : {}) });
      return commandOutcome(done);
    },
  };
}

/** What a finished run's calls did, for the turn (pure, for tests). */
export function commandOutcome(done: { calls: { tool: string; outcome: string; detail?: string }[]; pending: unknown[]; autoRuns: unknown[]; read: string[] } | null): CommandBridgeOutcome {
  const calls = done?.calls ?? [];
  const proposals = (done?.pending ?? []) as PendingWrite[];
  const autoRuns = (done?.autoRuns ?? []) as AutoRun[];
  const refused = calls.filter((c) => c.outcome === "refused").map((c) => ({ tool: c.tool, ...(c.detail ? { detail: c.detail } : {}) }));
  const lines: string[] = [];
  // For the model only (plain English, as README.md and the onespace command are).
  if (refused.length) lines.push(`OneSpace refused ${refused.length} of the command's calls: ${refused.slice(0, 5).map((c) => `${c.tool}${c.detail ? ` (${c.detail})` : ""}`).join("; ")}`);
  if (autoRuns.length) lines.push(`Done at once (the person can undo it): ${autoRuns.map((r) => (r.display ? plainText(r.display) : r.label.replace(/…$/, ""))).join("; ")}`);
  if (proposals.length)
    lines.push(`Not done: ${proposals.length} change(s) the command asked for need approval: ${proposals.map((p) => p.label.replace(/…$/, "")).join("; ")}. They are shown to the person as cards to approve; say they will happen once approved, not that they happened.`);
  return { calls: calls.length, refused, proposals, autoRuns, spaceIds: [...new Set([...(done?.read ?? []), ...autoRuns.flatMap((r) => r.spaceIds ?? [])])], lines };
}
