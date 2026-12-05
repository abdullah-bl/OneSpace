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

export const readableFor = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => readableSpaceIds(ctx, userId),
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
  },
  handler: async (ctx, { userId, name, args, scopeSpaceIds, threadId, allowedTools, asAgent }) => {
    await primeAi(ctx);
    const tool = getTool(name);
    if (!tool) throw new Error(`unknown tool ${name}`);
    const scope = (scopeSpaceIds ?? (await ctx.runQuery(internal.toolHarness.readableFor, { userId }))) as Id<"spaces">[];
    return await tool.run({ ctx, userId, scopeSpaceIds: scope, threadId, ...(allowedTools ? { allowedTools } : {}), ...(asAgent ? { asAgent } : {}) }, args ?? {});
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
