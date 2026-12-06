// Runs one registered agent tool with a ToolContext, the way the chat loop (Phase 2) will.
// Internal: only reachable with the server's admin key (tests, ops), never from a client.
// If no scope is given, the scope is every space the user can read right now.

import { primeAi } from "./ai";
import { v } from "onebase/values";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";
import { readableSpaceIds } from "./access";
import { getTool } from "./tools/index";
import type { ToolContext } from "./tools/types";
import { openCommandBridge } from "./lib/commandBridge";
import { sandboxConfig } from "./lib/sandboxClient";
import { syncWorkspace } from "./lib/workspaceFiles";

export const readableFor = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => readableSpaceIds(ctx, userId),
});

/** A command's bridge run as tests check it: its state, whether any token still finds it, its calls. */
export const bridgeRun = internalQuery({
  args: { runId: v.string() },
  handler: async (ctx, { runId }) => {
    const id = ctx.db.normalizeId("toolRuns", runId);
    const r = id ? await ctx.db.get(id) : null;
    return r ? { state: r.state, closed: r.tokenHash.startsWith("closed:"), calls: r.calls.map((c) => `${c.tool}:${c.outcome}`) } : null;
  },
});

export const run = internalAction({
  args: {
    userId: v.id("users"),
    name: v.string(),
    args: v.optional(v.any()),
    scopeSpaceIds: v.optional(v.array(v.string())),
    threadId: v.optional(v.string()),
    // plans/21 §6 (run_tool): what the turn may call, and whether a member agent runs it.
    allowedTools: v.optional(v.array(v.string())),
    asAgent: v.optional(v.boolean()),
    // plans/24: spaces the person picked (@mentions): a sensitive one loads into /workspace only then.
    chosenSpaceIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { userId, name, args, scopeSpaceIds, threadId, allowedTools, asAgent, chosenSpaceIds }) => {
    await primeAi(ctx);
    const tool = getTool(name);
    if (!tool) throw new Error(`unknown tool ${name}`);
    const scope = (scopeSpaceIds ?? (await ctx.runQuery(internal.toolHarness.readableFor, { userId }))) as Id<"spaces">[];
    return await tool.run({ ctx, userId, scopeSpaceIds: scope, threadId, ...(allowedTools ? { allowedTools } : {}), ...(asAgent ? { asAgent } : {}), ...(chosenSpaceIds ? { chosenSpaceIds } : {}) }, args ?? {});
  },
});

/** What a tool's confirmation card would show and pin (its prepare step), the way the chat loop calls it. */
export const prepare = internalAction({
  args: { userId: v.id("users"), name: v.string(), args: v.optional(v.any()), scopeSpaceIds: v.optional(v.array(v.string())) },
  handler: async (ctx, { userId, name, args, scopeSpaceIds }) => {
    await primeAi(ctx);
    const tool = getTool(name);
    if (!tool) throw new Error(`unknown tool ${name}`);
    const scope = (scopeSpaceIds ?? (await ctx.runQuery(internal.toolHarness.readableFor, { userId }))) as Id<"spaces">[];
    return tool.prepare ? await tool.prepare({ ctx, userId, scopeSpaceIds: scope }, args ?? {}) : (args ?? {});
  },
});

/**
 * plans/24 step 4: one shell command the way step 3's `bash` runs it: sync /workspace, open the
 * command's own bridge, POST /sessions/:key/exec with it, close the bridge. Returns the runner's
 * answer, what the command's OneSpace calls did, and (for tests of a closed token) the token.
 */
export const command = internalAction({
  args: {
    userId: v.id("users"),
    threadId: v.string(),
    command: v.string(),
    scopeSpaceIds: v.optional(v.array(v.string())),
    fileIds: v.optional(v.array(v.string())),
    allowedTools: v.optional(v.array(v.string())),
    asAgent: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    await primeAi(ctx);
    const s = await ctx.runQuery(internal.sandboxSessions.forRun, { userId: a.userId, threadId: a.threadId });
    if (!s) throw new Error("no such chat");
    const spaceIds = (a.scopeSpaceIds ?? (await ctx.runQuery(internal.toolHarness.readableFor, { userId: a.userId }))) as Id<"spaces">[];
    const scope = { spaceIds: spaceIds as string[], ...(a.fileIds ? { fileIds: a.fileIds } : {}) };
    await syncWorkspace(ctx, { userId: a.userId, sessionKey: s.key, scope, threadId: a.threadId });
    const t: ToolContext = { ctx, userId: a.userId, scopeSpaceIds: spaceIds, threadId: a.threadId, ...(a.fileIds ? { scopeFileIds: a.fileIds } : {}), ...(a.allowedTools ? { allowedTools: a.allowedTools } : {}), ...(a.asAgent ? { asAgent: true } : {}) };
    const b = await openCommandBridge(t, { sessionKey: s.key, scope, command: a.command, timeoutMs: 60_000 });
    const cfg = sandboxConfig();
    if (!cfg) throw new Error("no runner");
    const res = await fetch(`${cfg.url}/sessions/${encodeURIComponent(s.key)}/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.secret}` },
      body: JSON.stringify({ command: a.command, timeoutSeconds: 60, ...(b.bridge ? { bridge: b.bridge } : {}) }),
    });
    const out: any = await res.json();
    const outcome = await b.finish(!!out?.ok);
    return {
      key: s.key,
      token: b.bridge?.token ?? null,
      exitCode: (out?.exitCode ?? null) as number | null,
      stdout: String(out?.stdout ?? ""),
      stderr: String(out?.stderr ?? ""),
      changes: ((out?.changes ?? []) as { path: string; kind: string }[]).map((c) => ({ path: c.path, kind: c.kind })),
      outcome: JSON.parse(JSON.stringify(outcome)),
    };
  },
});
