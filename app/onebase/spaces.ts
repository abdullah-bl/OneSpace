// Spaces as their members see them, and membership management by a space's managers.
// A non-member never gets a shared space's name: lists come from readableSpaceIds, and every
// lookup by id goes through assertCan, which answers "not found" for both missing and forbidden.

import { OneBaseError, v } from "onebase/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { actorFor, assertCan, Denied, isAgentUser, readableSpaceIds, requireActive, roleAllows, type SpaceRole } from "./access";
import { memberRole } from "./schema";
import { writeAudit } from "./audit";
import { keyed, msg } from "./lib/say";
import { endSessions } from "./sandboxSessions";

const AGENT_NOT_MANAGER = () => keyed(msg("srv.spaces.agentNotManager"));

function shape(space: Doc<"spaces">, role: SpaceRole) {
  return {
    _id: space._id,
    name: space.name,
    kind: space.kind,
    everyone: space.everyone,
    sensitive: space.sensitive,
    myRole: role,
    canWrite: roleAllows(role, "write"),
    canManage: roleAllows(role, "manage"),
  };
}

/** The sidebar: my personal space first, then the shared spaces I can read. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireActive(ctx);
    const out = [];
    for (const id of await readableSpaceIds(ctx, me.userId)) {
      const { space, role } = await assertCan(ctx, me.userId, id, "read");
      out.push(shape(space, role));
    }
    return out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "ar") : a.kind === "personal" ? -1 : 1));
  },
});

export const get = query({
  args: { spaceId: v.id("spaces") },
  handler: async (ctx, { spaceId }) => {
    const me = await requireActive(ctx);
    const { space, role } = await assertCan(ctx, me.userId, spaceId, "read");
    return { ...shape(space, role), instructions: space.instructions ?? null, instructionsUpdatedAt: space.instructionsUpdatedAt ?? null };
  },
});

/** Phase 3: the space as a "project". Its optional instructions (for the agent) are set by a manager of a shared space. */
export const setInstructions = mutation({
  args: { spaceId: v.id("spaces"), instructions: v.string() },
  handler: async (ctx, { spaceId, instructions }) => {
    const { me } = await requireSharedManage(ctx, spaceId);
    const text = instructions.trim();
    if (text.length > 20_000) throw new OneBaseError(keyed(msg("srv.spaces.instructionsLong")));
    await ctx.db.patch(spaceId, { instructions: text || undefined, instructionsUpdatedAt: Date.now() });
    await writeAudit(ctx, { userId: me.userId, action: "space.instructions", resourceType: "space", resourceId: spaceId, spaceId, detail: { length: text.length } });
  },
});

/** Named members of a shared space, for anyone who can read it. */
export const members = query({
  args: { spaceId: v.id("spaces") },
  handler: async (ctx, { spaceId }) => {
    const me = await requireActive(ctx);
    const { space } = await assertCan(ctx, me.userId, spaceId, "read");
    if (space.kind !== "shared") return [];
    const rows = await ctx.db.query("spaceMembers").withIndex("by_space_user", (q) => q.eq("spaceId", spaceId)).collect();
    const out = [];
    for (const m of rows) {
      const u = await ctx.db.get(m.userId);
      out.push({ userId: m.userId, name: u?.name ?? null, email: u?.email ?? null, role: m.role, addedAt: m.addedAt, agent: isAgentUser(u) });
    }
    return out;
  },
});

/** Active employees a manager may add (everyone in the workspace who isn't a member yet). */
export const candidates = query({
  args: { spaceId: v.id("spaces") },
  handler: async (ctx, { spaceId }) => {
    const me = await requireActive(ctx);
    const { space } = await assertCan(ctx, me.userId, spaceId, "manage");
    if (space.kind !== "shared") return [];
    const team = await ctx.components.workspace.members({ teamId: me.workspace.teamId });
    const out = [];
    for (const t of team) {
      const userId = t.userId as Id<"users">;
      const existing = await ctx.db.query("spaceMembers").withIndex("by_space_user", (q) => q.eq("spaceId", spaceId).eq("userId", userId)).unique();
      if (existing) continue;
      const actor = await actorFor(ctx, userId);
      if (!actor) continue;
      out.push({ userId, name: actor.user.name ?? null, email: actor.user.email ?? null, agent: isAgentUser(actor.user) });
    }
    return out;
  },
});

async function requireSharedManage(ctx: MutationCtx, spaceId: Id<"spaces">) {
  const me = await requireActive(ctx);
  const { space } = await assertCan(ctx, me.userId, spaceId, "manage");
  if (space.kind !== "shared") throw new Denied();
  return { me, space };
}

async function managerCount(ctx: QueryCtx | MutationCtx, spaceId: Id<"spaces">) {
  const rows = await ctx.db.query("spaceMembers").withIndex("by_space_user", (q) => q.eq("spaceId", spaceId)).collect();
  return rows.filter((r) => r.role === "manager").length;
}

export const addMember = mutation({
  args: { spaceId: v.id("spaces"), userId: v.id("users"), role: memberRole },
  handler: async (ctx, { spaceId, userId, role }) => {
    const { me } = await requireSharedManage(ctx, spaceId);
    await addSpaceMember(ctx, me.userId, spaceId, userId, role);
  },
});

/**
 * Adds an active workspace member to a space; the caller has checked that `by` manages it. An agent
 * joins as a member or a reader, never as a manager. Audited as member.add. Shared with a space's
 * «وكيل لهذه المساحة» (spaceAgent.ts).
 */
export async function addSpaceMember(ctx: MutationCtx, by: Id<"users">, spaceId: Id<"spaces">, userId: Id<"users">, role: "manager" | "member" | "reader") {
  const who = await actorFor(ctx, userId);
  if (!who) throw new OneBaseError(keyed(msg("srv.spaces.inactive")));
  // plans/21: an agent joins as a member or a reader, never as a manager.
  if (role === "manager" && isAgentUser(who.user)) throw new OneBaseError(AGENT_NOT_MANAGER());
  const existing = await ctx.db.query("spaceMembers").withIndex("by_space_user", (q) => q.eq("spaceId", spaceId).eq("userId", userId)).unique();
  if (existing) throw new OneBaseError(keyed(msg("srv.spaces.alreadyMember")));
  await ctx.db.insert("spaceMembers", { spaceId, userId, role, addedBy: by, addedAt: Date.now() });
  await writeAudit(ctx, { userId: by, action: "member.add", resourceType: "user", resourceId: userId, spaceId, detail: { role } });
}

export const setMemberRole = mutation({
  args: { spaceId: v.id("spaces"), userId: v.id("users"), role: memberRole },
  handler: async (ctx, { spaceId, userId, role }) => {
    const { me } = await requireSharedManage(ctx, spaceId);
    const existing = await ctx.db.query("spaceMembers").withIndex("by_space_user", (q) => q.eq("spaceId", spaceId).eq("userId", userId)).unique();
    if (!existing) throw new OneBaseError(keyed(msg("srv.spaces.notMember")));
    if (existing.role === role) return;
    if (role === "manager" && isAgentUser(await ctx.db.get(userId))) throw new OneBaseError(AGENT_NOT_MANAGER());
    if (existing.role === "manager" && (await managerCount(ctx, spaceId)) <= 1) throw new OneBaseError(keyed(msg("srv.spaces.lastManager")));
    await ctx.db.patch(existing._id, { role });
    await writeAudit(ctx, { userId: me.userId, action: "member.role", resourceType: "user", resourceId: userId, spaceId, detail: { from: existing.role, role } });
    await endSessions(ctx, { userId, spaceId }, "roleChanged");
  },
});

export const removeMember = mutation({
  args: { spaceId: v.id("spaces"), userId: v.id("users") },
  handler: async (ctx, { spaceId, userId }) => {
    const { me } = await requireSharedManage(ctx, spaceId);
    const existing = await ctx.db.query("spaceMembers").withIndex("by_space_user", (q) => q.eq("spaceId", spaceId).eq("userId", userId)).unique();
    if (!existing) throw new OneBaseError(keyed(msg("srv.spaces.notMember")));
    if (existing.role === "manager" && (await managerCount(ctx, spaceId)) <= 1) throw new OneBaseError(keyed(msg("srv.spaces.lastManager")));
    await ctx.db.delete(existing._id);
    await writeAudit(ctx, { userId: me.userId, action: "member.remove", resourceType: "user", resourceId: userId, spaceId, detail: { role: existing.role } });
    // plans/23: what their sandbox sessions loaded from this space was read with access they no longer have.
    await endSessions(ctx, { userId, spaceId }, "leftSpace");
  },
});
