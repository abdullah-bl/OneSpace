// Delegation («التفويض», plans/21 §2 and step 4): the admin's rules for what a member agent may do
// without asking. The decision itself is pure (lib/delegationRules.ts); this file loads the rules and
// the facts of a call, counts ceilings, and is the only place rules are written.
//
// - Only the workspace admin writes a rule (requireAdmin). An agent can't sign in, is never an admin,
//   and no tool writes a rule, so an agent can never reach these mutations.
//   [decide] plans/21: may a space manager delegate inside their own space (not connectors, not
//   tier 3)? Built admin-only for now.
// - chat.ts asks `decide` after tiers.resolveWithTarget, so a rule only ever narrows or widens
//   between ask and allow inside what the agent's role, the connector's permission and the
//   sensitive-space rule already let through. allow runs on the auto path, ask is a proposal for the
//   responsible person or the target space's manager, block goes back to the model as refused.
// - A run under a rule is claimed in one mutation (`claim`): the rule is read again, the agent must
//   still be running (the stop switch), and the day's runs, the rows and the field's maximum are
//   checked and counted there, so two runs can't both take the last slot.

import { OneBaseError, v } from "onebase/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { isSharedThread, requireActive, requireAdmin } from "./access";
import { loadAgent } from "./agents";
import { memberAgentOf } from "./agentMembers";
import { writeAudit } from "./audit";
import { lookupTool, toolsOf } from "./dataSources";
import { startOfToday } from "./lib/levels";
import { decide as decideRule, normalizeRule, overLimit, stepsOf, type Call, type Rule, type Where } from "./lib/delegationRules";
import { autoRunEnabled } from "./tiers";
import { callOf } from "./tools/connect";
import { keyed, msg } from "./lib/say";

type Ctx = QueryCtx | MutationCtx;

/** What a card and the audit keep of the rule that let an action run (as it read then). */
export type RuleSnapshot = { id: string; action: string; things: string[]; spaces: string[]; connector?: string; allSpaces: boolean };

const asRule = (d: Doc<"delegations">): Rule => ({ _id: d._id, action: d.action, where: d.where as Where, mode: d.mode, ...(d.limit ? { limit: d.limit } : {}), at: d.at });

async function rulesOf(ctx: Ctx, agentUserId: Id<"users">) {
  return await ctx.db.query("delegations").withIndex("by_agent", (q) => q.eq("agentUserId", agentUserId)).collect();
}

export async function snapshotOf(ctx: Ctx, d: Doc<"delegations">): Promise<RuleSnapshot> {
  if (d.where.kind === "connector") {
    const c = await ctx.db.get(d.where.connectorId);
    return { id: d._id, action: d.action, things: [], spaces: [], connector: c?.name ?? "", allSpaces: false };
  }
  const spaces: string[] = [];
  for (const sid of d.where.spaceIds ?? []) {
    const sp = await ctx.db.get(sid);
    if (sp) spaces.push(sp.name);
  }
  return { id: d._id, action: d.action, things: d.where.things ?? [], spaces, allSpaces: !(d.where.spaceIds ?? []).length };
}

const ACTION_AR: Record<string, string> = { "*": "كل الإجراءات", create: "الإنشاء", edit: "التعديل", delete: "الحذف", share: "المشاركة والنشر", run: "تشغيل التحليل", message: "مراسلة الزملاء" };
const THING_AR: Record<string, string> = { output: "المخرجات", list: "القوائم", task: "المهام", memory: "الذاكرة", skill: "المهارات", message: "الرسائل", official: "المستندات الرسمية", public: "النشر العام", record: "السجلات" };

/** The rule in a short Arabic line, for the audit log (screens render the snapshot with t()). */
export function ruleText(s: RuleSnapshot): string {
  if (s.connector !== undefined) return `تفويض: ${s.action === "tool:*" ? "كل أدوات" : `«${s.action.slice(5)}» في`} الموصّل «${s.connector}»`;
  const what = s.things.length ? s.things.map((t) => THING_AR[t] ?? t).join("، ") : "ما يمكن التراجع عنه";
  const where = s.allSpaces ? "في مساحاته" : `في ${s.spaces.map((x) => `«${x}»`).join("، ")}`;
  return `تفويض: ${ACTION_AR[s.action] ?? s.action} — ${what} ${where}`;
}

// ---------------------------------------------------------------- the check (chat.ts)

export type Verdict =
  | { mode: "allow"; ruleId: string; rule: RuleSnapshot }
  | { mode: "ask"; why: "none" | "broad" | "rule" | "connector" | "outside" }
  | { mode: "block"; reason: string };

/**
 * A member agent's write, after tiers.resolve let it through with this tier and target: allow, ask
 * or block, by its rules. Any doubt (a tool outside the vocabulary, a connector that can't be looked
 * up) asks.
 */
export const decide = internalQuery({
  args: { agentUserId: v.id("users"), tool: v.string(), args: v.any(), tier: v.number(), target: v.union(v.string(), v.null()), threadId: v.optional(v.string()), fromOutside: v.boolean() },
  handler: async (ctx, a): Promise<Verdict> => {
    const agent = await memberAgentOf(ctx, a.agentUserId);
    if (!agent) return { mode: "ask", why: "none" };
    const rows = await rulesOf(ctx, a.agentUserId);
    if (!rows.length) return { mode: "ask", why: "none" };
    let call: Call | null = null;
    if (a.tool === "connect") {
      const c = callOf(a.args ?? {});
      const meta = a.threadId ? await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", a.threadId!)).unique() : null;
      const l = await lookupTool(ctx, a.agentUserId, c.connector, c.tool, meta && isSharedThread(meta) ? meta.spaceId : undefined);
      if (!("error" in l)) call = { kind: "connector", connectorId: l.d._id, tool: l.tool.name, group: l.tool.group, undo: l.tool.undo, permission: l.mode };
    } else {
      const steps = stepsOf(a.tool, a.args);
      const tid = a.target ? ctx.db.normalizeId("spaces", a.target) : null;
      const space = tid ? await ctx.db.get(tid) : null;
      if (steps) call = { kind: "space", steps, target: space?._id ?? null, sensitive: !!space?.sensitive, tier: (a.tier === 3 ? 3 : a.tier === 1 ? 1 : 2) as 1 | 2 | 3 };
    }
    const d = decideRule(rows.map(asRule), call, { fromOutside: a.fromOutside, outsideAsks: agent.outsideAsks !== false });
    if (d.mode === "block") return { mode: "block", reason: "مدير النظام حظر هذا الإجراء على هذا الوكيل" };
    if (d.mode === "ask") return { mode: "ask", why: d.why };
    const row = rows.find((r) => r._id === d.rule._id)!;
    return { mode: "allow", ruleId: row._id, rule: await snapshotOf(ctx, row) };
  },
});

/** Where one write goes once tiers.resolve let it through: it runs now, waits for a card, or is refused. */
export type Route =
  | { kind: "auto"; delegated?: { ruleId: string; rule: RuleSnapshot } }
  | { kind: "proposal"; askWhy?: "outside" }
  | { kind: "refused"; reason: string };

/**
 * The one routing of a write, for a direct call (chat.ts) and a made tool's call through the bridge
 * (madeTools.ts) alike. A person: tier 1 runs now, anything else is a card. A member agent: by its
 * delegation (`decide`), narrowed by a turn that started from outside content. An allowed run is
 * then claimed (`claim`) before it runs, which may still turn it into a card.
 */
export async function routeWrite(
  ctx: ActionCtx,
  a: { asAgent: boolean; userId: Id<"users">; tool: string; args: unknown; tier: number; target: string | null; threadId?: string; fromOutside: boolean },
): Promise<Route> {
  if (!a.asAgent) return a.tier === 1 && autoRunEnabled() ? { kind: "auto" } : { kind: "proposal" };
  const verdict: Verdict = await ctx.runQuery(internal.delegations.decide, { agentUserId: a.userId, tool: a.tool, args: a.args, tier: a.tier, target: a.target, threadId: a.threadId, fromOutside: a.fromOutside });
  if (verdict.mode === "block") return { kind: "refused", reason: verdict.reason };
  if (verdict.mode === "allow" && autoRunEnabled()) return { kind: "auto", delegated: { ruleId: verdict.ruleId, rule: verdict.rule } };
  return { kind: "proposal", ...(verdict.mode === "ask" && verdict.why === "outside" ? { askWhy: "outside" as const } : {}) };
}

/**
 * Takes one run under a rule, or says why it asks instead. Everything is checked again here, in the
 * one transaction that counts: the rule still allows, the agent still runs, and the ceilings.
 */
export const claim = internalMutation({
  args: { ruleId: v.string(), agentUserId: v.id("users"), tool: v.string(), args: v.any() },
  handler: async (ctx, a): Promise<{ useId: Id<"delegationUses">; rowCeiling?: number } | { ask: string } | { refused: string }> => {
    const id = ctx.db.normalizeId("delegations", a.ruleId);
    const rule = id ? await ctx.db.get(id) : null;
    if (!rule || rule.mode !== "allow" || rule.agentUserId !== a.agentUserId) return { ask: "تغيّر التفويض منذ الطلب" };
    const agent = await memberAgentOf(ctx, a.agentUserId);
    if (!agent?.enabled) return { refused: "الوكيل متوقف" };
    const over = overLimit(rule.limit, a.tool, a.args);
    if (over) return { ask: over };
    const day = startOfToday();
    if (rule.limit?.perDay !== undefined) {
      const used = (await ctx.db.query("delegationUses").withIndex("by_rule_day", (q) => q.eq("ruleId", rule._id).eq("day", day)).collect()).filter((u) => !u.released).length;
      if (used >= rule.limit.perDay) return { ask: `بلغ التفويض حدّه اليومي (${rule.limit.perDay})` };
    }
    const useId = await ctx.db.insert("delegationUses", { ruleId: rule._id, day, at: Date.now() });
    return { useId, ...(rule.limit?.rowsPerRun !== undefined ? { rowCeiling: rule.limit.rowsPerRun } : {}) };
  },
});

/** A claimed run that failed (nothing changed): its slot goes back. */
export const release = internalMutation({
  args: { useId: v.id("delegationUses") },
  handler: async (ctx, { useId }) => {
    const u = await ctx.db.get(useId);
    if (u && !u.released) await ctx.db.patch(useId, { released: true });
  },
});

// ---------------------------------------------------------------- the admin's rules

async function memberAgent(ctx: Ctx, agentId: string) {
  const agent = await loadAgent(ctx, agentId);
  if (!agent.userId) throw new OneBaseError(keyed(msg("connectorAuth.notAgent")));
  return agent as Doc<"agents"> & { userId: Id<"users"> };
}

/** The agent's rules: the admin (who edits them) and its responsible person (who reads them). Others: null. */
export const list = query({
  args: { agentId: v.string() },
  handler: async (ctx, { agentId }) => {
    const me = await requireActive(ctx);
    const agent = await memberAgent(ctx, agentId);
    if (me.role !== "admin" && agent.responsibleId !== me.userId) return null;
    const day = startOfToday();
    const rules = [];
    for (const d of (await rulesOf(ctx, agent.userId)).sort((x, y) => x.at - y.at)) {
      const used = (await ctx.db.query("delegationUses").withIndex("by_rule_day", (q) => q.eq("ruleId", d._id).eq("day", day)).collect()).filter((u) => !u.released).length;
      const by = await ctx.db.get(d.grantedBy);
      rules.push({ _id: d._id, action: d.action, where: d.where, mode: d.mode, limit: d.limit ?? null, at: d.at, grantedBy: by?.name || by?.email || "", usedToday: used, snapshot: await snapshotOf(ctx, d) });
    }
    return { canEdit: me.role === "admin", outsideAsks: agent.outsideAsks !== false, rules };
  },
});

/** What a rule can name (the admin's editor): the shared spaces, and the connectors with their tools. */
export const options = query({
  args: { agentId: v.string() },
  handler: async (ctx, { agentId }) => {
    await requireAdmin(ctx);
    const agent = await memberAgent(ctx, agentId);
    const roles = new Map((await ctx.db.query("spaceMembers").withIndex("by_user", (q) => q.eq("userId", agent.userId)).collect()).map((m) => [m.spaceId as string, m.role]));
    const spaces = (await ctx.db.query("spaces").collect())
      .filter((s) => s.kind === "shared")
      .map((s) => ({ _id: s._id, name: s.name, sensitive: s.sensitive, role: roles.get(s._id) ?? null }))
      .sort((x, y) => Number(!!y.role) - Number(!!x.role) || x.name.localeCompare(y.name, "ar"));
    const connectors = (await ctx.db.query("dataSources").collect()).map((d) => ({
      _id: d._id,
      name: d.name,
      enabled: d.enabled,
      tools: toolsOf(d)
        .filter((t) => t.group !== "read")
        .map((t) => ({ name: t.name, title: t.title, group: t.group, undo: t.undo, permission: t.review ? ("block" as const) : t.permission })),
    }));
    return { spaces, connectors };
  },
});

const whereV = v.union(
  v.object({ kind: v.literal("spaces"), spaceIds: v.optional(v.array(v.string())), things: v.optional(v.array(v.string())) }),
  v.object({ kind: v.literal("connector"), connectorId: v.string() }),
);
const limitV = v.optional(v.object({ perDay: v.optional(v.number()), rowsPerRun: v.optional(v.number()), field: v.optional(v.string()), max: v.optional(v.number()) }));

/** Adds a rule, or changes one (ruleId). Admin only. */
export const save = mutation({
  args: { agentId: v.string(), ruleId: v.optional(v.string()), action: v.string(), where: whereV, mode: v.string(), limit: limitV },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    const agent = await memberAgent(ctx, a.agentId);
    let r;
    try {
      r = normalizeRule({ action: a.action, where: a.where as Where, mode: a.mode, ...(a.limit ? { limit: a.limit } : {}) });
    } catch (e) {
      throw new OneBaseError(e instanceof Error ? e.message : keyed(msg("srv.delegations.badRule")));
    }
    let where: Doc<"delegations">["where"];
    if (r.where.kind === "connector") {
      const cid = ctx.db.normalizeId("dataSources", r.where.connectorId);
      if (!cid || !(await ctx.db.get(cid))) throw new OneBaseError(keyed(msg("srv.delegations.noConnector")));
      where = { kind: "connector", connectorId: cid };
    } else {
      const spaceIds: Id<"spaces">[] = [];
      for (const raw of r.where.spaceIds ?? []) {
        const sid = ctx.db.normalizeId("spaces", raw);
        const sp = sid ? await ctx.db.get(sid) : null;
        if (!sp || sp.kind !== "shared") throw new OneBaseError(keyed(msg("srv.delegations.noSpace")));
        spaceIds.push(sp._id);
      }
      where = { kind: "spaces", spaceIds, things: r.where.things ?? [] };
    }
    const row = { agentUserId: agent.userId, action: r.action, where, mode: r.mode, limit: r.limit, grantedBy: me.userId, at: Date.now() };
    let id: Id<"delegations">;
    if (a.ruleId) {
      const rid = ctx.db.normalizeId("delegations", a.ruleId);
      const old = rid ? await ctx.db.get(rid) : null;
      if (!old || old.agentUserId !== agent.userId) throw new OneBaseError(keyed(msg("srv.delegations.noRule")));
      await ctx.db.replace(old._id, row);
      id = old._id;
    } else id = await ctx.db.insert("delegations", row);
    const snap = await snapshotOf(ctx, (await ctx.db.get(id))!);
    await writeAudit(ctx, { userId: me.userId, action: "delegation.save", resourceType: "agent", resourceId: agent._id, detail: { rule: id, mode: r.mode, ruleText: ruleText(snap), agentUserId: agent.userId, ...(r.limit?.perDay !== undefined ? { perDay: r.limit.perDay } : {}), ...(r.limit?.rowsPerRun !== undefined ? { rowsPerRun: r.limit.rowsPerRun } : {}), ...(r.limit?.field ? { field: r.limit.field, max: r.limit.max ?? null } : {}) } });
    return id;
  },
});

/** Removes a rule (what it covered asks again). Admin only. */
export const remove = mutation({
  args: { ruleId: v.string() },
  handler: async (ctx, { ruleId }) => {
    const me = await requireAdmin(ctx);
    const id = ctx.db.normalizeId("delegations", ruleId);
    const row = id ? await ctx.db.get(id) : null;
    if (!row) throw new OneBaseError(keyed(msg("srv.delegations.noRule")));
    const snap = await snapshotOf(ctx, row);
    await ctx.db.delete(row._id);
    await writeAudit(ctx, { userId: me.userId, action: "delegation.remove", resourceType: "delegation", resourceId: row._id, detail: { mode: row.mode, ruleText: ruleText(snap), agentUserId: row.agentUserId } });
  },
});

/** Whether a turn started from outside content asks for anything without «تراجع» (default on). Admin only. */
export const setOutsideAsks = mutation({
  args: { agentId: v.string(), on: v.boolean() },
  handler: async (ctx, { agentId, on }) => {
    const me = await requireAdmin(ctx);
    const agent = await memberAgent(ctx, agentId);
    await ctx.db.patch(agent._id, { outsideAsks: on, updatedAt: Date.now() });
    await writeAudit(ctx, { userId: me.userId, action: "delegation.outside", resourceType: "agent", resourceId: agent._id, detail: { on } });
  },
});
