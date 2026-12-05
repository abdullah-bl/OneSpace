// plans/23 step 1: «بيئة التحليل» in the admin console: whether sandbox-runner works, is out of date
// (and what is), can't be reached, or isn't set up, and its runtime. Admin only. The /health reply
// it reads carries no secret; the status says only versions, the runtime and what is old.

import { OneBaseError, v } from "onebase/values";
import { internal } from "./_generated/api";
import { action, internalQuery } from "./_generated/server";
import { actorFor, requireUserId } from "./access";
import { keyed, msg } from "./lib/say";
import { sandboxStatus, type SandboxStatus } from "./lib/sandboxHealth";

export const status = action({
  args: { fresh: v.optional(v.boolean()) },
  handler: async (ctx, { fresh }): Promise<SandboxStatus> => {
    const userId = await requireUserId(ctx);
    await ctx.runQuery(internal.sandbox.mustBeAdmin, { userId });
    return await sandboxStatus({ fresh: !!fresh });
  },
});

/** The user is an active workspace admin (access.ts), or this throws. */
export const mustBeAdmin = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const actor = await actorFor(ctx, userId);
    if (actor?.role !== "admin") throw new OneBaseError(keyed(msg("refuse.adminOnly")));
    return null;
  },
});
