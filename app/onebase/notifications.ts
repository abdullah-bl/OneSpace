// The in-app notification feed (@onebase/notifications, mounted as `notes`), one subject per
// user id. The component's own functions are never exposed: these wrappers take the subject from
// the session only. A notification about a task is shown only while the reader can still see
// that task (removed from the space → its notifications disappear from the feed too); one about
// a chat thread (a scheduled task's result, a colleague's question in a shared chat) only while
// the reader may still read that thread; one about a space alone (a chat mention) only while the
// reader is still a named member who can read that space.

import { v } from "onebase/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertTaskCan, namedReader, requireActive, threadAllows } from "./access";
import { arabic, isMsg, type Msg } from "./lib/say";

export type NotifyKind =
  | "task.assigned"
  | "task.review"
  | "task.closed"
  | "task.comment"
  | "task.returned"
  | "task.mention"
  | "chat.mention"
  | "schedule.result"
  | "schedule.failed"
  | "schedule.stopped"
  | "chat.shared"
  | "chat.handoff"
  | "agent.waiting"
  | "agent.skipped"
  | "agent.question"
  | "agent.stuck";

/** Publishes one notification to `userId`. Internal helper; callers decide who may receive it. */
export async function notify(
  ctx: MutationCtx,
  userId: Id<"users">,
  n: { kind: NotifyKind; title: string | Msg; body?: string | Msg; taskId?: Id<"tasks">; spaceId?: Id<"spaces">; threadId?: string; scheduleId?: string; dedupeKey?: string },
) {
  // plans/21: a member agent has no feed (it never signs in); what concerns it reaches its responsible person.
  if ((await ctx.db.get(userId))?.kind === "agent") return;
  const metadata: Record<string, string> = {};
  // plans/22: a keyed title/body is kept as its key and values and worded when read (the reader's
  // language, not the writer's); the stored text is its Arabic, for rows read without a key.
  if (isMsg(n.title)) metadata.titleMsg = JSON.stringify(n.title);
  if (isMsg(n.body)) metadata.bodyMsg = JSON.stringify(n.body);
  const title = isMsg(n.title) ? arabic(n.title) : n.title;
  const body = isMsg(n.body) ? arabic(n.body) : n.body;
  if (n.taskId) metadata.taskId = n.taskId;
  if (n.spaceId) metadata.spaceId = n.spaceId;
  if (n.threadId) metadata.threadId = n.threadId;
  if (n.scheduleId) metadata.scheduleId = n.scheduleId;
  await ctx.components.notes.publish({
    subject: userId,
    kind: n.kind,
    severity: n.kind === "task.closed" ? "success" : n.kind === "schedule.failed" || n.kind === "schedule.stopped" ? "warning" : "info",
    title,
    ...(body ? { body } : {}),
    metadata,
    ...(n.dedupeKey ? { dedupeKey: n.dedupeKey } : {}),
  });
}

function parseMsg(s: string | undefined): Msg | null {
  if (!s) return null;
  try {
    const m: unknown = JSON.parse(s);
    return isMsg(m) ? m : null;
  } catch {
    return null;
  }
}

async function visibleFeed(ctx: QueryCtx, limit: number) {
  const me = await requireActive(ctx);
  const rows = await ctx.components.notes.list({ subject: me.userId, limit });
  const out = [];
  for (const r of rows) {
    const meta = (r.metadata ?? {}) as { taskId?: string; spaceId?: string; threadId?: string; scheduleId?: string; titleMsg?: string; bodyMsg?: string };
    if (meta.taskId) {
      try {
        const id = ctx.db.normalizeId("tasks", meta.taskId);
        const task = id ? await ctx.db.get(id) : null;
        if (!task) continue;
        await assertTaskCan(ctx, me.userId, task.spaceId, "view");
      } catch {
        continue; // lost access (or the task is gone): drop it, fail-closed
      }
    } else if (meta.spaceId && !meta.threadId) {
      // About a space alone (a chat mention: no task, no thread): shown while I'm still a named member who can read it.
      const sid = ctx.db.normalizeId("spaces", meta.spaceId);
      const space = sid ? await ctx.db.get(sid) : null;
      if (!space || !(await namedReader(ctx, me.userId, space))) continue;
    }
    if (meta.threadId) {
      const t = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", meta.threadId!)).unique();
      // My own chat, or a shared chat I can still read (plans/14).
      if (!t || !(await threadAllows(ctx, me.userId, t, "read"))) continue;
    }
    if (meta.scheduleId) {
      const id = ctx.db.normalizeId("schedules", meta.scheduleId);
      const s = id ? await ctx.db.get(id) : null;
      if (!s || s.userId !== me.userId) continue;
    }
    out.push({
      id: r.id,
      kind: r.kind,
      severity: r.severity,
      title: r.title,
      body: r.body ?? null,
      // plans/22: worded on the screen in the reader's language; null on rows written before keys.
      titleMsg: parseMsg(meta.titleMsg),
      bodyMsg: parseMsg(meta.bodyMsg),
      taskId: meta.taskId ?? null,
      spaceId: meta.spaceId ?? null,
      threadId: meta.threadId ?? null,
      scheduleId: meta.scheduleId ?? null,
      createdAt: r.createdAtMs,
      read: r.read,
    });
  }
  return out;
}

/** My notifications, newest first. */
export const list = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => visibleFeed(ctx, Math.min(Math.max(Math.floor(limit ?? 30), 1), 100)),
});

/** The bell's badge: unread notifications I can still see. */
export const unreadCount = query({
  args: {},
  handler: async (ctx) => (await visibleFeed(ctx, 100)).filter((n) => !n.read).length,
});

export const markAllRead = mutation({
  args: {},
  handler: async (ctx) => {
    const me = await requireActive(ctx);
    await ctx.components.notes.markAllRead({ subject: me.userId });
  },
});
