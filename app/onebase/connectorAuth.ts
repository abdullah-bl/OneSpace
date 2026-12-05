// Each person's own account on a connector (plans/21 §5): OAuth 2.0 authorization code with PKCE.
//
// - The admin sets a connector to «حساب كل موظف» with the provider's details (dataSources.save;
//   for an MCP server they may come from the server's own metadata: `discover`).
// - A person presses «اربط حسابك» (in a chat when a call needs it, or on «حساباتي المربوطة»):
//   `start` keeps a sign-in bound to them and the connector (a hash of `state`, the PKCE verifier,
//   ten minutes) and sends the browser to the provider. The provider returns to
//   GET /connectors/callback (http.ts), which hands code and state to the app, and `finish` — as
//   the signed-in person, who must be the one who started it — uses the sign-in once and exchanges
//   the code for tokens.
// - Tokens stay on the server, sealed (lib/secrets.ts) with a label naming the connector and the
//   person, so one person's token can't be read as another's. Never returned, never logged.
// - Calls run with the caller's own token (personBearer), refreshed when it has expired: a chat as
//   the person, a page as its viewer, a made tool as whoever runs it. A member agent uses the
//   account the admin connected for it («اربط حساب الوكيل»); without one it is refused.
// - «افصل»: the person's own; the admin's «افصل الجميع» for all. Both audited, as is each connect.

import { OneBaseError, v } from "onebase/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { actorFor, isAgentUser, requireActive, requireAdmin, requireUserId } from "./access";
import { writeAudit } from "./audit";
import { dropAccounts, sourcesFor } from "./dataSources";
import { authorizeUrl, callbackUrl, discoverMcp, exchangeCode, hashState, OAuthError, randomToken, refreshTokens, registerClient, type OAuthConfig, type Tokens } from "./lib/oauth";
import { keyed, msg, plainError } from "./lib/say";
import { openSecret, sealSecret } from "./lib/secrets";

const SIGNIN_TTL_MS = 10 * 60_000;
/** A token this close to its expiry is refreshed before a call. */
const REFRESH_EARLY_MS = 60_000;

const tokenLabel = (sourceId: string, userId: string) => `connector-token|${sourceId}|${userId}`;
const CLIENT_SECRET_LABEL = "connector-client-secret";

async function personConnector(ctx: QueryCtx, sourceId: string): Promise<Doc<"dataSources">> {
  const id = ctx.db.normalizeId("dataSources", sourceId);
  const d = id ? await ctx.db.get(id) : null;
  if (!d) throw new OneBaseError(keyed(msg("connectorAuth.notFound")));
  if (d.runAs !== "person" || !d.oauth) throw new OneBaseError(keyed(msg("connectorAuth.notPerson")));
  return d;
}

/** The member agent (an agent user) the admin acts for, or throws. */
async function agentUser(ctx: QueryCtx, userId: string): Promise<Doc<"users">> {
  const id = ctx.db.normalizeId("users", userId);
  const u = id ? await ctx.db.get(id) : null;
  if (!u || !isAgentUser(u)) throw new OneBaseError(keyed(msg("connectorAuth.notAgent")));
  return u;
}

// ---------------------------------------------------------------- the admin's side

/** Where providers send people back: register it with the provider. Null when the server has no address set. */
export const callbackInfo = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    return { url: callbackUrl() };
  },
});

/**
 * An MCP server's sign-in details from its own metadata (MCP authorization). With `register` and a
 * server that offers it, a client id from dynamic registration. Admin only.
 */
export const discover = action({
  args: { url: v.string(), register: v.optional(v.boolean()), origin: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ found: false } | { found: true; authorizeUrl: string; tokenUrl: string; scopes: string; clientId?: string; clientSecret?: string; canRegister: boolean }> => {
    const userId = await requireUserId(ctx);
    await ctx.runQuery(internal.connectorAuth.assertAdmin, { userId });
    let url: URL;
    try {
      url = new URL(a.url.trim());
    } catch {
      throw new OneBaseError(keyed(msg("srv.dataSources.badUrl")));
    }
    if (!["http:", "https:"].includes(url.protocol)) throw new OneBaseError(keyed(msg("srv.dataSources.urlStarts", { a: "https://", b: "http://" })));
    const d = await discoverMcp(url.toString());
    if (!d) return { found: false };
    let client: { clientId: string; clientSecret?: string } | null = null;
    if (a.register && d.registrationUrl) {
      const cb = callbackUrl(a.origin);
      if (!cb) throw new OneBaseError(keyed(msg("connectorAuth.noAddress")));
      try {
        client = await registerClient(d.registrationUrl, cb);
      } catch (e) {
        throw new OneBaseError(keyed(e instanceof OAuthError ? msg("connectorAuth.refused", { code: e.code }) : msg("connectorAuth.registerFailed")));
      }
    }
    return { found: true, authorizeUrl: d.authorizeUrl, tokenUrl: d.tokenUrl, scopes: d.scopes, canRegister: !!d.registrationUrl, ...(client ?? {}) };
  },
});

export const assertAdmin = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const actor = await actorFor(ctx, userId);
    if (actor?.role !== "admin") throw new OneBaseError(keyed(msg("refuse.adminOnly")));
  },
});

/** For «اربط حساب الوكيل»: the member agents, each with whether its account is connected here. Admin only. */
export const agents = query({
  args: { sourceId: v.string() },
  handler: async (ctx, { sourceId }) => {
    await requireAdmin(ctx);
    const d = await personConnector(ctx, sourceId);
    const out: { userId: string; name: string; connected: boolean; connectedAt: number | null; canUse: boolean }[] = [];
    for (const a of await ctx.db.query("agents").collect()) {
      if (!a.userId) continue;
      const acct = await ctx.db.query("connectorAccounts").withIndex("by_source_user", (q) => q.eq("sourceId", d._id).eq("userId", a.userId!)).unique();
      const canUse = (await sourcesFor(ctx, a.userId)).some((x) => x._id === d._id);
      out.push({ userId: a.userId, name: a.live?.name ?? a.draft?.name ?? keyed(msg("kind.agent")), connected: !!acct, connectedAt: acct?.createdAt ?? null, canUse });
    }
    return out;
  },
});

/** «افصل الجميع»: every account connected to this connector is removed. Admin only. */
export const disconnectAll = mutation({
  args: { sourceId: v.string() },
  handler: async (ctx, { sourceId }) => {
    const me = await requireAdmin(ctx);
    const d = await personConnector(ctx, sourceId);
    const n = await dropAccounts(ctx, d._id);
    await writeAudit(ctx, { userId: me.userId, action: "connector.disconnectAll", resourceType: "dataSource", resourceId: d._id, detail: { name: d.name, accounts: n } });
    return n;
  },
});

// ---------------------------------------------------------------- a person's side

/** The connectors that run as each person's own account, that I may use, and whether mine is connected. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireActive(ctx);
    const out: { _id: string; name: string; description: string; kind: string; connected: boolean; connectedAt: number | null }[] = [];
    for (const d of await sourcesFor(ctx, me.userId)) {
      if (d.runAs !== "person" || !d.oauth) continue;
      const acct = await ctx.db.query("connectorAccounts").withIndex("by_source_user", (q) => q.eq("sourceId", d._id).eq("userId", me.userId)).unique();
      out.push({ _id: d._id, name: d.name, description: d.description, kind: d.kind, connected: !!acct, connectedAt: acct?.createdAt ?? null });
    }
    return out;
  },
});

/** In a chat: the connectors a call here needed my account for and that I haven't connected yet («اربط حسابك»). */
export const needed = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    const me = await requireActive(ctx);
    const meta = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", threadId)).unique();
    if (!meta?.connectorsNeeded?.length || meta.userId !== me.userId) return [];
    const mineNow = await sourcesFor(ctx, me.userId);
    const out: { _id: string; name: string }[] = [];
    for (const id of meta.connectorsNeeded) {
      const d = mineNow.find((x) => x._id === id);
      if (!d || d.runAs !== "person" || !d.oauth) continue;
      const acct = await ctx.db.query("connectorAccounts").withIndex("by_source_user", (q) => q.eq("sourceId", d._id).eq("userId", me.userId)).unique();
      if (!acct) out.push({ _id: d._id, name: d.name });
    }
    return out;
  },
});

/**
 * «اربط حسابك» (or, for an admin, «اربط حساب الوكيل» with `agentUserId`): a sign-in bound to the
 * person who starts it and this connector, single use, ten minutes. Returns where to send the browser.
 */
export const start = mutation({
  args: { sourceId: v.string(), agentUserId: v.optional(v.string()), origin: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireActive(ctx);
    const d = await personConnector(ctx, a.sourceId);
    let forUserId = me.userId;
    if (a.agentUserId) {
      if (me.role !== "admin") throw new OneBaseError(keyed(msg("connectorAuth.adminOnly")));
      forUserId = (await agentUser(ctx, a.agentUserId))._id;
    }
    // The account is for someone who may use this connector now.
    if (!(await sourcesFor(ctx, forUserId)).some((x) => x._id === d._id)) throw new OneBaseError(keyed(msg(a.agentUserId ? "connectorAuth.notForAgent" : "connectorAuth.notAvailable")));
    const redirectUri = callbackUrl(a.origin);
    if (!redirectUri) throw new OneBaseError(keyed(msg("connectorAuth.noAddress")));
    const now = Date.now();
    for (const old of await ctx.db.query("connectorSignins").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(50)) await ctx.db.delete(old._id);
    const state = randomToken();
    const verifier = randomToken(48);
    await ctx.db.insert("connectorSignins", { stateHash: hashState(state), userId: me.userId, forUserId, sourceId: d._id, verifier, redirectUri, expiresAt: now + SIGNIN_TTL_MS });
    return { url: authorizeUrl(d.oauth!, { redirectUri, state, verifier }) };
  },
});

/** Uses a sign-in once: it must be this person's, for a connector still theirs to use, and not expired. */
export const claim = internalMutation({
  args: { userId: v.id("users"), stateHash: v.string() },
  handler: async (ctx, { userId, stateHash }): Promise<{ error: string } | { sourceId: Id<"dataSources">; name: string; forUserId: Id<"users">; verifier: string; redirectUri: string; oauth: NonNullable<Doc<"dataSources">["oauth"]> }> => {
    const row = await ctx.db.query("connectorSignins").withIndex("by_state", (q) => q.eq("stateHash", stateHash)).unique();
    const gone = { error: keyed(msg("connectorAuth.expired")) };
    if (!row) return gone;
    // Single use, whatever happens next.
    await ctx.db.delete(row._id);
    if (row.userId !== userId) {
      await writeAudit(ctx, { userId, action: "connector.signinRefused", resourceType: "dataSource", resourceId: row.sourceId, detail: { reason: "another person's sign-in" } });
      return gone;
    }
    if (row.expiresAt < Date.now()) return gone;
    const d = await ctx.db.get(row.sourceId);
    if (!d || d.runAs !== "person" || !d.oauth) return { error: keyed(msg("connectorAuth.noLongerPerson")) };
    if (row.forUserId !== userId) {
      const actor = await actorFor(ctx, userId);
      if (actor?.role !== "admin") return gone;
    } else if (!(await actorFor(ctx, userId))) return gone;
    if (!(await sourcesFor(ctx, row.forUserId)).some((x) => x._id === d._id)) return { error: keyed(msg("connectorAuth.notAvailable")) };
    return { sourceId: d._id, name: d.name, forUserId: row.forUserId, verifier: row.verifier, redirectUri: row.redirectUri, oauth: d.oauth };
  },
});

/** The provider's details with the client secret opened (server only). */
async function configOf(o: NonNullable<Doc<"dataSources">["oauth"]>): Promise<OAuthConfig> {
  return { authorizeUrl: o.authorizeUrl, tokenUrl: o.tokenUrl, clientId: o.clientId, scopes: o.scopes, ...(o.resource ? { resource: o.resource } : {}), ...(o.clientSecret ? { clientSecret: await openSecret(CLIENT_SECRET_LABEL, o.clientSecret) } : {}) };
}

async function sealed(sourceId: string, userId: string, t: Tokens) {
  const label = tokenLabel(sourceId, userId);
  return {
    access: await sealSecret(label, t.access),
    ...(t.refresh ? { refresh: await sealSecret(label + "|refresh", t.refresh) } : {}),
    ...(t.expiresAt ? { expiresAt: t.expiresAt } : {}),
    ...(t.scope ? { scope: t.scope } : {}),
  };
}

/** After the provider sent the person back: the code exchanged for their tokens, kept sealed. */
export const finish = action({
  args: { state: v.string(), code: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; name: string; forAgent: boolean } | { ok: false; error: string }> => {
    const userId = await requireUserId(ctx);
    if (!a.state || a.state.length > 200 || !a.code || a.code.length > 4000) return { ok: false, error: keyed(msg("connectorAuth.badRequest")) };
    const c = await ctx.runMutation(internal.connectorAuth.claim, { userId, stateHash: hashState(a.state) });
    if ("error" in c) return { ok: false, error: c.error };
    let tokens: Tokens;
    try {
      tokens = await exchangeCode(await configOf(c.oauth), { code: a.code, verifier: c.verifier, redirectUri: c.redirectUri });
    } catch (e) {
      const error = keyed(e instanceof OAuthError ? msg("connectorAuth.refused", { code: e.code }) : msg("connectorAuth.unreachable"));
      await ctx.runMutation(internal.connectorAuth.logFailed, { userId, sourceId: c.sourceId, error: plainError(error) });
      return { ok: false, error };
    }
    await ctx.runMutation(internal.connectorAuth.store, { sourceId: c.sourceId, userId: c.forUserId, connectedBy: userId, ...(await sealed(c.sourceId, c.forUserId, tokens)) });
    return { ok: true, name: c.name, forAgent: c.forUserId !== userId };
  },
});

export const logFailed = internalMutation({
  args: { userId: v.id("users"), sourceId: v.id("dataSources"), error: v.string() },
  handler: async (ctx, a) => {
    await writeAudit(ctx, { userId: a.userId, action: "connector.connectFailed", resourceType: "dataSource", resourceId: a.sourceId, detail: { error: a.error.slice(0, 200) } });
  },
});

const tokenFields = { access: v.string(), refresh: v.optional(v.string()), expiresAt: v.optional(v.number()), scope: v.optional(v.string()) };

export const store = internalMutation({
  args: { sourceId: v.id("dataSources"), userId: v.id("users"), connectedBy: v.id("users"), ...tokenFields },
  handler: async (ctx, a) => {
    const d = await ctx.db.get(a.sourceId);
    if (!d) return;
    const now = Date.now();
    const old = await ctx.db.query("connectorAccounts").withIndex("by_source_user", (q) => q.eq("sourceId", a.sourceId).eq("userId", a.userId)).unique();
    if (old) await ctx.db.delete(old._id);
    await ctx.db.insert("connectorAccounts", { sourceId: a.sourceId, userId: a.userId, access: a.access, ...(a.refresh ? { refresh: a.refresh } : {}), ...(a.expiresAt ? { expiresAt: a.expiresAt } : {}), ...(a.scope ? { scope: a.scope } : {}), connectedBy: a.connectedBy, createdAt: now, updatedAt: now });
    await writeAudit(ctx, { userId: a.connectedBy, action: "connector.connect", resourceType: "dataSource", resourceId: a.sourceId, detail: { name: d.name, ...(a.userId !== a.connectedBy ? { forAgent: a.userId } : {}), scope: a.scope ?? null } });
  },
});

/** «افصل»: my own account on this connector (or, for an admin, an agent's). */
export const disconnect = mutation({
  args: { sourceId: v.string(), agentUserId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireActive(ctx);
    const id = ctx.db.normalizeId("dataSources", a.sourceId);
    const d = id ? await ctx.db.get(id) : null;
    if (!d) throw new OneBaseError(keyed(msg("connectorAuth.notFound")));
    let forUserId = me.userId;
    if (a.agentUserId) {
      if (me.role !== "admin") throw new OneBaseError(keyed(msg("connectorAuth.adminOnly")));
      forUserId = (await agentUser(ctx, a.agentUserId))._id;
    }
    const n = await dropAccounts(ctx, d._id, forUserId);
    if (n) await writeAudit(ctx, { userId: me.userId, action: "connector.disconnect", resourceType: "dataSource", resourceId: d._id, detail: { name: d.name, ...(forUserId !== me.userId ? { forAgent: forUserId } : {}) } });
    return n > 0;
  },
});

// ---------------------------------------------------------------- the token a call runs with

export const accountFor = internalQuery({
  args: { sourceId: v.string(), userId: v.id("users") },
  handler: async (ctx, a) => {
    const id = ctx.db.normalizeId("dataSources", a.sourceId);
    const d = id ? await ctx.db.get(id) : null;
    const user = await ctx.db.get(a.userId);
    if (!d || d.runAs !== "person" || !d.oauth) return { name: d?.name ?? "", agent: isAgentUser(user), account: null, oauth: null };
    const acct = await ctx.db.query("connectorAccounts").withIndex("by_source_user", (q) => q.eq("sourceId", d._id).eq("userId", a.userId)).unique();
    return { name: d.name, agent: isAgentUser(user), account: acct ? { _id: acct._id, access: acct.access, refresh: acct.refresh ?? null, expiresAt: acct.expiresAt ?? null } : null, oauth: d.oauth };
  },
});

export const saveRefreshed = internalMutation({
  args: { accountId: v.id("connectorAccounts"), ...tokenFields },
  handler: async (ctx, a) => {
    const acct = await ctx.db.get(a.accountId);
    if (!acct) return;
    await ctx.db.patch(acct._id, { access: a.access, ...(a.refresh ? { refresh: a.refresh } : {}), expiresAt: a.expiresAt, updatedAt: Date.now() });
  },
});

/** A call here needed the asker's account: «اربط حسابك» shows above this chat's composer. */
export const noteNeeded = internalMutation({
  args: { threadId: v.string(), sourceId: v.string() },
  handler: async (ctx, { threadId, sourceId }) => {
    const meta = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", threadId)).unique();
    if (!meta || meta.connectorsNeeded?.includes(sourceId)) return;
    await ctx.db.patch(meta._id, { connectorsNeeded: [...(meta.connectorsNeeded ?? []), sourceId].slice(-20) });
  },
});

export type Bearer = { bearer: string } | { error: string; signIn: boolean };

/**
 * The caller's own access token for a connector that runs as each person's account, refreshed
 * when it has expired. Only for `userId` (the person, the page's viewer, the made tool's runner, or a
 * member agent's own account): one person's token is never used for another.
 */
export async function personBearer(ctx: ActionCtx, sourceId: string, userId: Id<"users">): Promise<Bearer> {
  const r = await ctx.runQuery(internal.connectorAuth.accountFor, { sourceId, userId });
  if (!r.oauth) return { error: "هذا الموصّل لا يعمل بحساب كل موظف", signIn: false };
  if (!r.account)
    return r.agent
      ? { error: `لم يربط مدير النظام حساباً لهذا الوكيل في «${r.name}»، فلا يستخدمه`, signIn: false }
      : { error: `يعمل «${r.name}» بحساب كل موظف، ولم تربط حسابك به بعد. اضغط «اربط حسابك» ثم أعد الطلب`, signIn: true };
  const label = tokenLabel(sourceId, userId);
  const reconnect = r.agent ? { error: `انتهى ربط حساب الوكيل في «${r.name}»؛ يربطه مدير النظام من جديد`, signIn: false } : { error: `انتهى ربط حسابك بـ«${r.name}»؛ اضغط «اربط حسابك» من جديد`, signIn: true };
  try {
    if (!r.account.expiresAt || r.account.expiresAt - REFRESH_EARLY_MS > Date.now()) return { bearer: await openSecret(label, r.account.access) };
    if (!r.account.refresh) return reconnect;
    const fresh = await refreshTokens(await configOf(r.oauth), await openSecret(label + "|refresh", r.account.refresh));
    await ctx.runMutation(internal.connectorAuth.saveRefreshed, { accountId: r.account._id, ...(await sealed(sourceId, userId, fresh)) });
    return { bearer: fresh.access };
  } catch (e) {
    return e instanceof OAuthError ? reconnect : { error: `تعذّر تجديد الدخول إلى «${r.name}» الآن`, signIn: false };
  }
}

/** Removes sign-ins past their ten minutes (cron). */
export const purgeSignins = internalMutation({
  args: {},
  handler: async (ctx: MutationCtx) => {
    for (const r of await ctx.db.query("connectorSignins").withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now())).take(500)) await ctx.db.delete(r._id);
  },
});
