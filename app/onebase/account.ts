import { getAuthUserId } from "onebase/server";
import { v } from "onebase/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { actorFor, getWorkspace, requireAdmin, requireUserId, statusOf } from "./access";
import { writeAudit } from "./audit";
import { uiLang } from "./schema";

export type Lang = "ar" | "en";

/** plans/22: the person's language: their own choice, else the workspace default, else Arabic. */
export async function langOf(ctx: QueryCtx, userId: Id<"users">): Promise<Lang> {
  const user = await ctx.db.get(userId);
  if (user?.lang) return user.lang;
  return (await getWorkspace(ctx))?.defaultLang ?? "ar";
}

/**
 * Who am I. The only function a pending or disabled account gets an answer from, and the
 * answer is about itself only: its status, never any workspace data.
 */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user) return null;
    const actor = await actorFor(ctx, userId);
    const workspaceLang: Lang = (await getWorkspace(ctx))?.defaultLang ?? "ar";
    return {
      _id: user._id,
      name: user.name ?? null,
      email: user.email ?? null,
      status: statusOf(user),
      mustChangePassword: user.mustChangePassword === true,
      workspaceRole: actor?.role ?? null,
      workspaceName: actor?.workspace.name ?? null,
      lang: user.lang ?? workspaceLang,
      /** Whether `lang` is the person's own choice (false: it follows the workspace default). */
      langChosen: !!user.lang,
      workspaceLang,
    };
  },
});

/** My own screen language; null goes back to the workspace default. Any signed-in account, pending included. */
export const setLanguage = mutation({
  args: { lang: v.union(uiLang, v.null()) },
  handler: async (ctx, { lang }) => {
    const userId = await requireUserId(ctx);
    await ctx.db.patch(userId, { lang: lang ?? undefined });
  },
});

/** The workspace default language, for everyone who hasn't chosen one (admin). */
export const setWorkspaceLanguage = mutation({
  args: { lang: uiLang },
  handler: async (ctx, { lang }) => {
    const me = await requireAdmin(ctx);
    await ctx.db.patch(me.workspace._id, { defaultLang: lang });
    await writeAudit(ctx, { userId: me.userId, action: "workspace.language", resourceType: "workspace", resourceId: me.workspace._id, detail: { defaultLang: lang } });
  },
});
