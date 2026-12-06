// plans/24 step 4: the `onespace` command in the sandbox (sandbox-runner/image/onespace_cli.py), on the
// bridge's server side. `connector <c> <tool> <json>` is the bridge's `connect` call (madeTools.ts:
// the connect tool, classify, tiers, delegation, a card for what asks). The rest is here:
//
//   search      searchDocuments as the person, in the command's turn scope (its spaces ∩ readable
//               now, its chosen files), narrowed by --space; each result named by its path in
//               /workspace (workspaceFiles.files: the same names a sync writes)
//   connectors  the connectors this person may use in this chat (dataSources.sourcesInThread), with
//               their tools and permissions; blocked tools left out, as the model's list does
//   get         an upload the size cap left out, in pieces of CLI_LIMITS.chunkBytes (the runner caps
//               a reply at 4 MB); access checked again on every piece; refused when /workspace would
//               go over its cap; once whole, the session record holds it (the next sync keeps it)
//
// Each is offered only when the turn may call the matching tool (search, connect) — a command can do
// nothing its person or agent can't (plans/21 rules 1–4) — and each call is audited (tool.call) by
// madeTools.record, like every bridge call.

import { v } from "onebase/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalQuery, type ActionCtx } from "./_generated/server";
import { primeAi } from "./ai";
import { sourcesInThread, toolsOf } from "./dataSources";
import { effectivePermission } from "./lib/connectorTools";
import { diskSeg, sha256Hex, workspaceCapBytes } from "./lib/workspaceFiles";
import { searchDocuments } from "./search";
import { RUN_LIMITS } from "./tools/run_analysis";

/** The bridge ops only the onespace command sends. */
export const CLI_OPS = new Set(["search", "connectors", "get"]);

/** A query's length, results per search, and one piece of `get` (base64 of it stays under the runner's 4 MB reply cap). */
export const CLI_LIMITS = { queryChars: 500, results: 20, chunkBytes: 2 * 1024 * 1024 };

/** Tools that make search available to a turn (the old name and plan 20's). */
const SEARCH_TOOLS = ["search_documents", "search"];

const MB = 1024 * 1024;

type Outcome = "ran" | "refused" | "needs_approval" | "error";
type Note = (tool: string, outcome: Outcome, extra?: { detail?: string; read?: string[]; fetched?: number; audit?: boolean }) => Promise<unknown>;
type Reply = { status: "ok"; data: unknown } | { status: "refused"; reason: string } | { status: "error"; error: string };
export type CliRun = {
  _id: string;
  userId: Id<"users">;
  threadId?: string;
  ctx: { scopeSpaceIds: string[]; allowedTools: string[]; sharedSpaceId?: string };
  command?: { sessionKey: string; fileIds?: string[]; memory?: boolean; chosenSpaceIds?: string[] };
};

/** A path as the model may write it ("/workspace/spaces/…", "./spaces/…") as the tree names it. */
export function workspacePath(raw: unknown): string | null {
  let p = String(raw ?? "").trim();
  if (p.startsWith("/workspace/")) p = p.slice("/workspace/".length);
  while (p.startsWith("./")) p = p.slice(2);
  if (!p || p.length > 1000 || p.startsWith("/") || p.split("/").some((x) => x === "" || x === "." || x === "..")) return null;
  return p;
}

/**
 * Whether a fetched file fits (null) or why not. It counts against the cap: what can't leave
 * /workspace (derived text, README, files fetched before) plus this file must be under it; the other
 * uploads make room on the next sync (the cap leaves them out before a fetched one). Until then
 * /workspace holds both, which its tmpfs allows up to the output size (`slack`) over the cap; past
 * that it is "later": the file is kept for the next sync, which loads it and leaves others out.
 */
export function getRoom(held: { bytes: number; entries: { path: string; size: number }[]; fetched: string[] }, uploads: ReadonlySet<string>, size: number, cap: number, slack: number): { kind: "over" | "later"; reason: string } | null {
  const pinned = new Set(held.fetched);
  const fixed = held.entries.filter((e) => !uploads.has(e.path) || pinned.has(e.path)).reduce((n, e) => n + e.size, 0);
  const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;
  if (fixed + size > cap) return { kind: "over", reason: `/workspace would still be over its limit of ${mb(cap)} (it must keep ${mb(fixed)}, and the file is ${mb(size)})` };
  if (held.bytes + size > cap + slack) return { kind: "later", reason: `no room in /workspace during this command (it holds ${mb(held.bytes)}, the file is ${mb(size)}); it is loaded before your next command, and other large files leave to make room` };
  return null;
}

/** The connectors this person may use in this chat, with their tools (no secrets; blocked ones left out). */
export const connectorList = internalQuery({
  args: { userId: v.id("users"), threadId: v.optional(v.string()), spaceId: v.optional(v.id("spaces")) },
  handler: async (ctx, { userId, threadId, spaceId }) => {
    const list = await sourcesInThread(ctx, userId, threadId, spaceId);
    return list.map((d) => ({
      id: d._id as string,
      name: d.name,
      kind: d.kind,
      description: d.description,
      tools: toolsOf(d)
        .filter((t) => effectivePermission(t) !== "block")
        .map((t) => ({ name: t.name, title: t.title, description: t.description, group: t.group, permission: effectivePermission(t), ...(t.inputSchema ? { arguments: t.inputSchema } : {}) })),
    }));
  },
});

type FileEntry = { path: string; kind: string; source: string; size: number; sha256: string | null; spaceId?: string; storageId?: string; key?: string };
type Listing = { entries: FileEntry[]; sensitiveSpaceIds: string[]; spaces: { id: string; name: string }[] };

const listing = async (ctx: ActionCtx, run: CliRun): Promise<Listing> =>
  (await ctx.runQuery(internal.workspaceFiles.files, {
    userId: run.userId,
    spaceIds: run.ctx.scopeSpaceIds,
    ...(run.command?.fileIds ? { fileIds: run.command.fileIds } : {}),
    ...(run.command?.memory !== undefined ? { memory: run.command.memory } : {}),
    ...(run.command?.chosenSpaceIds ? { chosenSpaceIds: run.command.chosenSpaceIds } : {}),
    ...(run.threadId ? { threadId: run.threadId } : {}),
  })) as Listing;

/** One onespace call (op in CLI_OPS), decided and recorded on the run. */
export async function cliCall(ctx: ActionCtx, run: CliRun, op: string, body: any, h: { note: Note; refuse: (tool: string, reason: string) => Promise<any> }): Promise<Reply> {
  const b = body && typeof body === "object" ? body : {};
  const may = (tools: string[]) => tools.some((x) => run.ctx.allowedTools.includes(x));

  if (op === "search") {
    if (!may(SEARCH_TOOLS)) return await h.refuse("search", "search is not available to whoever runs this command");
    const query = String(b.query ?? "").trim();
    if (!query) return await h.refuse("search", "say what to search for");
    if (query.length > CLI_LIMITS.queryChars) return await h.refuse("search", `the query is longer than ${CLI_LIMITS.queryChars} characters`);
    const limit = Math.max(1, Math.min(CLI_LIMITS.results, Math.round(Number(b.limit) || 8)));
    const files = await listing(ctx, run);
    let spaceIds = files.spaces.map((s) => s.id);
    if (b.space !== undefined && b.space !== null && String(b.space).trim()) {
      const want = String(b.space).trim();
      const hit = files.spaces.filter((s) => s.name === want || s.name === diskSeg(want));
      if (!hit.length) return await h.refuse("search", `no space "${want}" here; the spaces: ${files.spaces.map((s) => s.name).join(", ") || "none"}`);
      spaceIds = hit.map((s) => s.id);
    }
    await primeAi(ctx);
    const r = await searchDocuments(ctx, { userId: run.userId, spaceIds, fileIds: run.command?.fileIds, query, limit });
    const byFile = new Map<string, { path?: string; textPath?: string }>();
    for (const e of files.entries) {
      const at = byFile.get(e.source) ?? {};
      if (e.kind === "file") at.path = e.path;
      if (e.kind === "fileText") at.textPath = e.path;
      byFile.set(e.source, at);
    }
    const spaceName = new Map(files.spaces.map((s) => [s.id, s.name]));
    const results = r.hits
      .map((x) => ({ x, at: byFile.get(`file:${x.fileId}`) }))
      .filter((y) => y.at?.path)
      .map(({ x, at }) => ({ path: at!.path!, ...(at!.textPath ? { textPath: at!.textPath } : {}), space: spaceName.get(x.spaceId) ?? "", file: x.fileName, page: x.page ?? null, text: x.text }));
    await h.note("search", "ran", { read: [...new Set(r.hits.map((x) => x.spaceId))], detail: `${results.length}` });
    return { status: "ok", data: results };
  }

  if (op === "connectors") {
    if (!may(["connect"])) return await h.refuse("connectors", "connectors are not available to whoever runs this command");
    const list = await ctx.runQuery(internal.onespaceCli.connectorList, { userId: run.userId, ...(run.threadId ? { threadId: run.threadId } : {}), ...(run.ctx.sharedSpaceId ? { spaceId: run.ctx.sharedSpaceId as Id<"spaces"> } : {}) });
    await h.note("connectors", "ran", { detail: `${list.length}` });
    return { status: "ok", data: list };
  }

  // get: only in a shell command (its session is where the file goes).
  if (!run.command) return await h.refuse("get", "onespace get works only in a shell command");
  const path = workspacePath(b.path);
  const offset = Number(b.offset ?? 0);
  if (!path) return await h.refuse("get", "not a path under /workspace");
  if (!Number.isInteger(offset) || offset < 0) return await h.refuse("get", "not a valid offset");
  const files = await listing(ctx, run);
  const entry = files.entries.find((e) => e.path === path);
  // Not there and not allowed read the same (plan 20: what isn't allowed isn't there).
  if (!entry || entry.kind !== "file" || !entry.storageId) return await h.refuse("get", entry ? `${path} is always in /workspace; it needs no onespace get` : `no ${path} here, or you may not read it`);
  const held = (await ctx.runQuery(internal.workspaceFiles.held, { userId: run.userId, key: run.command.sessionKey })) as { bytes: number; skipped: string[]; entries: { path: string; size: number }[]; fetched: string[] } | null;
  if (!held) return await h.refuse("get", "this chat has no session now; run the command again");
  if (held.entries.some((e) => e.path === path)) return await h.refuse("get", `${path} is already in /workspace`);
  // On every piece (a script could start past the first): the file must fit.
  const room = getRoom(held, new Set(files.entries.filter((e) => e.kind === "file").map((e) => e.path)), entry.size, workspaceCapBytes(), RUN_LIMITS.outputMb * MB);
  if (room?.kind === "later" && offset === 0) await ctx.runMutation(internal.workspaceFiles.pinFile, { userId: run.userId, key: run.command.sessionKey, path });
  if (room) return await h.refuse("get", `${path} not fetched: ${room.reason}`);
  const blob = await ctx.storage.get(entry.storageId as Id<"_storage">);
  if (!blob) return { status: "error", error: "the file could not be read" };
  if (offset > blob.size) return await h.refuse("get", "the offset is past the end of the file");
  const chunk = new Uint8Array(await blob.slice(offset, offset + CLI_LIMITS.chunkBytes).arrayBuffer());
  const done = offset + chunk.length >= blob.size;
  // The hash goes with the first piece (the command checks the whole file against it) and is kept with the last.
  const sha = offset === 0 || done ? (entry.sha256 ?? sha256Hex(new Uint8Array(await blob.arrayBuffer()))) : null;
  if (done)
    await ctx.runMutation(internal.workspaceFiles.fetchedFile, {
      userId: run.userId,
      key: run.command.sessionKey,
      entry: { path, sha256: sha!, size: blob.size, ...(entry.key ? { key: entry.key } : {}) },
      ...(entry.spaceId ? { spaceId: entry.spaceId as Id<"spaces"> } : {}),
      sensitive: !!entry.spaceId && files.sensitiveSpaceIds.includes(entry.spaceId),
    });
  await h.note("get", "ran", { read: entry.spaceId ? [entry.spaceId] : [], fetched: chunk.length, audit: offset === 0, detail: path });
  return { status: "ok", data: { path, size: blob.size, sha256: sha, offset, b64: Buffer.from(chunk).toString("base64"), done } };
}
