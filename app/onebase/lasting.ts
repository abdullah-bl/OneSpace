// Work that lasts (plans/21 §4, step 8) and «التشغيل» (§8).
//
// The task is the state. A member agent working on a task can wait on:
//   - a person's reply: ask_person writes its question as a comment on the task and tells that
//     person; their next comment on the task (or the agent's responsible person's) wakes it;
//   - a date: wait_until with a date; the cron (waitTick) wakes it once the date has come;
//   - an event in the task's space: wait_until with an event (the trigger shapes: a list row added
//     or changed, a form reply, a file added); triggers.fireTriggers hands the event here.
// Waking queues the agent's next turn in the task's own thread, as the agent (agentMembers.startOnTask),
// so it continues the same work. Until then its other tasks run as usual (each has its own thread).
// Asking is a message on the task and waiting changes nothing outside the task: neither is a write
// that waits for approval. Each is audited (task.ask, task.wait; the wake as agent.wake).
//
// Guards: only the agent assigned to the task, in that task's own thread, waits on it; an agent's
// own write never wakes it; an event from agent-made work past the depth limit doesn't either; a
// closed task stops waiting. The event's content reaches the turn fenced as data and the turn is
// marked fromOutside, like a trigger's.
//
// Stuck (stuckTick): an open task of a member agent that isn't waiting and had no turn for
// AGENT_STUCK_HOURS (default 24) is flagged once and its responsible person is told once; the next
// turn on it clears the flag.
//
// «التشغيل» (operations): per member agent, today: actions allowed / asked / refused, failures,
// tasks open / waiting / stuck, turns against the daily ceiling, last activity, the stop switch.
// The admin only. Every read is by index and bounded.

import { OneBaseError, v } from "onebase/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assigneesOf, canBeAssignee, currentSpaceRole, isAgentUser, requireAdmin, taskRoleAllows, type Actor } from "./access";
import { memberAgentOf, startOnTask } from "./agentMembers";
import { writeAudit } from "./audit";
import { notify } from "./notifications";
import { eventArg, matchesFilter, MAX_DEPTH, OUTSIDE_NOTE, type TriggerEvent } from "./lib/triggerEvent";
import { agentDailyTurns } from "./lib/turns";
import { startOfToday } from "./lib/levels";
import { isStuck, stuckHours, type Waiting } from "./lib/waiting";
import { arabic, errorMsg, keyed, msg, plainError, type Msg } from "./lib/say";

type Ctx = QueryCtx | MutationCtx;

/** Events an agent can wait for (the trigger shapes that come from a write in the space). */
export const WAIT_EVENTS = ["row.added", "row.changed", "form.submitted", "file.added"] as const;
const QUESTION_MAX = 2000;
const NOTE_MAX = 200;
/** How long a wake waits for the agent's running turn on the task to finish (5 s × 120). */
const RESUME_TRIES = 120;
const RESUME_MS = 5000;
/** The longest wait for a date. */
const MAX_WAIT_DAYS = 366;

const nameOf = (u: Doc<"users"> | null | undefined) => u?.name || u?.email || "زميل";

const norm = (x: string) =>
  x
    .normalize("NFKC")
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** One item by id, exact name, then a unique partial name; otherwise says what there is. */
function pick<T>(items: T[], want: string, id: (t: T) => string, name: (t: T) => string, what: string): T {
  const w = norm(want);
  const hit = items.find((t) => id(t) === want.trim()) ?? items.find((t) => norm(name(t)) === w);
  if (hit) return hit;
  const partial = w.length >= 2 ? items.filter((t) => norm(name(t)).includes(w)) : [];
  if (partial.length === 1) return partial[0]!;
  const list = (xs: T[]) => xs.slice(0, 8).map((t) => `«${name(t)}»`).join("، ");
  if (partial.length > 1) throw new OneBaseError(`«${want}» يطابق أكثر من ${what}: ${list(partial)}. حدّد واحداً`);
  throw new OneBaseError(items.length ? `لا يوجد ${what} باسم «${want}». الموجود: ${list(items)}` : `لا يوجد ${what}`);
}

// ---------------------------------------------------------------- the agent's tools (ask_person, wait_until)

/** The task this agent works on in this thread: its own task thread, the task still assigned to it and open. */
async function ownTask(ctx: Ctx, userId: Id<"users">, threadId: string) {
  const user = await ctx.db.get(userId);
  if (!isAgentUser(user)) throw new OneBaseError("هذه الأداة للوكلاء الأعضاء في مهامهم فقط");
  const meta = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", threadId)).unique();
  const tid = meta?.taskId ? ctx.db.normalizeId("tasks", meta.taskId) : null;
  const task = tid ? await ctx.db.get(tid) : null;
  if (!meta || meta.userId !== userId || !task || !assigneesOf(task).includes(userId)) throw new OneBaseError("تعمل هذه الأداة داخل مهمة مسندة إليك فقط");
  if (task.status === "done") throw new OneBaseError("المهمة مغلقة");
  const space = await ctx.db.get(task.spaceId);
  if (!space || !canBeAssignee(await currentSpaceRole(ctx, userId, space))) throw new OneBaseError("لم تعد عضواً في مساحة هذه المهمة");
  return { task, space };
}

async function setWaiting(ctx: MutationCtx, task: Doc<"tasks">, w: Waiting) {
  await ctx.db.patch(task._id, {
    waiting: w,
    waitOn: w.kind === "event" ? `event:${w.event!.kind}` : w.kind,
    waitUntil: w.kind === "date" ? w.until : undefined,
    stuckAt: undefined,
  });
}

async function clearWaiting(ctx: MutationCtx, taskId: Id<"tasks">) {
  await ctx.db.patch(taskId, { waiting: undefined, waitOn: undefined, waitUntil: undefined });
}

/** ask_person: a question as a comment on the task, the person told, the task waits for their reply. */
export const askForTool = internalMutation({
  args: { userId: v.id("users"), threadId: v.string(), person: v.string(), question: v.string() },
  handler: async (ctx, a): Promise<{ content: string; display: string }> => {
    const { task, space } = await ownTask(ctx, a.userId, a.threadId);
    const question = a.question.trim().slice(0, QUESTION_MAX);
    if (!question) throw new OneBaseError("اكتب السؤال");
    // Whom: a person (not an agent) who can comment on the task, by name.
    const pool: { userId: Id<"users">; name: string }[] = [];
    for (const m of await ctx.db.query("spaceMembers").withIndex("by_space_user", (q) => q.eq("spaceId", space._id)).collect()) {
      const u = await ctx.db.get(m.userId);
      if (!u || isAgentUser(u)) continue;
      if (!taskRoleAllows(await currentSpaceRole(ctx, m.userId, space), "comment")) continue;
      pool.push({ userId: m.userId, name: nameOf(u) });
    }
    const person = pick(pool, a.person, (x) => x.userId, (x) => x.name, `شخص في «${space.name}» يرى المهمة`);
    const now = Date.now();
    const commentId = await ctx.db.insert("taskComments", { taskId: task._id, authorId: a.userId, body: question, createdAt: now });
    const agent = await memberAgentOf(ctx, a.userId);
    const agentName = agent?.live?.name ?? nameOf(await ctx.db.get(a.userId));
    const preview = question.length > 140 ? question.slice(0, 140) + "…" : question;
    await ctx.db.insert("mentions", { userId: person.userId, byId: a.userId, taskId: task._id, spaceId: space._id, commentId, excerpt: preview, createdAt: now });
    await notify(ctx, person.userId, { kind: "agent.question", title: msg("note.agentQuestion", { agent: agentName, title: task.title }), body: preview, taskId: task._id, spaceId: space._id });
    await setWaiting(ctx, task, { kind: "reply", agentUserId: a.userId, askedOf: person.userId, commentId, note: preview.slice(0, NOTE_MAX), since: now });
    await writeAudit(ctx, { userId: a.userId, action: "task.ask", resourceType: "task", resourceId: task._id, spaceId: space._id, detail: { taskTitle: task.title, askedOf: person.userId, askedOfName: person.name } });
    return {
      content: `سألتَ ${person.name} في تعليق على المهمة، وأُبلغ. المهمة تنتظر ردّه، وستعود إليها في هذه المحادثة نفسها حين يرد. لا تكرر السؤال؛ أنهِ ردّك الآن بجملة تقول فيها ما تنتظره.`,
      display: keyed(msg("srv.lasting.asked", { name: person.name })),
    };
  },
});

/** «2026-12-20» or «2026-12-20 14:30» (Riyadh time) → a time. */
function parseWhen(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(s.trim());
  if (!m) throw new OneBaseError("الموعد بصيغة YYYY-MM-DD أو YYYY-MM-DD HH:MM");
  // Riyadh is UTC+3; a date alone means 09:00 there.
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), (m[4] ? Number(m[4]) : 9) - 3, m[5] ? Number(m[5]) : 0);
  if (Number.isNaN(t)) throw new OneBaseError("الموعد غير صالح");
  return t;
}

/** wait_until: the task waits for a date, or for an event in its space. */
export const waitForTool = internalMutation({
  args: {
    userId: v.id("users"),
    threadId: v.string(),
    date: v.optional(v.string()),
    hours: v.optional(v.number()),
    event: v.optional(v.object({ kind: v.string(), list: v.optional(v.string()), column: v.optional(v.string()), value: v.optional(v.string()) })),
    note: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, a): Promise<{ content: string; display: string }> => {
    const { task, space } = await ownTask(ctx, a.userId, a.threadId);
    const now = a.now ?? Date.now();
    const note = a.note?.trim().slice(0, NOTE_MAX) || undefined;
    const given = [a.date !== undefined && a.date !== "", a.hours !== undefined, !!a.event].filter(Boolean).length;
    if (given !== 1) throw new OneBaseError("حدّد شيئاً واحداً تنتظره: date أو hours أو event");
    if (a.event) {
      const kind = a.event.kind as (typeof WAIT_EVENTS)[number];
      if (!WAIT_EVENTS.includes(kind)) throw new OneBaseError(`الحدث واحد من: ${WAIT_EVENTS.join("، ")}`);
      const event: NonNullable<Waiting["event"]> = { kind };
      if (a.event.list?.trim()) {
        if (kind === "file.added") throw new OneBaseError("حدث الملف لا يخص قائمة");
        const lists = await ctx.db.query("lists").withIndex("by_space", (q) => q.eq("spaceId", space._id)).collect();
        const list = pick(lists, a.event.list, (l) => l._id, (l) => l.title, `قائمة في «${space.name}»`);
        event.listId = list._id;
        if (kind === "row.changed" && a.event.column?.trim()) {
          const col = list.columns.find((c) => c.key === a.event!.column || norm(c.name) === norm(a.event!.column!));
          if (!col) throw new OneBaseError(`لا يوجد عمود «${a.event.column}» في «${list.title}»`);
          event.column = col.key;
          if (a.event.value?.trim()) event.value = a.event.value.trim().slice(0, 200);
        }
      }
      await setWaiting(ctx, task, { kind: "event", agentUserId: a.userId, event, note, since: now });
      await writeAudit(ctx, { userId: a.userId, action: "task.wait", resourceType: "task", resourceId: task._id, spaceId: space._id, detail: { taskTitle: task.title, on: "event", event: kind, listId: event.listId ?? null } });
      return { content: "المهمة تنتظر هذا الحدث في مساحتها، وستعود إليها في هذه المحادثة نفسها حين يقع. أنهِ ردّك الآن بجملة تقول فيها ما تنتظره.", display: keyed(msg("srv.lasting.waitingEvent")) };
    }
    const until = a.hours !== undefined ? now + Math.max(0, a.hours) * 3_600_000 : parseWhen(a.date!);
    if (until <= now) throw new OneBaseError("الموعد مضى؛ اختر موعداً قادماً");
    if (until > now + MAX_WAIT_DAYS * 86_400_000) throw new OneBaseError(`لا يتجاوز الانتظار ${MAX_WAIT_DAYS} يوماً`);
    await setWaiting(ctx, task, { kind: "date", agentUserId: a.userId, until, note, since: now });
    await writeAudit(ctx, { userId: a.userId, action: "task.wait", resourceType: "task", resourceId: task._id, spaceId: space._id, detail: { taskTitle: task.title, on: "date", until } });
    const when = new Date(until).toISOString().slice(0, 16).replace("T", " ");
    return { content: `المهمة تنتظر حتى ${when} (UTC)، وستعود إليها في هذه المحادثة نفسها حينها. أنهِ ردّك الآن بجملة تقول فيها ما تنتظره.`, display: keyed(msg("srv.lasting.waitingUntil", { date: when.slice(0, 10) })) };
  },
});

// ---------------------------------------------------------------- waking

type Source = "reply" | "date" | "event";

/**
 * The task stops waiting and its agent's next turn is queued in the task's thread. When a turn of
 * the agent still runs there, it tries again shortly (resume). When the agent can't start (stopped,
 * its ceiling) it says so on the task and its responsible person is told, as for an assignment.
 */
async function wake(ctx: MutationCtx, task: Doc<"tasks">, source: Source, text: string, fromOutside: boolean) {
  const w = task.waiting;
  if (!w) return;
  await clearWaiting(ctx, task._id);
  await resumeOn(ctx, task._id, w.agentUserId, source, text, fromOutside, 0);
}

async function resumeOn(ctx: MutationCtx, taskId: Id<"tasks">, agentUserId: Id<"users">, source: Source, text: string, fromOutside: boolean, attempt: number) {
  const task = await ctx.db.get(taskId);
  if (!task || task.status === "done" || !assigneesOf(task).includes(agentUserId)) return;
  let turnId: Id<"turns"> | null;
  try {
    turnId = await startOnTask(ctx, agentUserId, task, text, { fromOutside: fromOutside || !!task.fromOutside });
  } catch (e) {
    const why = e instanceof OneBaseError ? plainError(e) : arabic(msg("srv.agentMembers.cantStart"));
    const whyMsg = (e instanceof OneBaseError ? errorMsg(e) : msg("srv.agentMembers.cantStart")) as string | Msg;
    await ctx.db.insert("taskComments", { taskId: task._id, authorId: agentUserId, body: `لم أستأنف العمل على هذه المهمة: ${why}`, createdAt: Date.now() });
    await writeAudit(ctx, { userId: agentUserId, action: "agent.skip", resourceType: "task", resourceId: task._id, spaceId: task.spaceId, detail: { source, reason: why } });
    const agent = await memberAgentOf(ctx, agentUserId);
    if (agent?.responsibleId) await notify(ctx, agent.responsibleId, { kind: "agent.skipped", title: msg("note.agentSkipped", { agent: agent.live?.name ?? msg("note.theAgent"), title: task.title }), body: whyMsg, taskId: task._id, spaceId: task.spaceId });
    return;
  }
  if (turnId === null) {
    if (attempt < RESUME_TRIES) await ctx.scheduler.runAfter(RESUME_MS, internal.lasting.resume, { taskId, agentUserId, source, text, fromOutside, attempt: attempt + 1 });
    return;
  }
  await writeAudit(ctx, { userId: agentUserId, action: "agent.wake", resourceType: "task", resourceId: task._id, spaceId: task.spaceId, detail: { source, turnId, taskTitle: task.title } });
}

/** A wake that found the agent's turn still running on the task tries again (internal). */
export const resume = internalMutation({
  args: { taskId: v.id("tasks"), agentUserId: v.id("users"), source: v.union(v.literal("reply"), v.literal("date"), v.literal("event")), text: v.string(), fromOutside: v.boolean(), attempt: v.number() },
  handler: async (ctx, a) => {
    await resumeOn(ctx, a.taskId, a.agentUserId, a.source, a.text, a.fromOutside, a.attempt);
  },
});

/**
 * A comment on a task (tasks.commentAs): the reply the agent waits for, from the person it asked or
 * its responsible person. The agent's own comment never wakes it.
 */
export async function replyArrived(ctx: MutationCtx, task: Doc<"tasks">, by: Actor, body: string) {
  const w = task.waiting;
  if (!w || w.kind !== "reply" || isAgentUser(by.user) || by.userId === w.agentUserId) return;
  const agent = await memberAgentOf(ctx, w.agentUserId);
  if (by.userId !== w.askedOf && by.userId !== agent?.responsibleId) return;
  const text = `ردّ ${nameOf(by.user)} على سؤالك في المهمة «${task.title}»:\n${body}\n\nتابع العمل على المهمة.`;
  await wake(ctx, task, "reply", text, false);
}

/** Every minute (crons.ts): tasks waiting for a date that has come. `now` lets a test move the clock. */
export const waitTick = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, { now }) => {
    const at = now ?? Date.now();
    const due = await ctx.db
      .query("tasks")
      .withIndex("by_wait_until", (q) => q.gte("waitUntil", 0).lte("waitUntil", at))
      .take(100);
    let woke = 0;
    for (const task of due) {
      const w = task.waiting;
      if (!w || w.kind !== "date") {
        await ctx.db.patch(task._id, { waitUntil: undefined });
        continue;
      }
      const when = new Date(w.until!).toISOString().slice(0, 16).replace("T", " ");
      await wake(ctx, task, "date", `حان الموعد الذي كنت تنتظره (${when} UTC) في المهمة «${task.title}»${w.note ? `: ${w.note}` : ""}.\n\nتابع العمل على المهمة.`, false);
      woke++;
    }
    return woke;
  },
});

/** An event in a space where a task waits for one (triggers.fireTriggers schedules this). */
export const eventArrived = internalMutation({
  args: { event: eventArg },
  handler: async (ctx, { event }) => {
    const ev = event as TriggerEvent;
    const rows = await ctx.db
      .query("tasks")
      .withIndex("by_space_wait", (q) => q.eq("spaceId", ev.spaceId).eq("waitOn", `event:${ev.kind}`))
      .take(50);
    let woke = 0;
    for (const task of rows) {
      const w = task.waiting;
      if (!w || w.kind !== "event" || !w.event || w.event.kind !== ev.kind) continue;
      // Its own write doesn't wake it; nor does agent-made work past the depth limit.
      if (ev.byUserId && ev.byUserId === w.agentUserId) continue;
      if ((ev.depth ?? 0) >= MAX_DEPTH) continue;
      if (!matchesFilter({ listId: w.event.listId, column: w.event.column, value: w.event.value }, ev)) continue;
      const text = `وقع الحدث الذي كنت تنتظره في المهمة «${task.title}»: ${ev.title}\n${OUTSIDE_NOTE}\n<<<\n${ev.content}\n>>>\n\nتابع العمل على المهمة.`;
      await wake(ctx, task, "event", text, true);
      woke++;
    }
    return woke;
  },
});

// ---------------------------------------------------------------- stuck work

/** The tasks a member agent has worked on (its task threads), newest first: a bounded read by index. */
async function agentTasks(ctx: Ctx, agentUserId: Id<"users">, limit = 300): Promise<Doc<"tasks">[]> {
  const metas = await ctx.db.query("threadMeta").withIndex("by_user", (q) => q.eq("userId", agentUserId)).order("desc").take(limit);
  const seen = new Set<string>();
  const out: Doc<"tasks">[] = [];
  for (const m of metas) {
    if (!m.taskId || seen.has(m.taskId)) continue;
    seen.add(m.taskId);
    const tid = ctx.db.normalizeId("tasks", m.taskId);
    const task = tid ? await ctx.db.get(tid) : null;
    if (task && assigneesOf(task).includes(agentUserId)) out.push(task);
  }
  return out;
}

/**
 * Every hour (crons.ts): a member agent's open task with no progress for `hours` (default
 * AGENT_STUCK_HOURS, 24) is flagged stuck, and its responsible person is told, once per task until
 * a turn runs on it again.
 */
export const stuckTick = internalMutation({
  args: { now: v.optional(v.number()), hours: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const now = a.now ?? Date.now();
    const hours = a.hours ?? stuckHours();
    let flagged = 0;
    for (const agent of await ctx.db.query("agents").collect()) {
      if (!agent.userId) continue;
      for (const task of await agentTasks(ctx, agent.userId)) {
        if (task.stuckAt || !isStuck(task, agent.userId, now, hours)) continue;
        await ctx.db.patch(task._id, { stuckAt: now });
        flagged++;
        await writeAudit(ctx, { userId: agent.userId, action: "task.stuck", resourceType: "task", resourceId: task._id, spaceId: task.spaceId, detail: { taskTitle: task.title, hours } });
        if (agent.responsibleId)
          await notify(ctx, agent.responsibleId, { kind: "agent.stuck", title: msg("note.agentStuck", { agent: agent.live?.name ?? msg("note.theAgent"), title: task.title }), body: msg("note.agentStuckBody", { n: hours }), taskId: task._id, spaceId: task.spaceId, dedupeKey: `stuck:${task._id}:${task.agentAt ?? task.createdAt}` });
      }
    }
    return flagged;
  },
});

// ---------------------------------------------------------------- «التشغيل»

type Counts = { allowed: number; asked: number; refused: number; failures: number; open: number; waiting: number; stuck: number; turns: number };

/** «التشغيل» in the admin console: one line per member agent for today, and the workspace's totals. Admin only. */
export const operations = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const now = Date.now();
    const day = startOfToday();
    const hours = stuckHours();
    const max = agentDailyTurns();
    const rows = [];
    const total: Counts & { agents: number; running: number } = { agents: 0, running: 0, allowed: 0, asked: 0, refused: 0, failures: 0, open: 0, waiting: 0, stuck: 0, turns: 0 };
    for (const agent of await ctx.db.query("agents").collect()) {
      if (!agent.userId) continue;
      const uid = agent.userId;
      const turns = await ctx.db.query("turns").withIndex("by_user", (q) => q.eq("userId", uid).gte("queuedAt", day)).take(1000);
      const props = await ctx.db.query("proposals").withIndex("by_user", (q) => q.eq("userId", uid).gte("createdAt", day)).take(2000);
      const tasks = (await agentTasks(ctx, uid)).filter((t) => t.status !== "done");
      const c: Counts = {
        // Ran under a delegation without asking, or waited for a person (a card on «بانتظارك»).
        allowed: props.filter((p) => p.auto).length,
        asked: props.filter((p) => !p.auto).length,
        refused: turns.reduce((n, t) => n + (t.refused ?? 0), 0),
        // A turn that failed, or an action that failed when it ran.
        failures: turns.filter((t) => t.state === "failed").length + props.filter((p) => p.state === "failed").length,
        open: tasks.length,
        waiting: tasks.filter((t) => !!t.waiting).length,
        stuck: tasks.filter((t) => isStuck(t, uid, now, hours)).length,
        turns: turns.length,
      };
      const lastTurn = await ctx.db.query("turns").withIndex("by_user", (q) => q.eq("userId", uid)).order("desc").first();
      const lastAudit = await ctx.db.query("auditLog").withIndex("by_user_at", (q) => q.eq("userId", uid)).order("desc").first();
      const lastAt = Math.max(lastTurn?.queuedAt ?? 0, lastAudit?.at ?? 0) || null;
      const responsible = agent.responsibleId ? await ctx.db.get(agent.responsibleId) : null;
      rows.push({ agentId: agent._id, userId: uid, name: agent.live?.name ?? keyed(msg("agentAct.anAgent")), running: agent.enabled, responsibleName: responsible ? responsible.name || responsible.email || keyed(msg("common.colleague")) : null, ...c, maxTurns: max, lastAt });
      total.agents++;
      if (agent.enabled) total.running++;
      for (const k of ["allowed", "asked", "refused", "failures", "open", "waiting", "stuck", "turns"] as const) total[k] += c[k];
    }
    rows.sort((x, y) => Number(y.stuck > 0) - Number(x.stuck > 0) || y.failures - x.failures || x.name.localeCompare(y.name, "ar"));
    return { rows, total, stuckHours: hours, maxTurns: max };
  },
});
