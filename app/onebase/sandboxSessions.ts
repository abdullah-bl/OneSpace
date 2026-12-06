// plans/23 step 4: a sandbox session per chat and person, as the app sees it. The runner keeps the
// container and its Python variables (sandbox-runner, "Sessions"); this file keeps what the app needs
// around it: the key (a hash of workspace + chat + person, or workspace + task + agent), which files
// the session already holds (so only new ones are sent), whether the next run follows a restart (the
// model is told its variables are gone), and the sessions a change of access makes stale.
//
// A session holds what was read with one person's permissions, so it is ended when that stops being
// true: the chat is deleted, the person leaves the space or is turned off, their level or role
// changes, or a space whose files it loaded becomes sensitive. Permissions are still checked on every
// run (analysis.begin), so a run from an old request is refused whatever the session holds.

import { v } from "onebase/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { getWorkspace } from "./access";
import { writeAudit } from "./audit";
import { endSession } from "./lib/sandboxClient";

/** The runner's opaque key: nothing in it names the workspace, chat or person ([0-9a-f]{64}). */
export function sessionKey(p: { workspaceId: string; userId: string; threadId?: string; taskId?: string }): string {
  const where = p.taskId ? `task:${p.taskId}` : `chat:${p.threadId ?? ""}`;
  return new Bun.CryptoHasher("sha256").update(`onespace-session\u0000${p.workspaceId}\u0000${where}\u0000${p.userId}`).digest("hex");
}

/** Why the app ended a session (the audit's `reason`). */
export type EndReason = "chatDeleted" | "leftSpace" | "roleChanged" | "deactivated" | "levelChanged" | "spaceSensitive";

/**
 * The session a run in this thread by this person goes to: its key, and what the app knows of it.
 * Null outside a chat (the UI's own «شغّل», tests): those runs stay one-shot.
 */
export const forRun = internalQuery({
  args: { userId: v.id("users"), threadId: v.string() },
  handler: async (ctx, { userId, threadId }) => {
    const ws = await getWorkspace(ctx);
    if (!ws) return null;
    const meta = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", threadId)).unique();
    if (!meta) return null;
    // An agent's task thread: the session belongs to the task (and the agent); a chat's to the chat.
    const taskId = meta.taskId ? String(meta.taskId) : undefined;
    const key = sessionKey({ workspaceId: ws._id, userId, threadId, taskId });
    const row = await ctx.db.query("sandboxSessions").withIndex("by_key", (q) => q.eq("key", key)).unique();
    return {
      key,
      ...(taskId ? { taskId } : {}),
      row: row && row.userId === userId ? { files: row.files, runs: row.runs, ended: row.ended ?? null } : null,
    };
  },
});

/**
 * After a session run: what the session holds now, and the audit. `session` is the runner's answer;
 * a "new" session where the app knew one means it restarted (idle, age, eviction, the runner
 * restarted, or the last run ended it), and the model is told. Returns whether it restarted.
 */
export const ran = internalMutation({
  args: {
    key: v.string(),
    userId: v.id("users"),
    threadId: v.string(),
    taskId: v.optional(v.string()),
    runId: v.string(),
    session: v.union(v.literal("new"), v.literal("continued")),
    files: v.array(v.object({ name: v.string(), sha256: v.string(), storageId: v.optional(v.string()) })),
    spaceIds: v.array(v.id("spaces")),
    sessionEnded: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const row = await ctx.db.query("sandboxSessions").withIndex("by_key", (q) => q.eq("key", a.key)).unique();
    const restarted = a.session === "new" && !!row;
    // The runner ended it without telling us (idle, age, eviction, its own restart): recorded as gone.
    if (row && a.session === "new" && !row.ended) await writeAudit(ctx, { userId: a.userId, action: "sandbox.session.end", resourceType: "sandboxSession", resourceId: a.key, detail: { reason: "gone", runs: row.runs } });
    if (a.session === "new") await writeAudit(ctx, { userId: a.userId, action: "sandbox.session.start", resourceType: "sandboxSession", resourceId: a.key, detail: { runId: a.runId, restarted } });
    const fresh = a.session === "new" || !row;
    const spaceIds = fresh ? [...new Set(a.spaceIds)] : [...new Set([...row!.spaceIds, ...a.spaceIds])];
    const patch = {
      spaceIds,
      files: a.sessionEnded ? [] : a.files,
      runs: fresh ? 1 : row!.runs + 1,
      lastRunAt: now,
      ...(fresh ? { startedAt: now } : {}),
      ended: a.sessionEnded,
      // plans/24: a new session's /workspace is empty (and one this run ended is gone): the next sync sends it all.
      ...(a.session === "new" || a.sessionEnded ? { workspace: undefined } : {}),
    };
    if (row) await ctx.db.patch(row._id, patch);
    else await ctx.db.insert("sandboxSessions", { key: a.key, userId: a.userId, threadId: a.threadId, ...(a.taskId ? { taskId: a.taskId } : {}), startedAt: now, ...patch });
    // This run ended it (timeout, out of memory…): the next run starts a new one and says so.
    if (a.sessionEnded) await writeAudit(ctx, { userId: a.userId, action: "sandbox.session.end", resourceType: "sandboxSession", resourceId: a.key, detail: { reason: a.sessionEnded, runs: patch.runs } });
    return { restarted, spaceIds: spaceIds as string[] };
  },
});

/** A person's sessions as the app knows them (keys, chats, file names; no content). For ops and tests. */
export const rows = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) =>
    (await ctx.db.query("sandboxSessions").withIndex("by_user", (q) => q.eq("userId", userId)).collect()).map((r) => ({ key: r.key, threadId: r.threadId ?? null, taskId: r.taskId ?? null, runs: r.runs, files: r.files.map((f) => f.name), spaceIds: r.spaceIds, ended: r.ended ?? null })),
});

/** The sessions a change of access makes stale. */
async function matching(ctx: MutationCtx, by: { threadId?: string; userId?: Id<"users">; spaceId?: Id<"spaces"> }): Promise<Doc<"sandboxSessions">[]> {
  let rows: Doc<"sandboxSessions">[];
  if (by.threadId) rows = await ctx.db.query("sandboxSessions").withIndex("by_thread", (q) => q.eq("threadId", by.threadId)).collect();
  else if (by.userId) rows = await ctx.db.query("sandboxSessions").withIndex("by_user", (q) => q.eq("userId", by.userId!)).collect();
  else rows = await ctx.db.query("sandboxSessions").collect();
  if (by.userId) rows = rows.filter((r) => r.userId === by.userId);
  if (by.spaceId) {
    // What it loaded from that space, or a chat that lives in it.
    const out: Doc<"sandboxSessions">[] = [];
    for (const r of rows) {
      if (r.spaceIds.includes(by.spaceId)) out.push(r);
      else if (r.threadId) {
        const meta = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", r.threadId!)).unique();
        if (meta?.spaceId === by.spaceId) out.push(r);
      }
    }
    rows = out;
  }
  return rows;
}

/** Forgets the matching sessions and audits each end; the runner's side is `end` (an action). */
export const forget = internalMutation({
  args: { threadId: v.optional(v.string()), userId: v.optional(v.id("users")), spaceId: v.optional(v.id("spaces")), reason: v.string() },
  handler: async (ctx, a) => {
    const rows = await matching(ctx, a);
    for (const r of rows) {
      await ctx.db.delete(r._id);
      // A session the runner already ended was audited then; this only forgets it.
      if (!r.ended) await writeAudit(ctx, { userId: r.userId, action: "sandbox.session.end", resourceType: "sandboxSession", resourceId: r.key, detail: { reason: a.reason, runs: r.runs } });
    }
    return rows.filter((r) => !r.ended).map((r) => r.key);
  },
});

/** Ends the matching sessions on the runner too. Scheduled by the mutations that change access. */
export const end = internalAction({
  args: { threadId: v.optional(v.string()), userId: v.optional(v.id("users")), spaceId: v.optional(v.id("spaces")), reason: v.string() },
  handler: async (ctx, a): Promise<number> => {
    const keys: string[] = await ctx.runMutation(internal.sandboxSessions.forget, a);
    for (const key of keys) await endSession(key);
    return keys.length;
  },
});

/**
 * For the mutations that change access (chat.deleteThread, spaces.removeMember, admin.disable,
 * levels.assign, admin.updateSpace…): ends the sessions that change makes stale, after it commits.
 */
export async function endSessions(ctx: MutationCtx, by: { threadId?: string; userId?: Id<"users">; spaceId?: Id<"spaces"> }, reason: EndReason) {
  await ctx.scheduler.runAfter(0, internal.sandboxSessions.end, { ...by, reason });
}
