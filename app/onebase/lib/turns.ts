// Saves a question and queues its turn on the GPU work-queue (chat.send, chat.retry, "جرّب الوكيل"
// and scheduled tasks). Callers have already checked who owns the thread and which agent it may use.

import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { OneBaseError } from "onebase/values";
import { levelOf, startOfToday, usedToday } from "./levels";

/** plans/21: how many turns a member agent may start in a day (AGENT_DAILY_TURNS overrides). */
export const agentDailyTurns = () => {
  const n = Number(process.env.AGENT_DAILY_TURNS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 40;
};

/** Every turn a member agent started today, whatever started it. */
export async function agentTurnsToday(ctx: MutationCtx | QueryCtx, userId: Id<"users">): Promise<number> {
  return (await ctx.db.query("turns").withIndex("by_user", (q) => q.eq("userId", userId).gte("queuedAt", startOfToday())).collect()).length;
}

export async function queueTurn(
  ctx: MutationCtx,
  t: {
    threadId: string;
    userId: Id<"users">;
    text: string;
    agentId?: string | null;
    agentVersion?: number;
    mentions?: { kind: "file" | "space"; id: string }[];
    scheduleId?: string;
    /** Answer the last question from this executed proposal's output (no tools, no retrieval). */
    afterProposal?: Id<"proposals">;
    /** false = re-answer the last question (retry): no new user message. */
    saveUser?: boolean;
    /** Scheduled runs aren't the user typing: no per-user rate limit. */
    skipLimit?: boolean;
    /** "/name": the asker's own skill (checked by the caller). */
    skillId?: Id<"skills">;
    /** Thinking level from the composer: auto (decided per question), fast, deep. */
    effort?: "auto" | "fast" | "deep";
    /** plans/16: a colleague's team message handed to the assistant. */
    handoffOf?: string;
    /** A retry: the question it answers again (saveUser false). */
    userMessageId?: string;
    /** plans/21 §3: started from outside content (an event, an incoming call). */
    fromOutside?: boolean;
  },
): Promise<Id<"turns">> {
  // plans/21: a member agent. Its own checks replace a person's: it must be running (the stop
  // switch), and it has a daily ceiling on turns so a loop can't run away. The per-minute limiter
  // and the daily question limit are a person's typing limits and don't apply.
  const asAgent = (await ctx.db.get(t.userId))?.kind === "agent";
  if (asAgent) {
    const agent = await ctx.db.query("agents").withIndex("by_user", (q) => q.eq("userId", t.userId)).first();
    if (!agent?.enabled) throw new OneBaseError("الوكيل متوقف");
    if ((await agentTurnsToday(ctx, t.userId)) >= agentDailyTurns()) throw new OneBaseError(`بلغ الوكيل حدّه اليومي (${agentDailyTurns()} تشغيلاً). يعمل من جديد غداً.`);
  }
  if (!t.skipLimit && !asAgent) {
    const { ok, retryAfter } = await ctx.components.limiter.limit({ name: "chatTurn", key: t.userId });
    if (!ok) throw new OneBaseError(`أرسلت أسئلة كثيرة في وقت قصير. حاول بعد ${Math.ceil((retryAfter ?? 1000) / 1000)} ثانية.`);
  }
  // The employee's level (plans/08 §D): questions per day. Scheduled runs and «نفّذ» follow-ups don't count.
  if (!t.skipLimit && !t.afterProposal && !asAgent) {
    const level = await levelOf(ctx, t.userId);
    if (level.dailyQuestions > 0 && (await usedToday(ctx, t.userId)) >= level.dailyQuestions)
      throw new OneBaseError(`بلغت حدّ اليوم في مستوى «${level.name}» (${level.dailyQuestions} سؤالاً). يتجدد الحد غداً، أو اطلب من مدير مساحة العمل رفعه.`);
  }
  const userMessageId = t.saveUser !== false ? await ctx.components.chat.saveMessage({ threadId: t.threadId, role: "user", text: t.text }) : t.userMessageId;
  const turnId = await ctx.db.insert("turns", {
    threadId: t.threadId,
    userId: t.userId,
    state: "queued",
    queuedAt: Date.now(),
    agentId: t.agentId ?? undefined,
    agentVersion: t.agentVersion,
    mentions: t.mentions,
    scheduleId: t.scheduleId,
    afterProposal: t.afterProposal,
    skillId: t.skillId,
    effort: t.effort,
    userMessageId,
    ...(t.handoffOf ? { handoffOf: t.handoffOf } : {}),
    ...(asAgent ? { asAgent: true } : {}),
    // TODO(plans/21 §2): the delegation branch reads this to ask before anything that can't be undone.
    ...(t.fromOutside ? { fromOutside: true } : {}),
  });
  await ctx.components.gpu.enqueueAction({ fn: internal.chat.runTurn, args: { turnId }, onComplete: internal.chat.turnDone, context: { turnId } });
  return turnId;
}
