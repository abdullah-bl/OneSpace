// plans/20 step 2: the database side of the path tree (lib/paths.ts is the pure side). Resolves a
// path the model wrote to the one thing it names, lists a folder, and builds the short tree the system
// prompt shows. Every path is resolved inside what this turn may reach: the turn's spaces (readable ∩
// the agent's scope ∩ the chips), my personal space, and nothing personal in a shared chat. What isn't
// allowed isn't there: the answer is the same as for a wrong name.
//
// Two writes the general tools do themselves live here too, because no existing tool does them:
// correcting or removing lines of memory, and writing a file of one of my own skills. Every other write
// is lowered to the existing tool that does it (tools/general/lower.ts).

import { OneBaseError, v } from "onebase/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { actorFor, assertCan, isSharedThread, roleAllows, spaceRoleOf, threadAllows } from "./access";
import { appVersion } from "./apps";
import { writeAudit } from "./audit";
import { cleanMemory, secretProblem } from "./memory";
import { chatSpace, snapshotSkill, NAME_RE, type SkillFile } from "./skills";
import { cellText, kindOf, matchName, notFound, OUTPUT_EXT, outputKindOf, parsePath, renderTree, segName, SPACE_FOLDERS, uniqueNames, type Kind, type ListRowText, type TreeInput } from "./lib/paths";
import { PLATFORM_SKILLS } from "./lib/platformSkills";
import { keyed, msg } from "./lib/say";

type Ctx = QueryCtx | MutationCtx;

/** The name a space has in paths: my personal space is «مساحتي». */
export const PERSONAL_NAME = "مساحتي";

export type Where = { userId: Id<"users">; scopeSpaceIds: string[]; threadId?: string; memory?: boolean };

export type Resolved =
  | {
      ok: true;
      kind: Kind | "folder";
      /** The path as the tree writes it. */
      path: string;
      exists: boolean;
      spaceId?: string;
      spaceName?: string;
      /** The folder under the space (files, lists, outputs, apps, skills, …). */
      folder?: string;
      /** The item's id (a file, list, output, app, skill, record set, template), when it exists. */
      id?: string;
      /** The item's name as written (a new item: without its extension). */
      name: string;
      /** An app's or a skill's file inside it ("index.html", "SKILL.md", "server/mark.py"). */
      sub?: string;
      /** memory.md: mine or a space's. */
      memoryScope?: "user" | "space";
      /** The item is in this chat's own space (new lists are made there). */
      here?: boolean;
      /** skills: mine or a space's. */
      skillScope?: "user" | "space" | "platform";
    }
  | { ok: false; error: string };

const fail = (error: string): Resolved => ({ ok: false, error });

async function personalSpace(ctx: Ctx, userId: Id<"users">) {
  return (await ctx.db.query("spaces").withIndex("by_owner", (q) => q.eq("ownerId", userId)).collect()).find((s) => s.kind === "personal") ?? null;
}

/** Whether this turn is a chat shared with a space (nothing personal of the asker is reachable). */
async function sharedChat(ctx: Ctx, w: Where): Promise<Doc<"threadMeta"> | null> {
  if (!w.threadId) return null;
  const meta = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", w.threadId!)).unique();
  return meta && isSharedThread(meta) ? meta : null;
}

/** The spaces this turn reaches, each with its path name (unique). */
export async function reachableSpaces(ctx: Ctx, w: Where): Promise<{ space: Doc<"spaces">; name: string }[]> {
  const shared = await sharedChat(ctx, w);
  const out: Doc<"spaces">[] = [];
  const personal = shared ? null : await personalSpace(ctx, w.userId);
  if (personal) out.push(personal);
  for (const sid of w.scopeSpaceIds) {
    const id = ctx.db.normalizeId("spaces", sid);
    const sp = id ? await ctx.db.get(id) : null;
    if (!sp || out.some((x) => x._id === sp._id)) continue;
    if (sp.kind === "personal" && (shared || sp.ownerId !== w.userId)) continue;
    out.push(sp);
  }
  const names = uniqueNames(out, (s) => (s.kind === "personal" ? PERSONAL_NAME : s.name));
  return out.map((space) => ({ space, name: names.get(space)! }));
}

/** This chat's space: the chat's own space, else a shared chat's home, else my personal space. */
export async function hereSpace(ctx: Ctx, w: Where, spaces: { space: Doc<"spaces">; name: string }[]) {
  const here = await chatSpace(ctx, w.userId, w.threadId, w.scopeSpaceIds).catch(() => null);
  const shared = await sharedChat(ctx, w);
  const id = here ?? shared?.spaceId ?? null;
  return spaces.find((s) => s.space._id === id) ?? spaces.find((s) => s.space.kind === "personal") ?? spaces[0] ?? null;
}

// ---------------------------------------------------------------- what is in a folder

export type Item = { id: string; name: string; at: number; size?: string; doc?: unknown };

/** A space's folder as the tree names it (each name unique with " (2)"); also /workspace's (lib/workspaceFiles.ts). */
export async function folderItems(ctx: Ctx, w: Where, space: Doc<"spaces">, folder: string): Promise<Item[]> {
  const sid = space._id;
  switch (folder) {
    case "files": {
      const rows = (await ctx.db.query("files").withIndex("by_space", (q) => q.eq("spaceId", sid)).collect()).filter((f) => f.status === "active").sort((a, b) => a._creationTime - b._creationTime);
      const names = uniqueNames(rows, (f) => f.name);
      return rows.map((f) => ({ id: f._id, name: names.get(f)!, at: f.updatedAt, size: `${Math.max(1, Math.round(f.size / 1024))} KB`, doc: f }));
    }
    case "lists": {
      const rows = (await ctx.db.query("lists").withIndex("by_space", (q) => q.eq("spaceId", sid)).collect()).sort((a, b) => a.createdAt - b.createdAt);
      const names = uniqueNames(rows, (l) => l.title);
      return rows.map((l) => ({ id: l._id, name: `${names.get(l)!}.table`, at: l.updatedAt, size: `${l.rowCount} صفاً`, doc: l }));
    }
    case "outputs":
    case "apps": {
      const rows = (await ctx.db.query("artifacts").withIndex("by_space", (q) => q.eq("spaceId", sid)).collect())
        .filter((a) => (folder === "apps" ? a.kind === "app" : a.kind !== "app"))
        .sort((a, b) => a.createdAt - b.createdAt);
      const names = uniqueNames(rows, (a) => a.title);
      return rows.map((a) => ({ id: a._id, name: folder === "apps" ? names.get(a)! : `${names.get(a)!}${OUTPUT_EXT[a.kind]}`, at: a.updatedAt, size: `النسخة ${a.currentVersion}`, doc: a }));
    }
    case "records": {
      const rows = await ctx.db.query("recordSets").withIndex("by_space", (q) => q.eq("spaceId", sid)).collect();
      const names = uniqueNames(rows, (r) => r.name);
      return rows.map((r) => ({ id: r._id, name: `${names.get(r)!}.table`, at: r.createdAt, doc: r }));
    }
    case "templates": {
      const rows = (await ctx.db.query("templates").withIndex("by_space", (q) => q.eq("spaceId", sid)).collect()).filter((t) => t.approvedVersion !== undefined);
      const names = uniqueNames(rows, (r) => r.name);
      return rows.map((r) => ({ id: r._id, name: names.get(r)!, at: r.createdAt, doc: r }));
    }
    case "skills": {
      const rows = space.kind === "personal" ? [] : await ctx.db.query("skills").withIndex("by_space", (q) => q.eq("spaceId", sid).eq("state", "active")).collect();
      return rows.map((s) => ({ id: s._id, name: s.name, at: s.updatedAt, doc: s }));
    }
  }
  return [];
}

export async function mySkills(ctx: Ctx, userId: Id<"users">) {
  return (await ctx.db.query("skills").withIndex("by_owner", (q) => q.eq("ownerId", userId)).collect()).filter((s) => !s.spaceId);
}

/** A skill's files by path: SKILL.md (its instructions) and the files kept beside it. */
export function skillFiles(s: Pick<Doc<"skills">, "name" | "title" | "description" | "instructions"> & { files?: SkillFile[] }): Record<string, string> {
  const head = `---\nname: ${s.name}\ntitle: ${s.title}\ndescription: ${s.description.replace(/\n/g, " ")}\n---\n\n`;
  const out: Record<string, string> = { "SKILL.md": head + s.instructions };
  for (const f of s.files ?? []) out[f.name] = f.content;
  return out;
}

// ---------------------------------------------------------------- resolving

/** Resolves a path for this turn. `create`: a missing item is fine (a write that makes it). */
export async function resolvePath(ctx: Ctx, w: Where, raw: string, create = false): Promise<Resolved> {
  const top = String(raw ?? "").trim().replace(/\/+$/, "");
  if (top === "" && String(raw ?? "").trim().startsWith("/")) return { ok: true, kind: "folder", path: "/", exists: true, name: "/" };
  if (top === "/spaces") return { ok: true, kind: "folder", path: "/spaces/", exists: true, name: "spaces" };
  const p = parsePath(raw);
  const kind = kindOf(p);
  if (kind === null) return fail(`مسار غير معروف: «${raw}». المسارات: /spaces/<المساحة>/files|lists|outputs|apps|records|templates|skills/…، و/me/memory.md و/me/tasks.md و/me/records.md و/me/skills/…، و/chat/this.md، و/skills/… (مهارات المنصة). المسار بلا / داخل مساحة هذه المحادثة`);
  const segs = p.segs;
  if (p.scope.at === "chat") return { ok: true, kind, path: "/chat/this.md", exists: true, name: "this.md" };
  if (p.scope.at === "platform") {
    if (kind === "folder") return { ok: true, kind, path: segs.length ? `/skills/${segs[0]}/` : "/skills/", exists: true, name: segs[0] ?? "skills", skillScope: "platform" };
    const sk = PLATFORM_SKILLS.find((s) => s.name === segs[0]);
    if (!sk) return fail(notFound("/skills/", PLATFORM_SKILLS.map((s) => s.name)));
    const sub = segs.slice(1).join("/");
    if (!(sub in sk.files)) return fail(notFound(`/skills/${sk.name}/`, Object.keys(sk.files)));
    return { ok: true, kind, path: `/skills/${sk.name}/${sub}`, exists: true, name: sk.name, sub, skillScope: "platform" };
  }
  if (p.scope.at === "me") {
    if (await sharedChat(ctx, w)) return fail("لا يوجد: هذه محادثة مشتركة، ولا يظهر فيها شيء شخصي (/me)");
    if (kind === "memory") {
      if (w.memory === false) return fail("لا يوجد: الذاكرة مطفأة في هذه المحادثة");
      return { ok: true, kind, path: "/me/memory.md", exists: true, name: "memory.md", memoryScope: "user" };
    }
    if (kind === "tasks" || kind === "myRecords") return { ok: true, kind, path: `/me/${kind === "tasks" ? "tasks" : "records"}.md`, exists: true, name: kind };
    if (kind === "folder") return { ok: true, kind, path: segs.length ? "/me/skills/" : "/me/", exists: true, name: "me", ...(segs.length ? { folder: "skills", skillScope: "user" as const } : {}) };
    // /me/skills/<name>/<file>
    const all = await mySkills(ctx, w.userId);
    const m = matchName(segs[1]!, all, (s) => s.name);
    const sub = segs.slice(2).join("/");
    if ("hit" in m && !sub) return { ok: true, kind, path: `/me/skills/${m.hit.name}/`, exists: true, id: m.hit._id, name: m.hit.name, sub: "", skillScope: "user" };
    if ("hit" in m) {
      const files = skillFiles(m.hit as Doc<"skills"> & { files?: SkillFile[] });
      const fm = matchName(sub, Object.keys(files), (x) => x);
      const subName = "hit" in fm ? fm.hit : sub;
      if (!("hit" in fm) && !create) return fail(notFound(`/me/skills/${m.hit.name}/`, Object.keys(files)));
      return { ok: true, kind, path: `/me/skills/${m.hit.name}/${subName}`, exists: "hit" in fm, id: m.hit._id, name: m.hit.name, sub: subName, skillScope: "user" };
    }
    if ("many" in m) return fail(`الاسم يطابق أكثر من مهارة: ${m.many.map((s) => s.name).join(" · ")}`);
    if (!create) return fail(notFound("/me/skills/", all.map((s) => s.name)));
    if (!NAME_RE.test(segs[1]!)) return fail("اسم المهارة من 2 إلى 40 حرفاً أو رقماً، بلا مسافات");
    return { ok: true, kind, path: `/me/skills/${segs[1]}/${sub}`, exists: false, name: segs[1]!, sub, skillScope: "user" };
  }
  // A space.
  const spaces = await reachableSpaces(ctx, w);
  let at: { space: Doc<"spaces">; name: string } | null;
  if (p.scope.space === null) {
    at = await hereSpace(ctx, w, spaces);
    if (!at) return fail("لا توجد مساحة لهذه المحادثة؛ اكتب المسار كاملاً: /spaces/<المساحة>/…");
  } else {
    const m = matchName(p.scope.space, spaces, (s) => s.name);
    if (!("hit" in m)) return fail("many" in m ? `الاسم يطابق أكثر من مساحة: ${m.many.map((s) => s.name).join(" · ")}` : notFound("/spaces/", spaces.map((s) => s.name)));
    at = m.hit;
  }
  const { space, name: spaceName } = at;
  const base = `/spaces/${spaceName}`;
  const sp = { spaceId: space._id as string, spaceName, here: (await hereSpace(ctx, w, spaces))?.space._id === space._id };
  if (kind === "memory") {
    if (w.memory === false) return fail("لا يوجد: الذاكرة مطفأة في هذه المحادثة");
    if (space.kind === "personal") return { ok: true, kind, path: "/me/memory.md", exists: true, name: "memory.md", memoryScope: "user" };
    return { ok: true, kind, path: `${base}/memory.md`, exists: true, name: "memory.md", memoryScope: "space", ...sp };
  }
  const [folder, ...rest] = segs;
  if (kind === "folder") {
    if (!folder) return { ok: true, kind, path: `${base}/`, exists: true, name: spaceName, ...sp };
    if (folder === "apps" && rest.length === 1) {
      const items = await folderItems(ctx, w, space, "apps");
      const m = matchName(rest[0]!, items, (x) => x.name);
      if ("hit" in m) return { ok: true, kind: "appFile", path: `${base}/apps/${m.hit.name}/`, exists: true, id: m.hit.id, name: m.hit.name, sub: "", folder: "apps", ...sp };
      if (!create) return fail(notFound(`${base}/apps/`, items.map((x) => x.name)));
      return { ok: true, kind: "appFile", path: `${base}/apps/${segName(rest[0]!)}/`, exists: false, name: segName(rest[0]!), sub: "", folder: "apps", ...sp };
    }
    if (folder === "skills" && rest.length === 1) {
      const items = await folderItems(ctx, w, space, "skills");
      const m = matchName(rest[0]!, items, (x) => x.name);
      if ("hit" in m) return { ok: true, kind: "skillFile", path: `${base}/skills/${m.hit.name}/`, exists: true, id: m.hit.id, name: m.hit.name, sub: "", folder: "skills", skillScope: "space", ...sp };
      return fail(notFound(`${base}/skills/`, items.map((x) => x.name)));
    }
    return { ok: true, kind, path: `${base}/${folder}/`, exists: true, name: folder, folder, ...sp };
  }
  const items = await folderItems(ctx, w, space, folder!);
  const want = rest[0]!;
  const m = matchName(want, items, (x) => x.name);
  if ("many" in m) return fail(`الاسم يطابق أكثر من عنصر في ${folder}/: ${m.many.map((x) => x.name).join(" · ")}`);
  if (kind === "appFile" || kind === "skillFile") {
    const sub = rest.slice(1).join("/");
    if ("hit" in m) {
      return { ok: true, kind, path: `${base}/${folder}/${m.hit.name}/${sub}`, exists: true, id: m.hit.id, name: m.hit.name, sub, folder, ...(kind === "skillFile" ? { skillScope: "space" as const } : {}), ...sp };
    }
    if (!create || kind === "skillFile") return fail(notFound(`${base}/${folder}/`, items.map((x) => x.name)));
    return { ok: true, kind, path: `${base}/${folder}/${segName(want)}/${sub}`, exists: false, name: segName(want), sub, folder, ...sp };
  }
  if ("hit" in m) return { ok: true, kind, path: `${base}/${folder}/${m.hit.name}`, exists: true, id: m.hit.id, name: m.hit.name, folder, ...sp };
  if (!create) return fail(notFound(`${folder}/`, items.map((x) => x.name)));
  if (kind === "output" && !outputKindOf(want)) return fail("اسم المخرج ينتهي بامتداد يحدد نوعه: .md مستند، .html صفحة، .slides.md عرض شرائح، .csv جدول");
  return { ok: true, kind, path: `${base}/${folder}/${segName(want)}`, exists: false, name: segName(want), folder, ...sp };
}

const whereArgs = { userId: v.id("users"), scopeSpaceIds: v.array(v.string()), threadId: v.optional(v.string()), memory: v.optional(v.boolean()) };

export const resolve = internalQuery({
  args: { ...whereArgs, path: v.string(), create: v.optional(v.boolean()) },
  handler: async (ctx, { path, create, ...w }) => {
    if (!(await actorFor(ctx, w.userId))) return fail("الحساب غير نشط");
    return await resolvePath(ctx, w, path, !!create);
  },
});

// ---------------------------------------------------------------- ls

const when = (at: number) => new Date(at).toISOString().slice(0, 10);

export const ls = internalQuery({
  args: { ...whereArgs, path: v.string() },
  handler: async (ctx, { path, ...w }): Promise<{ ok: boolean; text: string; spaceIds: string[] }> => {
    const r = await resolvePath(ctx, w, path || "/");
    if (!r.ok) return { ok: false, text: r.error, spaceIds: [] };
    const lines: string[] = [];
    const spaceIds: string[] = r.spaceId ? [r.spaceId] : [];
    if (r.kind === "folder" && r.path === "/") {
      lines.push("/spaces/", ...(await sharedChat(ctx, w) ? [] : ["/me/"]), "/chat/this.md", "/skills/");
    } else if (r.kind === "folder" && r.path === "/spaces/") {
      for (const s of await reachableSpaces(ctx, w)) lines.push(`${s.name}/`);
    } else if (r.kind === "folder" && r.path === "/me/") {
      if (w.memory !== false) lines.push("memory.md");
      lines.push("tasks.md", "records.md", "skills/");
    } else if (r.kind === "folder" && r.path === "/me/skills/") {
      for (const s of await mySkills(ctx, w.userId)) lines.push(`${s.name}/   ${s.description || s.title}`);
    } else if (r.skillScope === "platform") {
      if (r.kind === "folder" && r.path === "/skills/") for (const s of PLATFORM_SKILLS) lines.push(`${s.name}/   ${s.line}`);
      else lines.push(...Object.keys(PLATFORM_SKILLS.find((s) => s.name === r.name)?.files ?? {}));
    } else if (r.kind === "folder" && r.spaceId && !r.folder) {
      const space = (await ctx.db.get(r.spaceId as Id<"spaces">))!;
      for (const f of SPACE_FOLDERS) {
        const n = (await folderItems(ctx, w, space, f)).length;
        if (n || f === "outputs" || f === "lists") lines.push(`${f}/   (${n})`);
      }
      if (w.memory !== false) lines.push("memory.md");
    } else if (r.kind === "folder" && r.spaceId && r.folder) {
      const space = (await ctx.db.get(r.spaceId as Id<"spaces">))!;
      for (const it of await folderItems(ctx, w, space, r.folder)) lines.push(`${r.folder === "apps" || r.folder === "skills" ? `${it.name}/` : it.name}   ${it.size ?? ""}   ${when(it.at)}`.trimEnd());
    } else if (r.kind === "appFile" && r.id) {
      const art = await ctx.db.get(r.id as Id<"artifacts">);
      const app = art ? await appVersion(ctx, art._id, art.currentVersion) : null;
      if (app) {
        lines.push(`(النسخة ${art!.currentVersion})`);
        for (const [f, c] of Object.entries(app.files)) lines.push(`${f}   ${c.length} حرفاً${f.startsWith("server/") ? "   (خاص بالخادم)" : ""}`);
        lines.push(`app.json   (قوائمه وما يستعمله)`);
      }
    } else if (r.kind === "skillFile" && r.id) {
      const s = await ctx.db.get(r.id as Id<"skills">);
      if (s) lines.push(...Object.keys(skillFiles(s as Doc<"skills"> & { files?: SkillFile[] })));
    } else {
      lines.push(`${r.path}   (${r.kind})`);
    }
    return { ok: true, text: `${r.path}\n${lines.join("\n") || "(فارغ)"}`, spaceIds };
  },
});

// ---------------------------------------------------------------- reads the general tools do themselves

/** An output's current content (Markdown, HTML, slides, or a table as CSV). */
export const outputText = internalQuery({
  args: { userId: v.id("users"), artifactId: v.string() },
  handler: async (ctx, { userId, artifactId }) => {
    const id = ctx.db.normalizeId("artifacts", artifactId);
    const art = id ? await ctx.db.get(id) : null;
    if (!art) return null;
    await assertCan(ctx, userId, art.spaceId, "read");
    const ver = await ctx.db.query("artifactVersions").withIndex("by_artifact_version", (q) => q.eq("artifactId", art._id).eq("version", art.currentVersion)).unique();
    if (!ver) return null;
    return { kind: art.kind, title: art.title, version: art.currentVersion, spaceId: art.spaceId as string, content: art.kind === "table" ? tableToCsv(ver.content) : ver.content };
  },
});

function csvCell(x: unknown): string {
  const s = x === null || x === undefined ? "" : String(x);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function tableToCsv(json: string): string {
  try {
    const t = JSON.parse(json) as { columns: string[]; rows: unknown[][] };
    return [t.columns.map(csvCell).join(","), ...t.rows.map((r) => r.map(csvCell).join(","))].join("\n");
  } catch {
    return json;
  }
}

/** CSV text to a table (the first line is the header). */
export function csvToTable(csv: string): { columns: string[]; rows: (string | number | null)[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const s = csv.replace(/\r\n/g, "\n");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head = [], ...body] = rows.filter((r) => r.some((c) => c.trim()));
  const num = (c: string) => (c.trim() !== "" && Number.isFinite(Number(c)) ? Number(c) : c === "" ? null : c);
  return { columns: head.map((h) => h.trim()), rows: body.map((r) => head.map((_, i) => num(r[i] ?? ""))) };
}

/** A list as text with its short row ids (r<n>), and the rows for an edit to match by id. */
export const listForPath = internalQuery({
  args: { userId: v.id("users"), listId: v.string() },
  handler: async (ctx, { userId, listId }) => {
    const id = ctx.db.normalizeId("lists", listId);
    const list = id ? await ctx.db.get(id) : null;
    if (!list) return null;
    const { space } = await assertCan(ctx, userId, list.spaceId, "read");
    const people = new Map<string, string>();
    const rows = await ctx.db.query("listRows").withIndex("by_list", (q) => q.eq("listId", list._id)).collect();
    for (const uid of new Set(rows.flatMap((r) => list.columns.filter((c) => c.type === "person").map((c) => r.cells[c.key])).filter(Boolean).map(String))) {
      const uidN = ctx.db.normalizeId("users", uid);
      const u = uidN ? await ctx.db.get(uidN) : null;
      if (u) people.set(uid, (u as any).name ?? "؟");
    }
    const out: ListRowText[] = rows.map((r) => ({ id: r._id, short: `r${r.order}`, cells: list.columns.map((c) => cellText(c.type, r.cells[c.key], people)) }));
    return {
      listId: list._id as string,
      title: list.title,
      spaceId: list.spaceId as string,
      where: space.kind === "personal" ? PERSONAL_NAME : space.name,
      columns: list.columns.map((c) => ({ key: c.key, name: c.name, type: c.type, ...(c.options?.length ? { options: c.options } : {}) })),
      rows: out,
      fromForm: rows.some((r) => r.fromForm),
    };
  },
});

/** memory.md: one fact a line (mine, or a space's active items). */
export const memoryLines = internalQuery({
  args: { userId: v.id("users"), scope: v.union(v.literal("user"), v.literal("space")), spaceId: v.optional(v.string()) },
  handler: async (ctx, { userId, scope, spaceId }) => {
    if (scope === "user") {
      const rows = await ctx.db.query("memories").withIndex("by_owner", (q) => q.eq("ownerId", userId).eq("state", "active")).collect();
      return rows.map((m) => ({ id: m._id as string, text: m.text }));
    }
    const sid = spaceId ? ctx.db.normalizeId("spaces", spaceId) : null;
    if (!sid) return [];
    await assertCan(ctx, userId, sid, "read");
    const rows = await ctx.db.query("memories").withIndex("by_space", (q) => q.eq("spaceId", sid).eq("state", "active")).collect();
    return rows.map((m) => ({ id: m._id as string, text: m.text }));
  },
});

/** A skill's file (my own or a space's skill this turn reaches). */
export const skillFile = internalQuery({
  args: { userId: v.id("users"), skillId: v.string(), sub: v.string() },
  handler: async (ctx, { userId, skillId, sub }) => {
    const id = ctx.db.normalizeId("skills", skillId);
    const s = id ? await ctx.db.get(id) : null;
    if (!s) return null;
    if (s.spaceId) await assertCan(ctx, userId, s.spaceId, "read");
    else if (s.ownerId !== userId) return null;
    const files = skillFiles(s as Doc<"skills"> & { files?: SkillFile[] });
    return { name: s.name, files: Object.keys(files), content: files[sub] ?? null, declared: !!(s.files ?? []).find((f) => f.name === sub)?.tool };
  },
});

/** An app's files and its list grants with the lists' paths (app.json), for read and edit. */
export const appForPath = internalQuery({
  args: { userId: v.id("users"), appId: v.string() },
  handler: async (ctx, { userId, appId }) => {
    const id = ctx.db.normalizeId("artifacts", appId);
    const art = id ? await ctx.db.get(id) : null;
    if (!art || art.kind !== "app") return null;
    await assertCan(ctx, userId, art.spaceId, "read");
    const app = (await appVersion(ctx, art._id, art.currentVersion))!;
    return { title: art.title, version: art.currentVersion, files: app.files, appJson: await appJsonText(ctx, art, app) };
  },
});

/** An app's app.json as read shows it: its list grants by path, not id, and what it uses. */
export async function appJsonText(ctx: Ctx, art: Doc<"artifacts">, app: NonNullable<Awaited<ReturnType<typeof appVersion>>>): Promise<string> {
  const data: Record<string, unknown> = {};
  for (const [alias, g] of Object.entries(app.data)) {
    const lid = ctx.db.normalizeId("lists", g.listId);
    const list = lid ? await ctx.db.get(lid) : null;
    const sp = list ? await ctx.db.get(list.spaceId) : null;
    const where = !sp ? "" : sp._id === art.spaceId ? "" : `/spaces/${sp.kind === "personal" ? PERSONAL_NAME : sp.name}/`;
    data[alias] = { list: list ? `${where}lists/${segName(list.title)}.table` : "(محذوفة)", write: g.write, read: g.read, ...(g.columns ? { columns: g.columns } : {}), ...(g.sender ? { sender: g.sender } : {}) };
  }
  return JSON.stringify({ data, ...(app.uses ? { uses: app.uses } : {}) }, null, 2);
}

/** A template's fields, for read (fill_template fills it). */
export const templateText = internalQuery({
  args: { userId: v.id("users"), templateId: v.string() },
  handler: async (ctx, { userId, templateId }) => {
    const id = ctx.db.normalizeId("templates", templateId);
    const t = id ? await ctx.db.get(id) : null;
    if (!t) return null;
    await assertCan(ctx, userId, t.spaceId, "read");
    const ver = t.approvedVersion !== undefined ? await ctx.db.query("templateVersions").withIndex("by_template_version", (q) => q.eq("templateId", t._id).eq("version", t.approvedVersion!)).unique() : null;
    return { name: t.name, templateId: t._id as string, version: t.approvedVersion ?? null, fields: ver ? ver.fieldsSchema.map((f) => f.label) : [] };
  },
});

// ---------------------------------------------------------------- the context tree

/** The short tree for the system prompt (plans/20 «The context shows a short tree»). */
/** plans/24 step 5: whether an app is within this turn's reach (toolMode "shell" offers test_app then). */
export async function appsInReach(ctx: QueryCtx, w: Where): Promise<boolean> {
  for (const s of (await reachableSpaces(ctx, w)).slice(0, 50)) {
    const apps = await ctx.db.query("artifacts").withIndex("by_space", (q) => q.eq("spaceId", s.space._id)).filter((q) => q.eq(q.field("kind"), "app")).first();
    if (apps) return true;
  }
  return false;
}

export async function contextTree(ctx: QueryCtx, w: Where): Promise<string> {
  const spaces = await reachableSpaces(ctx, w);
  const here = await hereSpace(ctx, w, spaces);
  const input: TreeInput = { here: null, others: [], me: { skills: [], memory: w.memory !== false, chats: false }, platformSkills: PLATFORM_SKILLS.map((s) => s.name) };
  if (here) {
    const folders: { folder: string; names: string[] }[] = [];
    for (const f of SPACE_FOLDERS) {
      const items = await folderItems(ctx, w, here.space, f);
      folders.push({ folder: f, names: items.map((x) => (f === "apps" || f === "skills" ? `${x.name}/` : f === "lists" ? `${x.name} (${(x.doc as Doc<"lists">).rowCount} صفاً)` : f === "outputs" ? `${x.name} (النسخة ${(x.doc as Doc<"artifacts">).currentVersion})` : x.name)) });
    }
    input.here = { name: here.name, folders };
  }
  for (const s of spaces) {
    if (s === here) continue;
    const files = (await ctx.db.query("files").withIndex("by_space", (q) => q.eq("spaceId", s.space._id)).collect()).filter((f) => f.status === "active").length;
    input.others.push({ name: s.name, files });
  }
  if (!(await sharedChat(ctx, w))) input.me.skills = (await mySkills(ctx, w.userId)).map((s) => `${s.name}/`);
  return renderTree(input);
}

// ---------------------------------------------------------------- writes the general tools do themselves

/**
 * Correcting or removing lines of memory (edit on memory.md). Mine: my own items. A space's: only its
 * managers (a member's line is proposed to them with append, as today). Each changed line keeps its item;
 * a removed line removes its item. Asks first in chat.ts (a card), since there is no «تراجع» for it.
 */
export const editMemory = internalMutation({
  args: {
    userId: v.id("users"),
    scope: v.union(v.literal("user"), v.literal("space")),
    spaceId: v.optional(v.string()),
    change: v.array(v.object({ id: v.string(), text: v.union(v.string(), v.null()) })),
  },
  handler: async (ctx, a) => {
    if (a.scope === "space") {
      const sid = a.spaceId ? ctx.db.normalizeId("spaces", a.spaceId) : null;
      if (!sid) throw new OneBaseError(keyed(msg("srv.workspaceTree.noSpace")));
      const { space } = await assertCan(ctx, a.userId, sid, "read");
      if (!roleAllows(await spaceRoleOf(ctx, a.userId, space), "manage")) throw new OneBaseError(keyed(msg("srv.workspaceTree.spaceMemoryManagers")));
    }
    let changed = 0;
    let removed = 0;
    for (const c of a.change) {
      const id = ctx.db.normalizeId("memories", c.id);
      const m = id ? await ctx.db.get(id) : null;
      const ok = m && (a.scope === "user" ? m.scope === "user" && m.ownerId === a.userId : m.scope === "space" && m.spaceId === a.spaceId);
      if (!m || !ok) throw new OneBaseError(keyed(msg("srv.workspaceTree.memoryLineGone")));
      if (c.text === null) {
        await ctx.db.delete(m._id);
        removed++;
      } else {
        const text = cleanMemory(c.text);
        const secret = secretProblem(text);
        if (secret) throw new OneBaseError(secret);
        await ctx.db.patch(m._id, { text, updatedAt: Date.now() });
        changed++;
      }
      await writeAudit(ctx, { userId: a.userId, action: c.text === null ? "memory.remove" : "memory.update", resourceType: "memory", resourceId: m._id, ...(m.spaceId ? { spaceId: m.spaceId } : {}), detail: { via: "edit" } });
    }
    return { changed, removed };
  },
});

/**
 * Writing a file of one of my own skills (write/edit on /me/skills/<name>/…): SKILL.md sets its
 * instructions (and title and description from its header), any other file is kept beside it. The
 * version it replaces is kept (skillVersions). A new skill starts from SKILL.md. A space's skills are
 * changed by their managers from the screen.
 */
export const writeSkillFile = internalMutation({
  args: { userId: v.id("users"), name: v.string(), sub: v.string(), content: v.string() },
  handler: async (ctx, { userId, name, sub, content }) => {
    const own = await mySkills(ctx, userId);
    const s = own.find((x) => x.name === name);
    const file = sub.trim().replace(/^\/+/, "");
    if (!file || file.includes("..")) throw new OneBaseError(keyed(msg("srv.workspaceTree.badFileName")));
    const head = /^---\n([\s\S]*?)\n---\n?/.exec(content);
    const meta: Record<string, string> = {};
    for (const line of (head?.[1] ?? "").split("\n")) {
      const m = /^(\w+):\s*(.*)$/.exec(line.trim());
      if (m) meta[m[1]!] = m[2]!.trim();
    }
    const body = head ? content.slice(head[0].length).trim() : content.trim();
    const now = Date.now();
    if (!s) {
      if (file !== "SKILL.md") throw new OneBaseError(keyed(msg("srv.workspaceTree.noSkill", { name })));
      if (!NAME_RE.test(name)) throw new OneBaseError(keyed(msg("srv.workspaceTree.skillName")));
      if (!body) throw new OneBaseError(keyed(msg("srv.workspaceTree.writeInstructions")));
      const id = await ctx.db.insert("skills", { ownerId: userId, name, title: (meta.title || name).slice(0, 80), description: (meta.description ?? "").slice(0, 300), instructions: body, source: "chat", uses: 0, createdAt: now, updatedAt: now, version: 1 });
      await snapshotSkill(ctx, id, userId);
      await writeAudit(ctx, { userId, action: "skill.create", resourceType: "skill", resourceId: id, detail: { name, via: "write" } });
      return { id: id as string, created: true, version: 1 };
    }
    await snapshotSkill(ctx, s._id, s.ownerId, true);
    const version = (s.version ?? 1) + 1;
    if (file === "SKILL.md") {
      if (!body) throw new OneBaseError(keyed(msg("srv.workspaceTree.writeInstructions")));
      await ctx.db.patch(s._id, { instructions: body, ...(meta.title ? { title: meta.title.slice(0, 80) } : {}), ...(meta.description !== undefined ? { description: meta.description.slice(0, 300) } : {}), version, updatedAt: now });
    } else {
      const files = (s.files ?? []) as SkillFile[];
      const old = files.find((f) => f.name === file);
      if (old?.tool) throw new OneBaseError(keyed(msg("srv.workspaceTree.madeTool", { file })));
      const kind: SkillFile["kind"] = file.endsWith(".py") ? "script" : "reference";
      const next = [...files.filter((f) => f.name !== file), { name: file, kind, content }];
      if (next.length > 20) throw new OneBaseError(keyed(msg("srv.workspaceTree.maxFiles", { limit: 20 })));
      await ctx.db.patch(s._id, { files: next, version, updatedAt: now });
    }
    await snapshotSkill(ctx, s._id, userId);
    await writeAudit(ctx, { userId, action: "skill.update", resourceType: "skill", resourceId: s._id, detail: { name, file, version, via: "write" } });
    return { id: s._id as string, created: false, version };
  },
});

/** Whether the turn's thread is one the user may write in (the general tools' own writes check it). */
export async function mayWriteThread(ctx: Ctx, userId: Id<"users">, threadId?: string) {
  if (!threadId) return true;
  const meta = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", threadId)).unique();
  return !meta || (await threadAllows(ctx, userId, meta, "write"));
}
