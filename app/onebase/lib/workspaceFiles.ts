// plans/24 step 2: the workspace as files. A sandbox session's /workspace holds plan 20's tree as real
// files, for one person (or agent member) in one turn's scope: what they may read, nothing else. This
// file is the pure side (names on disk, the derived text files, the size cap, README.md) and the sync
// before each command (`syncWorkspace`); workspaceFiles.ts lists the tree from the database, reusing
// workspaceTree.ts's names and access.ts's checks (it decides no access of its own).
//
//   spaces/<space>/files/<name>          the uploaded bytes (read only)
//   spaces/<space>/files/<name>.md       beside a PDF, Word file or scanned image: the text already
//                                        extracted for search (chunks; no new extraction)
//   spaces/<space>/lists/<name>.csv      a live list's rows (id, then the columns)
//   spaces/<space>/outputs/<name>.<ext>  an output's latest version (.md .html .slides.md .csv)
//   spaces/<space>/apps/<name>/…         an app's files and app.json
//   spaces/<space>/skills/<name>/…       the space's skills (read only)
//   spaces/<space>/memory.md             the space's memory, one fact a line (memory on)
//   me/memory.md · me/tasks.md · me/skills/<name>/…   mine (never in a shared chat)
//   skills/<name>/…                      the platform's skills (read only)
//   chat/this.md                         this chat (read only)
//   README.md                            the tree, in plain English for the model
//
// Every derived file is rendered deterministically from what it shows (no clock, no ids that change),
// so its sha256 is the same between commands until the thing itself changes, and the runner writes
// nothing. Before each command the app sends the whole list by path and sha256 (`complete`: a file the
// person lost is removed), with bytes only for what the session lacks.

import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { RUN_LIMITS } from "../tools/run_analysis";
import { keyed, msg } from "./say";
import { SessionsUnavailable, syncWorkspaceFiles, WorkspaceFilesMissing, type WorkspaceFileReq } from "./sandboxClient";
import { shellReady, UPDATE_COMMAND } from "./sandboxHealth";

export type WorkspaceKind = "file" | "fileText" | "list" | "output" | "appFile" | "skillFile" | "memory" | "tasks" | "chat" | "platformSkill" | "readme";

/** One file of /workspace. `source` names what it shows (`file:<id>`, `list:<id>`…); `text` is a
 *  derived file's content when it was rendered (dropped when the session already has those bytes). */
export type WorkspaceEntry = {
  path: string;
  sha256: string | null;
  size: number;
  kind: WorkspaceKind;
  source: string;
  spaceId?: string;
  storageId?: string;
  /** What a derived text's content follows (fileText: the file's version and index), so an unchanged
   *  one isn't read again. Uploads: `storage:<id>`. */
  key?: string;
  text?: string;
};

/** What the session record keeps of each synced file. */
export type HeldEntry = { path: string; sha256: string; size: number; key?: string };

const MB = 1024 * 1024;

/** SANDBOX_WORKSPACE_MB: what /workspace may hold (the runner reads the same variable; default 200). */
export function workspaceCapBytes(): number {
  const n = Number(process.env.SANDBOX_WORKSPACE_MB);
  return (Number.isFinite(n) && n > 0 ? n : 200) * MB;
}

export const sha256Hex = (data: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
export const byteSize = (text: string) => Buffer.byteLength(text, "utf8");

/** Storage keeps sha256 in base64; the runner wants hex. Null when it isn't one. */
export function hexOfStoredSha(b64: string | null | undefined): string | null {
  if (!b64) return null;
  if (/^[0-9a-f]{64}$/.test(b64)) return b64;
  const buf = Buffer.from(b64, "base64");
  return buf.length === 32 ? buf.toString("hex") : null;
}

// ---------------------------------------------------------------- names on disk

/** Bytes a name may take on disk (the runner refuses past 255; room is left for " (2)" and ".md"). */
const SEG_MAX = 200;
const PATH_MAX = 1000;

/**
 * A name (as the tree shows it) as one path segment on disk: "/" and "\" become "-" (plan 20), control
 * characters go, "." and ".." can't be a name, and a long name is cut keeping its extension.
 */
export function diskSeg(name: string): string {
  let s = String(name ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[/\\]/g, "-")
    .trim();
  if (/^\.*$/.test(s)) s = s.replace(/\./g, "_") || "_";
  if (byteSize(s) <= SEG_MAX) return s;
  const ext = /(\.slides\.md|\.[^.\s]{1,10}(\.md)?)$/i.exec(s)?.[0] ?? "";
  const chars = [...s.slice(0, s.length - ext.length)];
  while (chars.length && byteSize(chars.join("") + "…" + ext) > SEG_MAX) chars.pop();
  return chars.join("").trimEnd() + "…" + ext;
}

/** Why the runner would refuse this path (its workspacePathError), or null. */
export function pathProblem(p: string): string | null {
  if (!p || p.startsWith("/") || p.includes("\0")) return "not a relative path";
  if (byteSize(p) > PATH_MAX) return "too long";
  const parts = p.split("/");
  if (parts.some((x) => x === "" || x === "." || x === "..")) return "outside /workspace";
  if (parts.some((x) => byteSize(x) > 255)) return "a name is too long";
  if (parts[0] === ".tmp") return "the scratch folder";
  return null;
}

/** `a/b/c.md` with " (2)" before its extension. */
function numbered(path: string, n: number): string {
  const i = path.lastIndexOf("/");
  const dir = path.slice(0, i + 1);
  const name = path.slice(i + 1);
  const ext = /(\.slides\.md|\.[^.\s]{1,10})$/i.exec(name)?.[0] ?? "";
  return `${dir}${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

/**
 * The last pass over the list, in its order: a path taken twice gets " (2)" (an upload named like the
 * text beside another file), a path that is also another's folder is dropped, and a path the runner
 * would refuse is dropped, so one odd name never stops the whole sync.
 */
export function finalizePaths<T extends { path: string }>(entries: T[]): T[] {
  const taken = new Set<string>();
  const dirs = new Set<string>();
  const out: T[] = [];
  for (const e of entries) {
    let path = e.path;
    for (let n = 2; taken.has(path) || dirs.has(path); n++) path = numbered(e.path, n);
    if (pathProblem(path)) continue;
    const parts = path.split("/");
    const parents = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
    if (parents.some((d) => taken.has(d))) continue;
    taken.add(path);
    for (const d of parents) dirs.add(d);
    out.push(path === e.path ? e : { ...e, path });
  }
  return out;
}

// ---------------------------------------------------------------- derived files

function csvCell(x: unknown): string {
  const s = x === null || x === undefined ? "" : String(x);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * A live list as CSV: `id` (the row's short id, r<n>, as plan 20's read gives it), then the columns by
 * name. A person is their name, a tick true/false, the rest as stored. Rows in the list's order.
 */
export function listCsv(columns: { key: string; name: string; type: string }[], rows: { order: number; cells: Record<string, unknown> }[], people: Map<string, string>): string {
  const lines = [["id", ...columns.map((c) => c.name)].map(csvCell).join(",")];
  for (const r of [...rows].sort((a, b) => a.order - b.order)) {
    const cells = columns.map((c) => {
      const v = r.cells[c.key];
      if (c.type === "check") return v ? "true" : "false";
      if (v === null || v === undefined) return "";
      if (c.type === "person") return people.get(String(v)) ?? "";
      return v;
    });
    lines.push([`r${r.order}`, ...cells].map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

/**
 * A document's extracted text from its search chunks, in order, with `[page N]` where a new page
 * starts. A long paragraph's chunks share ~150 characters (lib/chunk.ts); that overlap is dropped.
 */
export function extractedText(chunks: { text: string; page?: number }[]): string {
  const out: string[] = [];
  let prev = "";
  let page: number | undefined;
  for (const c of chunks) {
    let t = c.text;
    for (let k = Math.min(400, prev.length, t.length); k >= 20; k--) {
      if (prev.endsWith(t.slice(0, k))) {
        t = t.slice(k).replace(/^\s+/, "");
        break;
      }
    }
    if (c.page !== undefined && c.page !== page) {
      out.push(`${out.length ? "\n" : ""}[page ${c.page}]`);
      page = c.page;
    }
    if (t.trim()) out.push(t.trim());
    prev = c.text;
  }
  return out.join("\n\n") + "\n";
}

/** This chat word for word: each message with its number and who wrote it (person or assistant). */
export function chatMarkdown(msgs: { role: string; text: string }[]): string {
  if (!msgs.length) return "(no messages yet)\n";
  return msgs.map((m, i) => `## ${i + 1} · ${m.role === "user" ? "person" : "assistant"}\n\n${m.text.trim()}\n`).join("\n");
}

/** One fact a line. */
export const memoryText = (lines: string[]) => (lines.length ? lines.map((l) => l.replace(/\s*\n\s*/g, " ").trim()).join("\n") + "\n" : "");

/** The workspace's offset from UTC in minutes (ONESPACE_TZ_OFFSET_MIN, default +180 = Asia/Riyadh), as schedules use. */
export const workspaceOffsetMin = () => Number(process.env.ONESPACE_TZ_OFFSET_MIN ?? 180);

/**
 * spaces/<s>/tasks.md: a space's tasks, plain, for grep and pandas alike. Open ones first by due date,
 * then done ones; a past due date on an open task says "overdue" (computed for `now`'s day in workspace time).
 */
export function spaceTasksText(rows: { title: string; status: string; priority: string; due: number | null; assignees: string[]; id: string; created: number }[], now: number, offsetMin = workspaceOffsetMin()): string {
  // Days in workspace time (schedules.ts's ONESPACE_TZ_OFFSET_MIN), not UTC: past midnight in Riyadh is the next day.
  const day = (t: number) => new Date(t + offsetMin * 60_000).toISOString().slice(0, 10);
  const today = day(now);
  const sorted = [...rows].sort((x, y) => Number(x.status === "done") - Number(y.status === "done") || (x.due ?? Infinity) - (y.due ?? Infinity) || x.created - y.created || (x.id < y.id ? -1 : 1));
  const open = sorted.filter((r) => r.status !== "done").length;
  const lines = sorted.slice(0, 300).map((r) => {
    const late = r.status !== "done" && r.due !== null && day(r.due) < today;
    return ["- " + r.title.replace(/\s+/g, " "), `status: ${r.status}`, `priority: ${r.priority}`, r.due !== null ? `due: ${day(r.due)}${late ? " (overdue)" : ""}` : "due: none", `assigned: ${r.assignees.filter(Boolean).join(", ") || "nobody"}`, `taskId: ${r.id}`].join(" | ");
  });
  return [`# Tasks (${open} open, ${rows.length - open} done; today ${today}; read only — change a task with update_task)`, "", ...(lines.length ? lines : ["(no tasks)"]), ...(rows.length > 300 ? ["", `(first 300 of ${rows.length})`] : [])].join("\n") + "\n";
}

/** `heldBack`: sensitive spaces in the turn's scope left out because nobody picked them (their names). */
export type ReadmeInfo = { spaces: string[]; me: boolean; memory: boolean; chat: boolean; heldBack?: string[] };

/** README.md's section on the `onespace` command (plans/24 step 4, image 9). */
const ONESPACE_HELP = [
  "",
  "The onespace command (each call is checked as you; JSON out, --text for plain):",
  '- onespace search "<query>" [--space <name>] [--limit N]   search by meaning; results carry their path here',
  "- onespace connector list                                   the connectors you may use, with their tools",
  "- onespace connector <connector> <tool> '<json>'            call one (a write may wait for approval as a card)",
  "- onespace get <path>                                       fetch a file listed as not loaded",
  "- python <skill folder>/<script>.py '<json>'                run a skill's script (a made tool) with its arguments",
];

/** /workspace/README.md: the tree and what is read only, plain, for the model. */
export function readmeText(info: ReadmeInfo, skipped: { path: string; size: number }[], capBytes: number): string {
  const lines = [
    "# /workspace",
    "",
    "The files you may read in this chat, as files. What you can't read isn't here.",
    "",
    "spaces/<space>/files/            uploaded files (read only)",
    "spaces/<space>/files/<name>.md   beside a PDF, Word file or scanned image: its text (use grep here)",
    "spaces/<space>/lists/<name>.csv  live lists; the id column names each row",
    "spaces/<space>/outputs/          outputs, latest version (.md .html .slides.md .csv)",
    "spaces/<space>/apps/<name>/      an app's files and app.json",
    "spaces/<space>/skills/<name>/    the space's skills (read only)",
    "spaces/<space>/tasks.md         the space's tasks: status, due date (overdue marked), who (read only)",
  ];
  if (info.memory) lines.push("spaces/<space>/memory.md        the space's memory, one fact a line");
  if (info.me) {
    if (info.memory) lines.push("me/memory.md                     my memory, one fact a line");
    lines.push("me/tasks.md                      my tasks (read only)", "me/skills/<name>/                my skills");
  }
  lines.push("skills/<name>/                   the platform's skills (read only)");
  if (info.chat) lines.push("chat/this.md                     this chat (read only)");
  lines.push(".tmp/                            scratch space; never kept", "");
  const readOnly = ["files/", "skills/ (here and in each space)", "tasks.md", ...(info.me ? ["me/tasks.md"] : []), ...(info.chat ? ["chat/this.md"] : []), "this README"];
  lines.push(`Read only: ${readOnly.slice(0, -1).join(", ")} and ${readOnly.at(-1)}. A change there is not kept.`);
  lines.push("", "Spaces here:", ...(info.spaces.length ? info.spaces.map((s) => `- spaces/${s}/`) : ["- (none)"]));
  if (info.heldBack?.length) lines.push("", "Sensitive spaces not loaded here (their data loads only in a chat in that space, or when the person picks it with @):", ...info.heldBack.map((s) => `- ${s}`));
  if (skipped.length) {
    lines.push("", `Not loaded (over the ${Math.round(capBytes / MB)} MB limit of /workspace); run \`onespace get <path>\` to fetch one:`);
    for (const s of skipped) lines.push(`- ${s.path} (${(s.size / MB).toFixed(1)} MB)`);
  }
  lines.push(...ONESPACE_HELP);
  return lines.join("\n") + "\n";
}

/**
 * The size cap: while the files are over `capBytes`, the largest uploaded file is left out (the
 * largest first, then by path). Derived text is never left out: it is what grep needs, and small.
 * `pinned` (uploads `onespace get` fetched into this session) are left out only after every other one.
 */
export function capWorkspace<T extends { path: string; size: number; kind: string }>(entries: T[], capBytes: number, pinned: ReadonlySet<string> = new Set()): { kept: T[]; skipped: T[] } {
  let total = entries.reduce((n, e) => n + e.size, 0);
  if (total <= capBytes) return { kept: entries, skipped: [] };
  const uploads = entries.filter((e) => e.kind === "file").sort((a, b) => Number(pinned.has(a.path)) - Number(pinned.has(b.path)) || b.size - a.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const skip = new Set<T>();
  for (const e of uploads) {
    if (total <= capBytes) break;
    skip.add(e);
    total -= e.size;
  }
  return { kept: entries.filter((e) => !skip.has(e)), skipped: entries.filter((e) => skip.has(e)) };
}

// ---------------------------------------------------------------- the sync before each command

/** A turn's scope: its spaces (readable ∩ the agent's scope ∩ the chips), chosen files, and whether memory is on. */
export type WorkspaceScope = { spaceIds: string[]; fileIds?: string[]; memory?: boolean; chosenSpaceIds?: string[] };

/** A space as /workspace holds it: its folder on disk (spaces/<seg>/), its name in plan 20's tree, its id. */
export type WorkspaceSpace = { seg: string; name: string; spaceId: string };

/** What a synced path shows (no content): plans/24 step 3 maps a command's changes back with it. */
export type SyncedEntry = { path: string; sha256: string; kind: WorkspaceKind; source: string; spaceId?: string };

export type WorkspaceSync = {
  /** Files /workspace holds now (the runner's count). */
  synced: number;
  added: string[];
  replaced: string[];
  removed: string[];
  /** Uploaded files left out by the size cap (README.md lists them). */
  skipped: { path: string; size: number }[];
  /** What /workspace holds now, in bytes. */
  bytes: number;
  session: "new" | "continued";
  /** The app knew a session under this key and the runner started a new one. */
  restarted: boolean;
  /** Spaces whose content is in /workspace (the session ends when one of them changes access). */
  spaceIds: string[];
  /** Of those, the sensitive ones. */
  sensitiveSpaceIds: string[];
  /** Each space's folder on disk and its tree name. */
  spaces: WorkspaceSpace[];
  /** Every path sent, with what it shows and its sha256: what the command runs on. */
  entries: SyncedEntry[];
};

type Listed = { entries: WorkspaceEntry[]; held: HeldEntry[]; fetched: string[]; readme: ReadmeInfo; spaceIds: string[]; sensitiveSpaceIds: string[]; spaces: WorkspaceSpace[] };

/**
 * Before each command: makes the session's /workspace match what this person may read now in this
 * turn's scope. Sends every path with its sha256 and `complete` (so a file they lost is removed), with
 * bytes only for what the session record says the session lacks; a 409 (the session restarted, or
 * the record is stale) sends the missing ones' bytes. Over SANDBOX_WORKSPACE_MB the largest uploads
 * are left out and README.md lists them. For step 3's `bash`.
 */
export async function syncWorkspace(ctx: ActionCtx, a: { userId: Id<"users">; sessionKey: string; scope: WorkspaceScope; threadId?: string }): Promise<WorkspaceSync> {
  if (!(await shellReady())) throw new SessionsUnavailable("sessionsUnsupported", keyed(msg("sandbox.outOfDate", { command: UPDATE_COMMAND })));
  const args = { userId: a.userId, spaceIds: a.scope.spaceIds.map(String), ...(a.scope.fileIds ? { fileIds: a.scope.fileIds.map(String) } : {}), ...(a.scope.memory !== undefined ? { memory: a.scope.memory } : {}), ...(a.scope.chosenSpaceIds?.length ? { chosenSpaceIds: a.scope.chosenSpaceIds.map(String) } : {}), ...(a.threadId ? { threadId: a.threadId } : {}) };
  const listed = (await ctx.runQuery(internal.workspaceFiles.list, { ...args, sessionKey: a.sessionKey })) as Listed;

  // Bytes of uploads, read once per sync and only when needed (a hash storage lacks, or the session lacks them).
  const bytes = new Map<string, Uint8Array>();
  const uploadBytes = async (e: WorkspaceEntry) => {
    const had = bytes.get(e.storageId!);
    if (had) return had;
    const blob = await ctx.storage.get(e.storageId! as Id<"_storage">);
    if (!blob) throw new Error(`missing stored bytes for ${e.path}`);
    const b = new Uint8Array(await blob.arrayBuffer());
    bytes.set(e.storageId!, b);
    return b;
  };
  const entries: WorkspaceEntry[] = [];
  for (const e of listed.entries) {
    if (e.sha256 === null && e.storageId) {
      const b = await uploadBytes(e);
      entries.push({ ...e, sha256: sha256Hex(b), size: b.length });
    } else entries.push(e);
  }

  // The cap, with README.md counted in it.
  const cap = workspaceCapBytes();
  const pinned = new Set(listed.fetched ?? []);
  let { kept, skipped } = capWorkspace(entries, cap, pinned);
  let readme = readmeText(listed.readme, skipped, cap);
  while (kept.reduce((n, e) => n + e.size, 0) + byteSize(readme) > cap && kept.some((e) => e.kind === "file")) {
    ({ kept, skipped } = capWorkspace(entries, cap - byteSize(readme) - 1024, pinned));
    readme = readmeText(listed.readme, skipped, cap);
  }
  const all: WorkspaceEntry[] = [...kept, { path: "README.md", sha256: sha256Hex(readme), size: byteSize(readme), kind: "readme", source: "readme", text: readme }];

  // What the session is known to hold (by path, and any path's bytes: the runner copies by sha256).
  const heldAt = new Map(listed.held.map((h) => [h.path, h.sha256]));
  const heldShas = new Set(listed.held.map((h) => h.sha256));
  const b64 = async (paths: Set<string>): Promise<Map<string, WorkspaceFileReq>> => {
    const out = new Map<string, WorkspaceFileReq>();
    const derived = all.filter((e) => paths.has(e.path) && e.kind !== "file" && e.text === undefined).map((e) => e.path);
    const texts = derived.length ? ((await ctx.runQuery(internal.workspaceFiles.contents, { ...args, paths: derived })) as { path: string; text: string }[]) : [];
    const textOf = new Map(texts.map((t) => [t.path, t.text]));
    for (const e of all) {
      if (!paths.has(e.path)) continue;
      if (e.kind === "file") {
        const b = await uploadBytes(e);
        out.set(e.path, { path: e.path, sha256: sha256Hex(b), b64: Buffer.from(b).toString("base64") });
        continue;
      }
      const text = e.text ?? textOf.get(e.path);
      if (text === undefined) continue; // gone since the list (it will be on the next sync)
      // Rendered again: if it changed in between, these bytes and their hash are what is sent.
      const sha = sha256Hex(text);
      e.sha256 = sha;
      e.size = byteSize(text);
      out.set(e.path, { path: e.path, sha256: sha, b64: Buffer.from(text, "utf8").toString("base64") });
    }
    return out;
  };
  // A derived file asked for again that is gone since the list is left out (the next sync has it right).
  const dropped = new Set<string>();
  let data = new Map<string, WorkspaceFileReq>();
  const withBytes = async (paths: string[]) => {
    const got = await b64(new Set(paths));
    for (const p of paths) if (!got.has(p)) dropped.add(p);
    data = new Map([...data, ...got]);
  };
  const request = () => ({
    files: all.filter((e) => !dropped.has(e.path)).map((e) => data.get(e.path) ?? { path: e.path, sha256: e.sha256! }),
    complete: true,
    limits: { memoryMb: RUN_LIMITS.memoryMb, cpus: RUN_LIMITS.cpus, pids: RUN_LIMITS.pids, outputMb: RUN_LIMITS.outputMb },
  });
  await withBytes(all.filter((e) => heldAt.get(e.path) !== e.sha256 && !heldShas.has(e.sha256!)).map((e) => e.path));
  let res;
  try {
    res = await syncWorkspaceFiles(a.sessionKey, request());
  } catch (err) {
    if (!(err instanceof WorkspaceFilesMissing)) throw err;
    // The session restarted, or the record was stale: send what it lacks, with its bytes.
    await withBytes(err.missing);
    try {
      res = await syncWorkspaceFiles(a.sessionKey, request());
    } catch (err2) {
      if (!(err2 instanceof WorkspaceFilesMissing)) throw err2;
      // It restarted again in between: everything with its bytes.
      await withBytes(all.map((e) => e.path));
      res = await syncWorkspaceFiles(a.sessionKey, request());
    }
  }
  const sent = all.filter((e) => !dropped.has(e.path));
  const written = new Set([...res.added, ...res.replaced]);
  const loaded = new Map<string, string[]>();
  for (const e of sent) if (e.spaceId && listed.sensitiveSpaceIds.includes(e.spaceId) && written.has(e.path)) loaded.set(e.spaceId, [...(loaded.get(e.spaceId) ?? []), e.path]);
  const { restarted } = (await ctx.runMutation(internal.workspaceFiles.synced, {
    key: a.sessionKey,
    userId: a.userId,
    ...(a.threadId ? { threadId: a.threadId } : {}),
    session: res.session,
    entries: sent.map((e) => ({ path: e.path, sha256: e.sha256!, size: e.size, ...(e.key ? { key: e.key } : {}) })),
    skipped: skipped.map((e) => e.path),
    bytes: res.workspaceBytes,
    spaceIds: listed.spaceIds as Id<"spaces">[],
    loaded: [...loaded].map(([spaceId, paths]) => ({ spaceId: spaceId as Id<"spaces">, paths })),
  })) as { restarted: boolean };
  return {
    synced: res.workspaceFiles,
    added: res.added,
    replaced: res.replaced,
    removed: res.removed,
    skipped: skipped.map((e) => ({ path: e.path, size: e.size })),
    bytes: res.workspaceBytes,
    session: res.session,
    restarted,
    spaceIds: listed.spaceIds,
    sensitiveSpaceIds: listed.sensitiveSpaceIds,
    spaces: listed.spaces,
    entries: sent.map((e) => ({ path: e.path, sha256: e.sha256!, kind: e.kind, source: e.source, ...(e.spaceId ? { spaceId: e.spaceId } : {}) })),
  };
}
