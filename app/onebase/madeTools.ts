// Tools the agent makes (plans/21 §6): a script kept in a skill, declared as a tool, run in the
// sandbox, and able to call OneSpace through the bridge.
//
// The sandbox still has no network. sandbox-runner carries each call the script makes
// (onespace.connect / read / write, image/helpers.py) to POST /sandbox/bridge with the run's
// one-run token. Here every call is mapped onto the tool a person or agent would call directly
// (connect, read_list, read_file, update_list, create_artifact) and goes through the SAME checks, as
// the same user: the tool must be one this turn may call, its arguments its schema, a connector tool
// its permission (classify), and a write tiers.resolve with what the run read so far (a sensitive
// space's data stays in it). A read runs; a tier-1 write by a person runs at once with «تراجع»;
// anything that would need «نفّذ» (and every write of a member agent: delegation isn't built yet)
// does not run in the script: it is recorded and shown as a card after the run. Every call is audited.
// The token is good only while the run is open and before its time limit (rule 4: a made tool can do
// nothing its runner can't; its declaration grants nothing).

import { OneBaseError, v } from "onebase/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, query } from "./_generated/server";
import { actorFor, assertCan, Denied, requireActive } from "./access";
import { writeAudit } from "./audit";
import { resolveMemberAgent } from "./agentMembers";
import { chatSpace, madeToolsIn, usableSkills, type SkillFile, type ToolDecl } from "./skills";
import { routeWrite } from "./delegations";
import type { Resolution } from "./tiers";
import { getTool } from "./tools/index";
import type { AppTool, ToolContext } from "./tools/types";
import { checkToolArgs } from "./tools/validate";
import { cliCall, CLI_OPS } from "./onespaceCli";

/** Per run: calls through the bridge, writes waiting for approval, writes run at once. */
export const BRIDGE_MAX = { calls: 200, pending: 10, autoRuns: 20 };

// ---------------------------------------------------------------- finding a made tool

/** The made tool `name` ("tool", or "skill/tool") this chat may run: the chat's space's first, then mine. */
export const forRun = internalQuery({
  args: { userId: v.id("users"), name: v.string(), threadId: v.optional(v.string()), scopeSpaceIds: v.array(v.string()) },
  handler: async (ctx, { userId, name, threadId, scopeSpaceIds }) => {
    const { own, shared } = await usableSkills(ctx, userId, await chatSpace(ctx, userId, threadId, scopeSpaceIds));
    const raw = name.trim().replace(/^\//, "");
    const [skillName, toolName] = raw.includes("/") ? (raw.split("/", 2) as [string, string]) : [null, raw];
    // plans/20: run("skills/<name>/<script>.py"): a skill's plain script runs the same way, with the
    // bridge, its arguments {inputs: [paths]} (it reads them with onespace.read(path)).
    if (skillName && toolName.endsWith(".py")) {
      const skill = [...shared, ...own].find((x) => x.name === skillName);
      const file = ((skill?.files ?? []) as SkillFile[]).find((f) => f.name === toolName && f.kind === "script");
      if (!skill || !file) return { error: `لا يوجد سكربت ${toolName} في /${skillName}` };
      const decl = file.tool ?? { name: toolName.replace(/\.py$/, "").replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "script", description: "", parameters: { type: "object" }, uses: { connectors: [], data: [] } };
      return { skillId: skill._id as string, skillName: skill.name, version: skill.version ?? 1, tool: decl, code: file.content };
    }
    const all = [...madeToolsIn(shared), ...madeToolsIn(own)];
    const hit = all.find((m) => m.file.tool.name === toolName && (!skillName || m.skill.name === skillName));
    if (!hit) return { error: `لا توجد أداة باسم ${raw} في هذه المحادثة${all.length ? ` (المتاح: ${[...new Set(all.map((m) => m.file.tool.name))].slice(0, 20).join("، ")})` : ""}` };
    return { skillId: hit.skill._id as string, skillName: hit.skill.name, version: hit.skill.version ?? 1, tool: hit.file.tool, code: hit.file.content };
  },
});

// ---------------------------------------------------------------- a run and its token

const runCtxV = v.object({
  scopeSpaceIds: v.array(v.string()),
  allowedTools: v.array(v.string()),
  asAgent: v.boolean(),
      fromOutside: v.optional(v.boolean()),
  agentId: v.optional(v.string()),
  sharedSpaceId: v.optional(v.string()),
  read: v.object({ spaceIds: v.array(v.string()), fileIds: v.array(v.string()) }),
});

export const begin = internalMutation({
  args: {
    userId: v.id("users"),
    skillId: v.string(),
    tool: v.string(),
    version: v.number(),
    codeHash: v.string(),
    threadId: v.optional(v.string()),
    tokenHash: v.string(),
    expiresAt: v.number(),
    ctx: runCtxV,
  },
  handler: async (ctx, a) => {
    const skillId = ctx.db.normalizeId("skills", a.skillId);
    const skill = skillId ? await ctx.db.get(skillId) : null;
    if (!skill) throw new OneBaseError("الأداة غير موجودة");
    const runId = await ctx.db.insert("toolRuns", {
      userId: a.userId,
      skillId: skill._id,
      skillName: skill.name,
      tool: a.tool,
      version: a.version,
      codeHash: a.codeHash,
      ...(a.threadId ? { threadId: a.threadId } : {}),
      state: "open",
      tokenHash: a.tokenHash,
      expiresAt: a.expiresAt,
      ctx: a.ctx,
      calls: [],
      pending: [],
      autoRuns: [],
      startedAt: Date.now(),
    });
    await ctx.db.patch(skill._id, { uses: skill.uses + 1 });
    return runId as string;
  },
});

/**
 * plans/24 steps 3–4: one `bash` command's bridge (lib/commandBridge.ts opens it). The same run
 * as a made tool's, with no skill: the command's own token, the turn's tools and scope, and the session
 * and file scope `onespace search` / `get` need. A script the command runs (a made tool too) calls
 * through this token, so it can do nothing the person or agent can't (rule 4).
 */
export const beginCommand = internalMutation({
  args: {
    userId: v.id("users"),
    commandHash: v.string(),
    threadId: v.optional(v.string()),
    tokenHash: v.string(),
    expiresAt: v.number(),
    ctx: runCtxV,
    command: v.object({ sessionKey: v.string(), fileIds: v.optional(v.array(v.string())), memory: v.optional(v.boolean()), chosenSpaceIds: v.optional(v.array(v.string())) }),
  },
  handler: async (ctx, a) => {
    const runId = await ctx.db.insert("toolRuns", {
      userId: a.userId,
      skillName: "onespace",
      tool: "command",
      version: 0,
      codeHash: a.commandHash,
      ...(a.threadId ? { threadId: a.threadId } : {}),
      state: "open",
      tokenHash: a.tokenHash,
      expiresAt: a.expiresAt,
      ctx: a.ctx,
      command: a.command,
      calls: [],
      pending: [],
      autoRuns: [],
      startedAt: Date.now(),
    });
    return runId as string;
  },
});

/** The run behind a bridge token, if it may still call: open, in time, under the call limit, its user still active. */
export const useToken = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const run = await ctx.db.query("toolRuns").withIndex("by_token", (q) => q.eq("tokenHash", tokenHash)).first();
    if (!run || run.state !== "open" || Date.now() > run.expiresAt) return { error: "انتهى هذا التشغيل" };
    if (run.calls.length >= BRIDGE_MAX.calls) return { error: `بلغ التشغيل حدّ الاستدعاءات (${BRIDGE_MAX.calls})` };
    // Stopping an agent or disabling a person stops their running tool at once (rule 7).
    if (run.ctx.asAgent ? "error" in (await resolveMemberAgent(ctx, run.userId)) : !(await actorFor(ctx, run.userId))) return { error: "لم يعد من شغّل الأداة قادراً على العمل" };
    return { run: { _id: run._id as string, userId: run.userId, threadId: run.threadId, ctx: run.ctx, pending: run.pending.length, autoRuns: run.autoRuns.length, label: `${run.skillName}/${run.tool}`, version: run.version, ...(run.command ? { command: run.command } : {}), fetched: run.fetched ?? 0 } };
  },
});

const outcomeV = v.union(v.literal("ran"), v.literal("refused"), v.literal("needs_approval"), v.literal("error"));

/** One call, as decided: kept on the run (what it read counts for its later writes) and audited. */
export const record = internalMutation({
  args: {
    runId: v.id("toolRuns"),
    op: v.string(),
    tool: v.string(),
    outcome: outcomeV,
    detail: v.optional(v.string()),
    read: v.optional(v.array(v.string())),
    pending: v.optional(v.object({ tool: v.string(), label: v.string(), args: v.any(), tier: v.number(), approvalSpaceId: v.optional(v.string()) })),
    autoRun: v.optional(v.any()),
    /** Bytes `onespace get` served in this call. */
    fetched: v.optional(v.number()),
    /** False: counted but not audited (the later pieces of one `onespace get`; the first is). */
    audit: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const run = await ctx.db.get(a.runId);
    if (!run) return;
    const read = a.read?.length ? { ...run.ctx.read, spaceIds: [...new Set([...run.ctx.read.spaceIds, ...a.read])] } : run.ctx.read;
    await ctx.db.patch(run._id, {
      calls: [...run.calls, { op: a.op, tool: a.tool, outcome: a.outcome, ...(a.detail ? { detail: a.detail.slice(0, 300) } : {}), at: Date.now() }],
      ctx: { ...run.ctx, read },
      ...(a.pending ? { pending: [...run.pending, a.pending] } : {}),
      ...(a.autoRun ? { autoRuns: [...run.autoRuns, a.autoRun] } : {}),
      ...(a.fetched ? { fetched: (run.fetched ?? 0) + a.fetched } : {}),
    });
    if (a.audit === false) return;
    await writeAudit(ctx, {
      userId: run.userId,
      action: "tool.call",
      resourceType: "toolRun",
      resourceId: run._id,
      detail: { tool: `${run.skillName}/${run.tool}`, version: run.version, op: a.op, call: a.tool, outcome: a.outcome, ...(a.detail ? { reason: a.detail.slice(0, 200) } : {}) },
    });
  },
});

/** The run is over: its token stops working now; what it asked for comes back to the turn. */
export const finish = internalMutation({
  args: { runId: v.id("toolRuns"), ok: v.boolean(), error: v.optional(v.string()) },
  handler: async (ctx, { runId, ok, error }) => {
    const run = await ctx.db.get(runId);
    if (!run) return null;
    await ctx.db.patch(run._id, { state: ok ? "done" : "failed", finishedAt: Date.now(), ok, ...(error ? { error: error.slice(0, 500) } : {}), tokenHash: `closed:${run._id}` });
    // A shell command's bridge: its calls are audited one by one (tool.call); the command is `bash`'s.
    if (run.command || !run.skillId) return { calls: run.calls, pending: run.pending, autoRuns: run.autoRuns, read: run.ctx.read.spaceIds };
    await writeAudit(ctx, {
      userId: run.userId,
      action: "tool.run",
      resourceType: "skill",
      resourceId: run.skillId,
      detail: { tool: `${run.skillName}/${run.tool}`, version: run.version, ok, calls: run.calls.length, refused: run.calls.filter((c) => c.outcome === "refused").length, pending: run.pending.length, ...(run.ctx.asAgent ? { agent: true } : {}) },
    });
    return { calls: run.calls, pending: run.pending, autoRuns: run.autoRuns, read: run.ctx.read.spaceIds };
  },
});

// ---------------------------------------------------------------- the bridge

type Call = { tool: string; args: Record<string, unknown> } | { error: string };

/** What the script asked for, as the tool a person would call directly. Anything else is refused. */
export function toToolCall(body: any): Call {
  const b = body && typeof body === "object" ? body : {};
  const obj = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
  const id = b.id === undefined || b.id === null ? undefined : String(b.id);
  // plans/20: a path from the workspace tree, through the general tools (lowered like a direct call).
  if (typeof b.path === "string" && b.path) {
    const path = b.path.slice(0, 500);
    if (b.op === "read") return { tool: "read", args: { path, ...(obj(b.options).pages !== undefined ? { pages: String(obj(b.options).pages) } : {}), ...(obj(b.options).lines !== undefined ? { lines: String(obj(b.options).lines) } : {}) } };
    if (b.op === "write") return { tool: "write", args: { path, content: String(obj(b.data).content ?? ""), ...(obj(b.data).append ? { append: true } : {}) } };
    if (b.op === "edit") return { tool: "edit", args: { path, find: String(b.find ?? ""), replace: String(b.replace ?? ""), ...(b.all ? { all: true } : {}) } };
  }
  switch (b.op) {
    case "connect":
      return { tool: "connect", args: { connector: String(b.connector ?? ""), tool: String(b.tool ?? ""), arguments: obj(b.arguments) } };
    case "read":
      if (b.kind === "list") return { tool: "read_list", args: { ...(id ? { listId: id } : {}), ...(obj(b.options).title ? { title: String(obj(b.options).title) } : {}) } };
      if (b.kind === "file") return { tool: "read_file", args: { fileId: id ?? "", ...(obj(b.options).pages !== undefined ? { pages: String(obj(b.options).pages) } : {}) } };
      return { error: `لا يُقرأ «${String(b.kind)}»: المتاح list و file` };
    case "write": {
      const d = obj(b.data);
      if (b.kind === "list") {
        const pick = ["add", "update", "remove", "addColumns"].filter((k) => d[k] !== undefined);
        return { tool: "update_list", args: { listId: id ?? "", ...Object.fromEntries(pick.map((k) => [k, d[k]])) } };
      }
      if (b.kind === "output") {
        const kind = String(d.kind ?? "markdown");
        return { tool: "create_artifact", args: { title: String(d.title ?? ""), kind, ...(d.content !== undefined ? { content: d.content } : {}), ...(d.table !== undefined ? { table: d.table } : {}), ...(d.spaceId ? { spaceId: String(d.spaceId) } : {}) } };
      }
      return { error: `لا يُكتب «${String(b.kind)}»: المتاح list و output` };
    }
    default:
      return { error: "استدعاء غير معروف: المتاح connect و read و write و edit" };
  }
}

type Reply = { status: "ok"; data: unknown } | { status: "refused"; reason: string } | { status: "needs_approval"; label: string; message: string } | { status: "error"; error: string };

export const bridgeCall = internalAction({
  args: { tokenHash: v.string(), body: v.any() },
  handler: async (ctx, { tokenHash, body }): Promise<Reply> => {
    const u = await ctx.runMutation(internal.madeTools.useToken, { tokenHash });
    if ("error" in u) return { status: "error", error: u.error! };
    const run = u.run!;
    const runId = run._id as Id<"toolRuns">;
    const op = String(body?.op ?? "?").slice(0, 20);
    const call = toToolCall(body);
    const note = async (tool: string, outcome: "ran" | "refused" | "needs_approval" | "error", extra: { detail?: string; read?: string[]; pending?: any; autoRun?: any; fetched?: number; audit?: boolean } = {}) =>
      ctx.runMutation(internal.madeTools.record, { runId, op, tool, outcome, ...extra });
    const refuse = async (tool: string, reason: string): Promise<Reply> => {
      await note(tool, "refused", { detail: reason });
      return { status: "refused", reason };
    };
    // plans/24 step 4: what only the onespace command asks (search, the connector list, get).
    if (CLI_OPS.has(op)) return await cliCall(ctx, run, op, body, { note, refuse });
    if ("error" in call) return await refuse(op, call.error);
    let tool = getTool(call.tool) as AppTool;
    // A made tool can do nothing its runner can't (rule 4): only a tool this turn may call.
    if (!tool || !run.ctx.allowedTools.includes(call.tool)) return await refuse(call.tool, `الأداة ${call.tool} غير متاحة لمن يشغّل هذه الأداة`);
    const check = checkToolArgs(tool, call.args);
    if (check.problems.length) return await refuse(call.tool, check.problems.slice(0, 3).join("؛ "));
    let args = check.args;
    const tctx: ToolContext = {
      ctx,
      userId: run.userId,
      scopeSpaceIds: run.ctx.scopeSpaceIds as Id<"spaces">[],
      threadId: run.threadId,
      agentId: run.ctx.agentId,
      ...(run.ctx.sharedSpaceId ? { sharedSpaceId: run.ctx.sharedSpaceId as Id<"spaces"> } : {}),
      allowedTools: run.ctx.allowedTools,
    };
    // plans/20: a general call (a path) is the existing tool that does it, lowered as in chat.ts, so the
    // tier, delegation and card below are that tool's. It must be one the runner may call.
    if (tool.lower) {
      let l;
      try {
        l = await tool.lower(tctx, args);
      } catch (e) {
        l = { refused: e instanceof Error ? e.message : String(e) };
      }
      if (l && "refused" in l) return await refuse(call.tool, l.refused);
      if (l) {
        const inner = getTool(l.tool);
        if (!inner || !run.ctx.allowedTools.includes(l.tool)) return await refuse(call.tool, `${l.tool} غير متاحة لمن يشغّل هذه الأداة`);
        const c2 = checkToolArgs(inner, l.args);
        if (c2.problems.length) return await refuse(call.tool, c2.problems.slice(0, 3).join("؛ "));
        tool = inner;
        args = c2.args;
      }
    }
    // A read or a write, decided by code per call (a connector tool by the admin's permission).
    let kind: "read" | "write" | { refused: string };
    try {
      kind = tool.classify ? await tool.classify(tctx, args) : tool.requiresConfirmation ? "write" : "read";
    } catch (e) {
      kind = { refused: e instanceof Error ? e.message : String(e) };
    }
    if (typeof kind === "object") return await refuse(call.tool, kind.refused);
    try {
      if (kind === "read") {
        const out = await tool.run(tctx, args);
        if (out.failed) return await refuse(call.tool, out.content);
        await note(call.tool, "ran", { read: out.spaceIds ?? [] });
        return { status: "ok", data: out.data ?? out.content };
      }
      // A write: the same tier rule as a direct call, with what this run (and its turn) read so far.
      const landing: { res: Resolution; target: string | null } = await ctx.runQuery(internal.tiers.resolveWithTarget, {
        userId: run.userId,
        tool: tool.name,
        args,
        scopeSpaceIds: run.ctx.scopeSpaceIds,
        threadId: run.threadId,
        read: run.ctx.read,
      });
      if (typeof landing.res === "object") return await refuse(call.tool, landing.res.refused);
      const approvalSpace = run.ctx.asAgent && landing.target ? { approvalSpaceId: landing.target } : {};
      // Needs a person's «نفّذ» (or the agent's responsible person / the space's manager): not here.
      const wait = async (why?: string): Promise<Reply> => {
        if (run.pending >= BRIDGE_MAX.pending) return await refuse(call.tool, `بلغ التشغيل حدّ ما ينتظر الموافقة (${BRIDGE_MAX.pending})`);
        const pending = { tool: tool.name, label: tool.label, args: JSON.parse(JSON.stringify(args)), tier: landing.res as number, ...approvalSpace };
        await note(call.tool, "needs_approval", { pending, ...(why ? { detail: why.slice(0, 200) } : {}) });
        return { status: "needs_approval", label: tool.label.replace(/…$/, ""), message: `لم يُنفَّذ: يحتاج موافقة، ويُعرض بعد انتهاء التشغيل${why ? ` (${why})` : ""}` };
      };
      // The same routing as a direct call (delegations.routeWrite): a person's tier 1 runs now; a member
      // agent's write goes by its delegation, narrowed when the turn started from outside content.
      const route = await routeWrite(ctx, { asAgent: run.ctx.asAgent, userId: run.userId, tool: tool.name, args, tier: landing.res, target: landing.target, threadId: run.threadId, fromOutside: !!run.ctx.fromOutside });
      if (route.kind === "refused") return await refuse(call.tool, route.reason);
      if (route.kind === "proposal") return await wait(route.askWhy === "outside" ? "بدأ هذا العمل من محتوى خارجي، وما لا يمكن التراجع عنه ينتظر موافقة" : undefined);
      if (run.autoRuns >= BRIDGE_MAX.autoRuns) return await refuse(call.tool, `بلغ التشغيل حدّ التغييرات (${BRIDGE_MAX.autoRuns})`);
      // A run under a rule is claimed first (stop switch, ceilings, counted with direct calls); past a ceiling it asks.
      const claimed = route.delegated ? await ctx.runMutation(internal.delegations.claim, { ruleId: route.delegated.ruleId, agentUserId: run.userId, tool: tool.name, args: JSON.parse(JSON.stringify(args)) }) : null;
      if (claimed && "refused" in claimed) return await refuse(call.tool, claimed.refused);
      if (claimed && "ask" in claimed) return await wait(claimed.ask);
      const release = async () => {
        if (claimed && "useId" in claimed) await ctx.runMutation(internal.delegations.release, { useId: claimed.useId });
      };
      let out;
      try {
        out = await tool.run({ ...tctx, approved: "auto", ...(claimed?.rowCeiling !== undefined ? { rowCeiling: claimed.rowCeiling } : {}) }, args);
      } catch (e) {
        await release();
        throw e;
      }
      if (out.failed) {
        await release();
        return await refuse(call.tool, out.content);
      }
      const autoRun = { tool: tool.name, label: tool.label, args, result: out.content, display: out.display, artifactIds: out.artifactIds ?? [], undo: out.undo ?? null, spaceIds: out.spaceIds ?? [], ...(route.delegated ? { rule: route.delegated.rule, ...approvalSpace } : {}) };
      await note(call.tool, "ran", { autoRun: JSON.parse(JSON.stringify(autoRun)) });
      return { status: "ok", data: out.data ?? out.content };
    } catch (e) {
      const error = e instanceof Denied ? "غير موجود أو لا تملك صلاحيته" : e instanceof Error ? e.message : String(e);
      await note(call.tool, "error", { detail: error });
      return { status: "error", error };
    }
  },
});

// ---------------------------------------------------------------- the skill page

/**
 * A skill's made tools for its page: each declaration, the saved versions, and the last runs. Only
 * the skill's owner, or (a space skill) someone who can read that space.
 */
export const details = query({
  args: { skillId: v.string() },
  handler: async (ctx, { skillId }) => {
    const me = await requireActive(ctx);
    const id = ctx.db.normalizeId("skills", skillId);
    const s = id ? await ctx.db.get(id) : null;
    if (!s) throw new Denied();
    if (s.spaceId) await assertCan(ctx, me.userId, s.spaceId, "read");
    else if (s.ownerId !== me.userId) throw new Denied();
    const tools = ((s.files ?? []) as SkillFile[]).filter((f) => f.tool).map((f) => ({ file: f.name, ...(f.tool as ToolDecl) }));
    const versions = (await ctx.db.query("skillVersions").withIndex("by_skill", (q) => q.eq("skillId", s._id)).collect())
      .sort((a, b) => b.version - a.version)
      .slice(0, 20);
    const runs = await ctx.db.query("toolRuns").withIndex("by_skill", (q) => q.eq("skillId", s._id)).order("desc").take(s.spaceId ? 50 : 10);
    // A space skill: only my own runs of it (what colleagues ran stays theirs).
    const visible = (s.spaceId ? runs.filter((r) => r.userId === me.userId) : runs).slice(0, 10);
    const names = new Map<string, string>();
    for (const uid of new Set([...versions.map((x) => x.by), ...visible.map((r) => r.userId)])) {
      const u = await ctx.db.get(uid as Id<"users">);
      names.set(uid, (u as Doc<"users"> | null)?.name ?? (u as Doc<"users"> | null)?.email ?? "");
    }
    return {
      version: s.version ?? 1,
      tools,
      versions: versions.map((x) => ({ version: x.version, at: x.at, by: names.get(x.by) ?? "", tools: (x.files as SkillFile[]).filter((f) => f.tool).map((f) => f.tool!.name) })),
      runs: visible.map((r) => ({
        at: r.startedAt,
        tool: r.tool,
        version: r.version,
        state: r.state,
        ok: r.ok ?? null,
        by: names.get(r.userId) ?? "",
        calls: r.calls.length,
        refused: r.calls.filter((c) => c.outcome === "refused").length,
        pending: r.pending.length,
      })),
    };
  },
});

