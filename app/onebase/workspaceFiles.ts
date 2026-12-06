// plans/24 step 2: the database side of /workspace (lib/workspaceFiles.ts is the pure side and the
// sync). Lists the files a session's /workspace should hold for one person (or agent member) in one
// turn's scope, by plan 20's tree: the same names as workspaceTree.ts (its folders, " (2)", "/" as
// "-"), and only what access.ts lets them read now. Nothing is decided here about access:
//   - the turn's spaces are kept only while access.ts still reads them as readable (readableSpaceIds),
//     so a space the person lost is gone on the next command, even mid-turn;
//   - workspaceTree.reachableSpaces adds my personal space and drops it in a shared chat;
//   - the chat must be one the person may read (access.threadAllows), else nothing is listed;
//   - chosen files narrow files/ to them; memory off (or the chat's «بلا ذاكرة») leaves out memory.md.

import { v } from "onebase/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { actorFor, isSharedThread, readableSpaceIds, threadAllows } from "./access";
import { appVersion } from "./apps";
import { writeAudit } from "./audit";
import { appJsonText, folderItems, mySkills, reachableSpaces, skillFiles, tableToCsv, type Where } from "./workspaceTree";
import { chatMarkdown, diskSeg, extractedText, finalizePaths, hexOfStoredSha, listCsv, memoryText, sha256Hex, byteSize, syncWorkspace, type HeldEntry, type ReadmeInfo, type WorkspaceEntry, type WorkspaceSync } from "./lib/workspaceFiles";
import { PLATFORM_SKILLS } from "./lib/platformSkills";
import { threadMessages } from "./lib/threadMessages";
import { tasksText } from "./tasks";
import type { SkillFile } from "./skills";

/** Kinds of uploaded file whose extracted text goes beside them (a sheet or plain text is read as is). */
const TEXT_BESIDE = new Set(["pdf", "docx", "image"]);
/** Output kinds by extension (artifacts with kind "app" are apps/). */
const OUTPUT_KINDS = new Set(["markdown", "html", "slides", "table"]);
/** The session record keeps at most this many paths (a bigger workspace just sends hashes and gets a 409). */
const HELD_MAX = 5000;

const scopeArgs = {
  userId: v.id("users"),
  spaceIds: v.array(v.string()),
  fileIds: v.optional(v.array(v.string())),
  memory: v.optional(v.boolean()),
  threadId: v.optional(v.string()),
};
type ScopeArgs = { userId: Id<"users">; spaceIds: string[]; fileIds?: string[]; memory?: boolean; threadId?: string };

type Built = { entries: WorkspaceEntry[]; readme: ReadmeInfo; spaceIds: string[]; sensitiveSpaceIds: string[] };

const empty = (): Built => ({ entries: [], readme: { spaces: [], me: false, memory: false, chat: false }, spaceIds: [], sensitiveSpaceIds: [] });

/**
 * The tree as files. `known`: what the session holds (a document's text whose key matches is not read
 * again). `want`: paths whose text must be rendered whatever `known` says (the bytes are being sent).
 * A derived file's `text` is kept only when the session lacks those bytes or `want` names it.
 */
async function buildWorkspace(ctx: QueryCtx, a: ScopeArgs, known: Map<string, HeldEntry>, want: Set<string> | null): Promise<Built> {
  const actor = await actorFor(ctx, a.userId);
  if (!actor) return empty();
  const meta = a.threadId ? await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", a.threadId!)).unique() : null;
  if (a.threadId && (!meta || !(await threadAllows(ctx, a.userId, meta, "read")))) return empty();
  const shared = !!meta && isSharedThread(meta);
  const memory = a.memory !== false && !meta?.noMemory;
  const readable = new Set<string>(await readableSpaceIds(ctx, a.userId));
  const w: Where = { userId: a.userId, scopeSpaceIds: a.spaceIds.filter((s) => readable.has(s)), ...(a.threadId ? { threadId: a.threadId } : {}), memory };
  const spaces = (await reachableSpaces(ctx, w)).filter((s) => readable.has(s.space._id));
  const chosen = a.fileIds ? new Set(a.fileIds) : null;

  const out: WorkspaceEntry[] = [];
  /** A derived file: its text, hash and size; the text stays only while it may be needed. */
  const derived = (e: Omit<WorkspaceEntry, "sha256" | "size" | "text">, text: string) => {
    const sha256 = sha256Hex(text);
    const held = known.get(e.path);
    const keep = (want ? want.has(e.path) : true) && !(held && held.sha256 === sha256 && !want);
    out.push({ ...e, sha256, size: byteSize(text), ...(keep ? { text } : {}) });
  };
  const people = new Map<string, string>();
  const personName = async (id: string) => {
    if (!people.has(id)) {
      const uid = ctx.db.normalizeId("users", id);
      const u = uid ? await ctx.db.get(uid) : null;
      people.set(id, (u as { name?: string } | null)?.name ?? "");
    }
    return people.get(id)!;
  };

  for (const { space, name } of spaces) {
    const base = `spaces/${diskSeg(name)}`;
    const sid = space._id as string;
    // files/: the uploaded bytes, and the extracted text beside a document.
    for (const it of await folderItems(ctx, w, space, "files")) {
      const f = it.doc as Doc<"files">;
      if (chosen && !chosen.has(f._id)) continue;
      const path = `${base}/files/${diskSeg(it.name)}`;
      const storageKey = `storage:${f.storageId}`;
      const held = known.get(path);
      const sha = hexOfStoredSha(f.sha256) ?? (held?.key === storageKey ? held.sha256 : null);
      out.push({ path, sha256: sha, size: f.size, kind: "file", source: `file:${f._id}`, spaceId: sid, storageId: f.storageId, key: storageKey });
      const idx = await ctx.db.query("fileIndex").withIndex("by_file", (q) => q.eq("fileId", f._id)).unique();
      if (!idx || idx.state !== "ready" || !TEXT_BESIDE.has(idx.kind ?? "") || !idx.chunks) continue;
      const textPath = `${path}.md`;
      const key = `text:${f._id}:${idx.version}:${idx.updatedAt}`;
      const was = known.get(textPath);
      // Unchanged since the session got it (or not asked for now): its place is kept, its text not read.
      if (want ? !want.has(textPath) : was?.key === key) {
        out.push({ path: textPath, sha256: was?.sha256 ?? null, size: was?.size ?? 0, kind: "fileText", source: `file:${f._id}`, spaceId: sid, key });
        continue;
      }
      const rows = await ctx.db.query("chunks").withIndex("by_file", (q) => q.eq("fileId", f._id)).collect();
      const current = rows.filter((r) => r.version === idx.version);
      derived({ path: textPath, kind: "fileText", source: `file:${f._id}`, spaceId: sid, key }, extractedText((current.length ? current : rows).map((r) => ({ text: r.text, ...(r.page !== undefined ? { page: r.page } : {}) }))));
    }
    // lists/<name>.csv
    for (const it of await folderItems(ctx, w, space, "lists")) {
      const list = it.doc as Doc<"lists">;
      const rows = await ctx.db.query("listRows").withIndex("by_list", (q) => q.eq("listId", list._id)).collect();
      const names = new Map<string, string>();
      for (const c of list.columns.filter((c) => c.type === "person")) for (const r of rows) if (r.cells[c.key]) names.set(String(r.cells[c.key]), await personName(String(r.cells[c.key])));
      derived({ path: `${base}/lists/${diskSeg(it.name.replace(/\.table$/, ".csv"))}`, kind: "list", source: `list:${list._id}`, spaceId: sid }, listCsv(list.columns, rows, names));
    }
    // outputs/<name>.<ext>: the latest version.
    for (const it of await folderItems(ctx, w, space, "outputs")) {
      const art = it.doc as Doc<"artifacts">;
      if (!OUTPUT_KINDS.has(art.kind)) continue;
      const ver = await ctx.db.query("artifactVersions").withIndex("by_artifact_version", (q) => q.eq("artifactId", art._id).eq("version", art.currentVersion)).unique();
      if (!ver) continue;
      const text = art.kind === "table" ? tableToCsv(ver.content) + "\n" : ver.content;
      derived({ path: `${base}/outputs/${diskSeg(it.name)}`, kind: "output", source: `artifact:${art._id}`, spaceId: sid }, text);
    }
    // apps/<name>/…: its files and app.json.
    for (const it of await folderItems(ctx, w, space, "apps")) {
      const art = it.doc as Doc<"artifacts">;
      const app = await appVersion(ctx, art._id, art.currentVersion);
      if (!app) continue;
      const dir = `${base}/apps/${diskSeg(it.name)}`;
      const files: [string, string][] = [...Object.entries(app.files).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)), ["app.json", await appJsonText(ctx, art, app)]];
      for (const [sub, content] of files) derived({ path: `${dir}/${sub.split("/").filter(Boolean).map(diskSeg).join("/")}`, kind: "appFile", source: `artifact:${art._id}`, spaceId: sid }, content);
    }
    // skills/<name>/…: the space's skills (my personal space has none: mine are under me/skills).
    for (const it of await folderItems(ctx, w, space, "skills")) {
      const s = it.doc as Doc<"skills"> & { files?: SkillFile[] };
      for (const [sub, content] of Object.entries(skillFiles(s))) derived({ path: `${base}/skills/${diskSeg(it.name)}/${sub.split("/").filter(Boolean).map(diskSeg).join("/")}`, kind: "skillFile", source: `skill:${s._id}`, spaceId: sid }, content);
    }
    // memory.md: a shared space's memory (mine is me/memory.md).
    if (memory && space.kind !== "personal") {
      const rows = await ctx.db.query("memories").withIndex("by_space", (q) => q.eq("spaceId", space._id).eq("state", "active")).collect();
      derived({ path: `${base}/memory.md`, kind: "memory", source: `memory:space:${sid}`, spaceId: sid }, memoryText(rows.map((m) => m.text)));
    }
  }

  // me/: never in a shared chat.
  if (!shared) {
    if (memory) {
      const rows = await ctx.db.query("memories").withIndex("by_owner", (q) => q.eq("ownerId", a.userId).eq("state", "active")).collect();
      derived({ path: "me/memory.md", kind: "memory", source: "memory:user" }, memoryText(rows.map((m) => m.text)));
    }
    derived({ path: "me/tasks.md", kind: "tasks", source: "tasks" }, (await tasksText(ctx, { userId: a.userId, scopeSpaceIds: w.scopeSpaceIds, includeDone: true, today: false })) + "\n");
    for (const s of await mySkills(ctx, a.userId)) {
      for (const [sub, content] of Object.entries(skillFiles(s as Doc<"skills"> & { files?: SkillFile[] }))) derived({ path: `me/skills/${diskSeg(s.name)}/${sub.split("/").filter(Boolean).map(diskSeg).join("/")}`, kind: "skillFile", source: `skill:${s._id}` }, content);
    }
  }
  // skills/: the platform's (read only).
  for (const s of PLATFORM_SKILLS) for (const [sub, content] of Object.entries(s.files)) derived({ path: `skills/${s.name}/${sub}`, kind: "platformSkill", source: `platform:${s.name}` }, content);
  // chat/this.md
  if (meta && a.threadId) {
    const withdrawn = new Set((await ctx.db.query("messageMeta").withIndex("by_thread", (q) => q.eq("threadId", a.threadId!)).collect()).filter((x) => x.withdrawnAt).map((x) => x.messageId));
    const msgs = (await threadMessages(ctx, a.threadId)).filter((m) => (m.role === "user" || m.role === "assistant") && m.text && !withdrawn.has(m.id)).map((m) => ({ role: m.role as string, text: m.text! }));
    derived({ path: "chat/this.md", kind: "chat", source: `chat:${a.threadId}` }, chatMarkdown(msgs));
  }

  return {
    entries: finalizePaths(out),
    readme: { spaces: spaces.map((s) => diskSeg(s.name)), me: !shared, memory, chat: !!meta },
    spaceIds: spaces.map((s) => s.space._id as string),
    sensitiveSpaceIds: spaces.filter((s) => s.space.sensitive).map((s) => s.space._id as string),
  };
}

async function heldOf(ctx: QueryCtx, userId: Id<"users">, key: string | undefined): Promise<HeldEntry[]> {
  if (!key) return [];
  const row = await ctx.db.query("sandboxSessions").withIndex("by_key", (q) => q.eq("key", key)).unique();
  return row && row.userId === userId && !row.ended && row.workspace ? row.workspace.entries : [];
}

/**
 * What /workspace should hold for this person in this scope: `{ path, sha256, size, kind, source }`
 * per file (an upload's sha256 is null when storage has none: the sync hashes its bytes), with the
 * text of derived files the session lacks, and what the session record says it holds.
 */
export const list = internalQuery({
  args: { ...scopeArgs, sessionKey: v.optional(v.string()) },
  handler: async (ctx, { sessionKey, ...a }) => {
    const held = await heldOf(ctx, a.userId, sessionKey);
    const built = await buildWorkspace(ctx, a, new Map(held.map((h) => [h.path, h])), null);
    return { ...built, held };
  },
});

/** The text of these derived files as they are now (the sync sends their bytes). */
export const contents = internalQuery({
  args: { ...scopeArgs, paths: v.array(v.string()) },
  handler: async (ctx, { paths, ...a }) => {
    const built = await buildWorkspace(ctx, a, new Map(), new Set(paths));
    return built.entries.filter((e) => e.text !== undefined && paths.includes(e.path)).map((e) => ({ path: e.path, text: e.text! }));
  },
});

/**
 * After a sync: what /workspace holds now (paths and hashes, no content) on the session's record. A
 * "new" session where the app knew one means it restarted (idle, age, eviction, the runner restarted):
 * audited as plans/23 does for runs. Loading a sensitive space's files into it is audited per space,
 * as opening one is.
 */
export const synced = internalMutation({
  args: {
    key: v.string(),
    userId: v.id("users"),
    threadId: v.optional(v.string()),
    session: v.union(v.literal("new"), v.literal("continued")),
    entries: v.array(v.object({ path: v.string(), sha256: v.string(), size: v.number(), key: v.optional(v.string()) })),
    skipped: v.array(v.string()),
    bytes: v.number(),
    spaceIds: v.array(v.id("spaces")),
    loaded: v.array(v.object({ spaceId: v.id("spaces"), paths: v.array(v.string()) })),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const row = await ctx.db.query("sandboxSessions").withIndex("by_key", (q) => q.eq("key", a.key)).unique();
    if (row && row.userId !== a.userId) throw new Error("session key belongs to someone else");
    const restarted = a.session === "new" && !!row && (row.runs > 0 || !!row.workspace);
    if (row && a.session === "new" && !row.ended && (row.runs > 0 || row.workspace)) await writeAudit(ctx, { userId: a.userId, action: "sandbox.session.end", resourceType: "sandboxSession", resourceId: a.key, detail: { reason: "gone", runs: row.runs } });
    if (a.session === "new") await writeAudit(ctx, { userId: a.userId, action: "sandbox.session.start", resourceType: "sandboxSession", resourceId: a.key, detail: { restarted, by: "sync" } });
    const fresh = a.session === "new" || !row;
    const workspace = { entries: a.entries.length <= HELD_MAX ? a.entries : [], skipped: a.skipped, bytes: a.bytes, syncedAt: now };
    const spaceIds = fresh ? [...new Set(a.spaceIds)] : [...new Set([...row!.spaceIds, ...a.spaceIds])];
    if (row) await ctx.db.patch(row._id, { spaceIds, workspace, lastRunAt: now, ended: undefined, ...(fresh ? { startedAt: now, files: [], runs: 0 } : {}) });
    else {
      const meta = a.threadId ? await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", a.threadId!)).unique() : null;
      await ctx.db.insert("sandboxSessions", { key: a.key, userId: a.userId, ...(a.threadId ? { threadId: a.threadId } : {}), ...(meta?.taskId ? { taskId: String(meta.taskId) } : {}), spaceIds, files: [], runs: 0, startedAt: now, lastRunAt: now, workspace });
    }
    for (const l of a.loaded) await writeAudit(ctx, { userId: a.userId, action: "sandbox.workspace.load", resourceType: "space", resourceId: l.spaceId, spaceId: l.spaceId, detail: { sessionKey: a.key, files: l.paths.length, paths: l.paths.slice(0, 50).join("\n") } });
    return { restarted };
  },
});

/**
 * Syncs a chat's session /workspace now (step 3's `bash` calls syncWorkspace itself before each command).
 * Internal: for tests and ops. The session is this person's in this chat (sandboxSessions.forRun).
 */
export const sync = internalAction({
  args: { ...scopeArgs, threadId: v.string() },
  handler: async (ctx, a): Promise<WorkspaceSync & { key: string }> => {
    const s = await ctx.runQuery(internal.sandboxSessions.forRun, { userId: a.userId, threadId: a.threadId });
    if (!s) throw new Error("no such chat");
    const r = await syncWorkspace(ctx, { userId: a.userId, sessionKey: s.key, threadId: a.threadId, scope: { spaceIds: a.spaceIds, ...(a.fileIds ? { fileIds: a.fileIds } : {}), ...(a.memory !== undefined ? { memory: a.memory } : {}) } });
    return { ...r, key: s.key };
  },
});

/** A session's /workspace record (paths, sizes, what the cap left out; no content). For ops and tests. */
export const record = internalQuery({
  args: { userId: v.id("users"), key: v.string() },
  handler: async (ctx, { userId, key }) => {
    const row = await ctx.db.query("sandboxSessions").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (!row || row.userId !== userId) return null;
    return { spaceIds: row.spaceIds as string[], runs: row.runs, ended: row.ended ?? null, workspace: row.workspace ? { paths: row.workspace.entries.map((e) => e.path), skipped: row.workspace.skipped, bytes: row.workspace.bytes } : null };
  },
});
