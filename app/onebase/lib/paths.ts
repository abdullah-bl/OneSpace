// plans/20: the workspace as one path tree, read and changed by a few general tools (ls, read,
// search, write, edit, run, skill, share). Pure functions only: how a path is split, which kind of
// thing it names (from its folder and extension, never from an argument), and the one table that says,
// for each kind and operation, which existing tool does the work. Tiers, delegation, undo and the
// audit all read the operation from that table (through the existing tool it names), so a general
// call is checked exactly like the call it stands for.
//
// The database side (resolving a name to an id, listing a folder, the context tree) is
// workspaceTree.ts; the tools are tools/general/*.

import { foldLetters } from "./arabic";

export const GENERAL_TOOLS = ["ls", "read", "search", "write", "edit", "run", "skill", "share"] as const;
export type GeneralTool = (typeof GENERAL_TOOLS)[number];
export const isGeneral = (name: string): name is GeneralTool => (GENERAL_TOOLS as readonly string[]).includes(name);

/** Kinds of thing a path can name. */
export type Kind =
  | "file" // an uploaded file (read only)
  | "list" // a live list, lists/<name>.table
  | "output" // an output, outputs/<name>.md|.html|.slides.md|.csv
  | "appFile" // a file of an app, apps/<name>/<file>
  | "skillFile" // a skill's file, skills/<name>/SKILL.md or another file beside it
  | "memory" // memory.md (mine under /me, a space's under its folder)
  | "recordSet" // records/<set>.table (read only; propose_record_set makes one)
  | "template" // templates/<name> (read only; fill_template fills one)
  | "tasks" // /me/tasks.md
  | "myRecords" // /me/records.md
  | "chat" // /chat/this.md
  | "platformSkill"; // /skills/<name>/… (the platform's own skills, read only)

/** What a general call does to its path. */
export type Op = "read" | "create" | "replace" | "append" | "edit" | "remove" | "run" | "share";

/** The delegation vocabulary's kind of thing (lib/delegationRules.ts THINGS) a kind of path is. */
type Thing = "output" | "list" | "memory" | "skill" | "record" | "official" | null;

type Row = {
  /** What a refused write says, when nothing may change it. */
  readOnly?: string;
  thing: Thing;
  /** Operation → the existing tool that does it ("self": the general tool does it itself). */
  ops: Partial<Record<Op, string>>;
};

/**
 * The table: path kind → operation → existing function. A general write is lowered to the tool this
 * names (tools/general/lower.ts), and from there tiers.resolve, delegation (stepsOf), «نفّذ»,
 * «تراجع» and the audit run exactly as for that tool.
 */
export const PATH_TABLE: Record<Kind, Row> = {
  file: { thing: null, ops: { read: "read_file", run: "python" }, readOnly: "الملفات المرفوعة للقراءة فقط؛ اكتب في outputs/" },
  list: { thing: "list", ops: { read: "read_list", create: "create_list", append: "update_list", edit: "update_list", remove: "update_list" } },
  output: { thing: "output", ops: { read: "self", create: "create_artifact", replace: "update_artifact", append: "update_artifact", edit: "update_artifact", share: "publish_output" } },
  appFile: { thing: "output", ops: { read: "read_app", create: "write_app", replace: "write_app", append: "write_app", edit: "write_app", run: "test_app", share: "publish_output" } },
  skillFile: { thing: "skill", ops: { read: "self", create: "create_skill", replace: "create_skill", edit: "create_skill", run: "run_tool" } },
  memory: { thing: "memory", ops: { read: "self", append: "remember", edit: "self", remove: "self" } },
  recordSet: { thing: "record", ops: { read: "query_records" }, readOnly: "مجموعات السجلات للقراءة فقط؛ تنشئها propose_record_set" },
  template: { thing: "official", ops: { read: "self" }, readOnly: "القوالب المعتمدة للقراءة فقط؛ تملؤها fill_template" },
  tasks: { thing: null, ops: { read: "read_tasks" }, readOnly: "المهام للقراءة فقط هنا" },
  myRecords: { thing: null, ops: { read: "my_records" }, readOnly: "سجلاتي للقراءة فقط" },
  chat: { thing: null, ops: { read: "read_chat" }, readOnly: "نص المحادثة للقراءة فقط" },
  platformSkill: { thing: null, ops: { read: "self", run: "export_document" }, readOnly: "مهارات المنصة للقراءة فقط" },
};

/** The existing tool for this kind and operation, or null when the kind doesn't take it. */
export function toolFor(kind: Kind, op: Op): string | null {
  return PATH_TABLE[kind].ops[op] ?? null;
}

/** Why this kind can't take this operation, in words the model acts on. */
export function refusalFor(kind: Kind, op: Op): string {
  const row = PATH_TABLE[kind];
  if (op !== "read" && row.readOnly) return row.readOnly;
  if (op === "run") return "هذا المسار لا يُشغَّل: run يأخذ سكربت .py في مهارة، أو تطبيقاً (apps/<الاسم>)، أو code";
  if (op === "append") return "لا يُضاف إلى هذا المسار سطر؛ استخدم edit أو write";
  return "هذا المسار لا يقبل هذه العملية";
}

// ---------------------------------------------------------------- paths

export type Scope = { at: "space"; space: string | null } | { at: "me" } | { at: "chat" } | { at: "platform" };
export type Parsed = { scope: Scope; segs: string[] };

/** Folders a space has, in the order ls shows them. */
export const SPACE_FOLDERS = ["files", "lists", "outputs", "apps", "records", "templates", "skills"] as const;

/** Splits a path. A path without a leading / is under this chat's space (`space: null`). */
export function parsePath(raw: string): Parsed {
  const p = String(raw ?? "").trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  const abs = p.startsWith("/");
  const segs = p.split("/").map((s) => s.trim()).filter((s) => s && s !== ".");
  if (!abs) return { scope: { at: "space", space: null }, segs };
  const [head, ...rest] = segs;
  if (head === "me") return { scope: { at: "me" }, segs: rest };
  if (head === "chat") return { scope: { at: "chat" }, segs: rest };
  if (head === "skills") return { scope: { at: "platform" }, segs: rest };
  if (head === "spaces") {
    const [space, ...more] = rest;
    return { scope: { at: "space", space: space ?? null }, segs: space ? more : [] };
  }
  // "/التدريب/lists/…": a space named at the root, as the context tree shows it.
  if (head) return { scope: { at: "space", space: head }, segs: rest };
  return { scope: { at: "space", space: null }, segs: [] };
}

/** The kind a parsed path names, or "folder" for a folder, or null when nothing can be there. */
export function kindOf(p: Parsed): Kind | "folder" | null {
  const s = p.segs;
  switch (p.scope.at) {
    case "chat":
      return s.length === 0 ? "folder" : s.length === 1 && /^this(\.md)?$/i.test(s[0]!) ? "chat" : null;
    case "platform":
      return s.length <= 1 ? "folder" : "platformSkill";
    case "me":
      if (!s.length) return "folder";
      if (s.length === 1) {
        const f = s[0]!.toLowerCase();
        if (f === "memory.md" || f === "memory") return "memory";
        if (f === "tasks.md" || f === "tasks") return "tasks";
        if (f === "records.md" || f === "records") return "myRecords";
        if (f === "skills") return "folder";
        return null;
      }
      if (s[0] === "skills") return "skillFile";
      return null;
    case "space": {
      if (!s.length) return "folder";
      const [folder, ...rest] = s;
      const f = folder!.toLowerCase();
      if (f === "memory.md" || f === "memory") return rest.length ? null : "memory";
      if (!rest.length) return (SPACE_FOLDERS as readonly string[]).includes(f) ? "folder" : null;
      if (f === "files") return "file";
      if (f === "lists") return "list";
      if (f === "outputs") return "output";
      if (f === "records") return "recordSet";
      if (f === "templates") return "template";
      if (f === "apps") return rest.length === 1 ? "folder" : "appFile";
      if (f === "skills") return rest.length === 1 ? "folder" : "skillFile";
      return null;
    }
  }
}

/** The kind a path string names (pure: folder and extension only). */
export const kindOfPath = (path: string) => kindOf(parsePath(path));

/** Output kinds by extension: `.slides.md` before `.md`. */
export function outputKindOf(name: string): "markdown" | "html" | "slides" | "table" | null {
  const n = name.toLowerCase();
  if (n.endsWith(".slides.md")) return "slides";
  if (n.endsWith(".md")) return "markdown";
  if (n.endsWith(".html") || n.endsWith(".htm")) return "html";
  if (n.endsWith(".csv")) return "table";
  return null;
}

export const OUTPUT_EXT: Record<string, string> = { markdown: ".md", html: ".html", slides: ".slides.md", table: ".csv", app: "/" };

/** A name as a path segment: a "/" in it is shown as "-". */
export const segName = (name: string) => name.replace(/[/\\]/g, "-").trim();

/** Without its extension (`.slides.md`, `.table`, `.md`…). */
export function stripExt(name: string): string {
  return name.replace(/\.slides\.md$/i, "").replace(/\.(table|md|html?|csv|txt|json|py)$/i, "");
}

/** Names as the user sees them, one per item, made unique with " (2)", " (3)" in the given order. */
export function uniqueNames<T>(items: T[], name: (x: T) => string): Map<T, string> {
  const seen = new Map<string, number>();
  const out = new Map<T, string>();
  for (const it of items) {
    const base = segName(name(it)) || "بلا عنوان";
    const k = foldName(base);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.set(it, n === 1 ? base : `${base} (${n})`);
  }
  return out;
}

/** Folding for comparing names: hamza forms, ة/ه, ى/ي, diacritics, case and spaces. */
export function foldName(s: string): string {
  return foldLetters(s).replace(/[\s_\-–—]+/g, " ").trim();
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 99;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

export type Match<T> = { hit: T } | { none: true } | { many: T[] };

/**
 * Finds one name in a folder: exact; then folded (hamza, ة/ه, ى/ي, diacritics, spaces, a missing
 * extension); then the one name within a small edit distance. Never more than one candidate.
 */
export function matchName<T>(want: string, items: T[], name: (x: T) => string): Match<T> {
  const w = want.trim();
  const exact = items.filter((x) => name(x) === w);
  if (exact.length === 1) return { hit: exact[0]! };
  if (exact.length > 1) return { many: exact };
  const fw = foldName(w);
  const fws = foldName(stripExt(w));
  const folded = items.filter((x) => foldName(name(x)) === fw || foldName(stripExt(name(x))) === fws);
  if (folded.length === 1) return { hit: folded[0]! };
  if (folded.length > 1) return { many: folded };
  const limit = Math.max(1, Math.min(2, Math.floor(fws.length / 5)));
  const near = items.filter((x) => distance(foldName(stripExt(name(x))), fws) <= limit);
  if (near.length === 1) return { hit: near[0]! };
  return near.length > 1 ? { many: near } : { none: true };
}

/** «لا يوجد. الموجود في lists/: …» */
export function notFound(folder: string, names: string[]): string {
  if (!names.length) return `لا يوجد شيء بهذا الاسم، و${folder} فارغ`;
  const shown = names.slice(0, 30);
  return `لا يوجد. الموجود في ${folder}: ${shown.join(" · ")}${names.length > shown.length ? ` … و${names.length - shown.length} غيرها` : ""}`;
}

// ---------------------------------------------------------------- the operation of a call, for delegation

type StepsOf = (tool: string, args: unknown) => { action: string; thing: string; undo: boolean }[] | null;

/**
 * The operations a general call performs on its path, from the call alone (no database): what
 * delegation reads when a general call reaches it. A `write` that doesn't append may create or replace
 * (both must be allowed); an `edit` of a list or memory that drops lines also removes.
 */
export function opsOf(tool: string, args: unknown): { kind: Kind; ops: Op[] } | null {
  const a = (args ?? {}) as Record<string, unknown>;
  const kind = kindOfPath(String(a.path ?? ""));
  if (tool === "share") {
    const k = kind && kind !== "folder" ? kind : "output";
    return { kind: k, ops: ["share"] };
  }
  if (!kind || kind === "folder") return null;
  switch (tool) {
    case "write":
      return { kind, ops: a.append ? ["append"] : ["create", "replace"] };
    case "edit": {
      const lines = (x: unknown) => String(x ?? "").split("\n").filter((l) => l.trim()).length;
      const drops = (kind === "list" || kind === "memory") && lines(a.replace) < lines(a.find);
      return { kind, ops: drops ? ["edit", "remove"] : ["edit"] };
    }
    case "run":
      return { kind, ops: ["run"] };
    default:
      return { kind, ops: ["read"] };
  }
}

/**
 * Delegation steps for a general call, read from PATH_TABLE: each operation becomes the steps of the
 * existing tool that does it (lib/delegationRules.ts stepsOf), so a rule about "edit lists in «X»"
 * covers `edit("lists/…")` exactly as it covers update_list. Reads have no steps. Null: a call the
 * table doesn't know (asks).
 */
export function generalSteps(tool: string, args: unknown, stepsOf: StepsOf) {
  const o = opsOf(tool, args);
  if (!o) return null;
  const a = (args ?? {}) as Record<string, unknown>;
  const out: { action: string; thing: string; undo: boolean }[] = [];
  for (const op of o.ops) {
    if (op === "read") continue;
    if (tool === "share") {
      const to = a.to;
      out.push(...(stepsOf(Array.isArray(to) ? "notify_colleague" : "publish_output", { audience: to })) ?? []);
      continue;
    }
    const inner = toolFor(o.kind, op);
    if (!inner) return null;
    if (inner === "self") {
      // The general tool does it itself (memory lines, a skill's other files): no «تراجع».
      const thing = PATH_TABLE[o.kind].thing;
      if (!thing) return null;
      out.push({ action: op === "remove" ? "delete" : op === "edit" ? "edit" : "create", thing, undo: false });
      continue;
    }
    const innerArgs: Record<string, unknown> = op === "remove" ? { remove: [1] } : op === "replace" || op === "edit" || op === "append" ? { appId: "x", add: [1] } : {};
    if (o.kind === "memory" && a.scope === "space") innerArgs.scope = "space";
    if (o.kind === "memory" && String(a.path ?? "").startsWith("/spaces/")) innerArgs.scope = "space";
    const steps = stepsOf(inner, innerArgs);
    if (!steps) return null;
    out.push(...steps);
  }
  return out;
}

// ---------------------------------------------------------------- converting an agent's tool list

/**
 * plans/20 step 6: an agent's old tool list as general tools, by the «Replaces» column. Reads are
 * always there; write/edit come with any tool that wrote; run with the ones that ran; share with
 * publishing or telling a colleague. The tools that stay named (fill_template, propose_record_set,
 * connect, run_tool, ask_person, wait_until, tasks) are kept as they are.
 */
export const KEEP_NAMED = ["fill_template", "propose_record_set", "connect", "connector_tools", "run_tool", "ask_person", "wait_until", "create_task", "update_task"];
const WRITES = ["create_artifact", "update_artifact", "create_list", "update_list", "write_app", "create_skill", "remember", "export_document"];
const RUNS = ["python", "run_analysis", "test_app", "run_tool", "export_document"];
const SHARES = ["publish_output", "notify_colleague"];

export function simpleTools(old: Iterable<string>): string[] {
  const have = new Set(old);
  const out = new Set<string>(["ls", "read", "search", "skill"]);
  if (WRITES.some((t) => have.has(t))) {
    out.add("write");
    out.add("edit");
  }
  if (RUNS.some((t) => have.has(t))) out.add("run");
  // plans/24 step 3: the shell comes with running code; what it changes is kept as the writes above allow.
  if (have.has("python") || have.has("run_analysis")) out.add("bash");
  if (SHARES.some((t) => have.has(t))) out.add("share");
  for (const t of KEEP_NAMED) if (have.has(t)) out.add(t);
  return [...out];
}

/**
 * plans/24 step 5: an agent's old tool list as the shell set (toolMode "shell"). The four of Claude
 * Code (`bash`, `read`, `edit`, `write`), and only what isn't a file and leaves the sandbox: `search`,
 * `skill`, `share`, `ask_person` / `wait_until` (a member agent's task), and `fill_template` /
 * `propose_record_set` on the agents that have them. `read`, `search` and `skill` are always there (as
 * in "simple"); `write`/`edit` come with a tool that wrote; `bash` with one that ran code, exported or
 * used a connector (python, run_analysis, run_tool, test_app, export_document, connect all become
 * commands); `share` with
 * publishing or telling a colleague. Two extras, each only when it applies:
 *   - `test_app` (o.apps): the browser test runs on the app server, outside the sandbox, so it stays
 *     a tool, for an agent that may test apps when there is an app to test;
 *   - `create_task` / `update_task` (o.tasks): a member agent on a task hands work on through tasks
 *     (plans/21 rule 8), which are not files it can write.
 * Connectors are `onespace connector …` from bash (the command's bridge runs the same `connect`
 * checks), so `connect` isn't offered and brings `bash`. Everything else keeps working when called by its name
 * (chat.ts), but isn't offered.
 */
export const SHELL_CORE = ["bash", "read", "edit", "write", "search", "skill", "share"] as const;
const SHELL_RUNS = ["python", "run_analysis", "run_tool", "test_app", "export_document", "connect"];
const SHELL_NAMED = ["ask_person", "wait_until", "fill_template", "propose_record_set"];

export function shellToolNames(old: Iterable<string>, o: { apps?: boolean; tasks?: boolean } = {}): string[] {
  const have = new Set(old);
  const out = new Set<string>(["read", "search", "skill"]);
  if (SHELL_RUNS.some((t) => have.has(t))) out.add("bash");
  if (WRITES.some((t) => have.has(t))) {
    out.add("write");
    out.add("edit");
  }
  if (SHARES.some((t) => have.has(t))) out.add("share");
  for (const t of SHELL_NAMED) if (have.has(t)) out.add(t);
  if (o.apps && have.has("test_app")) out.add("test_app");
  if (o.tasks) for (const t of ["create_task", "update_task"]) if (have.has(t)) out.add(t);
  return SHELL_ORDER.filter((t) => out.has(t));
}
const SHELL_ORDER = [...SHELL_CORE, ...SHELL_NAMED, "test_app", "create_task", "update_task"];

/**
 * plans/24 step 5: a path as `bash` sees it in /workspace, as plan 20's tree writes it, so the model can
 * hand `read`, `edit` and `write` the path it just saw on disk: `/workspace/spaces/<s>/lists/x.csv` →
 * `/spaces/<s>/lists/x.table`, `me/memory.md` → `/me/memory.md`, `skills/export/SKILL.md` →
 * `/skills/export/SKILL.md`, `chat/this.md` → `/chat/this.md`, a document's text beside it
 * (`files/x.pdf.md`) → the document (`files/x.pdf`, whose `read` is that text). Anything else is
 * returned as it was (a tree path already, or one under this chat's space).
 */
export function treePath(raw: string): string {
  let p = String(raw ?? "").trim().replace(/\\/g, "/");
  const ws = /^\/?workspace(\/|$)/.exec(p);
  if (ws) p = p.slice(ws[0].length);
  else if (p.startsWith("/")) return p;
  if (!ws && !/^(spaces|me|skills|chat)\//.test(p)) return p;
  p = `/${p.replace(/^\/+/, "")}`;
  if (/^\/spaces\/[^/]+\/lists\/[^/]+\.csv$/i.test(p)) p = p.replace(/\.csv$/i, ".table");
  if (/^\/spaces\/[^/]+\/files\/.+\.(pdf|docx?|png|jpe?g|webp|tiff?)\.md$/i.test(p)) p = p.replace(/\.md$/i, "");
  return p;
}

// ---------------------------------------------------------------- lists as text

export type ListColumn = { key: string; name: string; type: string; options?: string[] };
export type ListRowText = { id: string; short: string; cells: string[] };

/** One cell as read shows it: a person by name, a tick as ✓, no "|" and no line break. */
export function cellText(type: string, value: unknown, people: Map<string, string>): string {
  if (value === null || value === undefined || value === "") return type === "check" ? "✗" : "";
  if (type === "person") return people.get(String(value)) ?? "؟";
  if (type === "check") return value ? "✓" : "✗";
  return String(value).replace(/\|/g, "/").replace(/\r?\n/g, " ").trim();
}

/** The header line: `| id | الاسم:text | الحالة:status(لم تبدأ,منجزة) |`. */
export function listHeader(columns: ListColumn[]): string {
  return `| id | ${columns.map((c) => `${c.name}:${c.type}${c.options?.length ? `(${c.options.join(",")})` : ""}`).join(" | ")} |`;
}

export const rowLine = (r: ListRowText) => `| ${r.short} | ${r.cells.join(" | ")} |`;

export function listText(columns: ListColumn[], rows: ListRowText[]): string {
  return [listHeader(columns), ...rows.map(rowLine)].join("\n");
}

function splitRow(line: string): string[] | null {
  const t = line.trim();
  if (!t.startsWith("|")) return null;
  const inner = t.replace(/^\|/, "").replace(/\|\s*$/, "");
  return inner.split("|").map((c) => c.trim());
}

export type ListDiff = { add: Record<string, string | boolean | null>[]; update: { rowId: string; cells: Record<string, string | boolean | null> }[]; remove: string[] };

function parsedCell(type: string, s: string): string | boolean | null {
  if (type === "check") return s === "✓" || /^(true|نعم|x|✔)$/i.test(s);
  return s === "" ? null : s;
}

/**
 * The changes between a list as read and the same text after an edit. Rows are matched by id only,
 * never by position; a line that comes back exactly as read is not touched, and in a changed line only
 * the cells that differ are sent (reading is lossy: a person is a name, a tick is ✓). A line whose id
 * cell is empty is a new row; an id that is gone is removed. The header can't change.
 */
export function diffList(columns: ListColumn[], before: ListRowText[], after: string): ListDiff | { error: string } {
  const lines = after.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  const out: ListDiff = { add: [], update: [], remove: [] };
  const byShort = new Map(before.map((r) => [r.short, r] as const));
  const byId = new Map(before.map((r) => [r.id, r] as const));
  const seen = new Set<string>();
  const header = listHeader(columns);
  for (const line of lines) {
    if (line.trim() === header.trim()) continue;
    if (/^\|\s*id\s*\|/.test(line)) return { error: "لا يتغيّر رأس القائمة (أسماء الأعمدة وأنواعها) بالتعديل" };
    if (/^\|[\s:-]+\|/.test(line) && !/[^\s|:-]/.test(line)) continue; // a Markdown separator line
    const cells = splitRow(line);
    if (!cells) return { error: `سطر ليس صفاً من القائمة: «${line.slice(0, 80)}». كل صف يبدأ بـ | وفيه المعرّف ثم الخلايا` };
    const [id, ...vals] = cells;
    if (vals.length !== columns.length) return { error: `الصف «${line.slice(0, 80)}» فيه ${vals.length} خلايا، والقائمة ${columns.length} أعمدة` };
    if (!id) {
      const row: Record<string, string | boolean | null> = {};
      columns.forEach((c, i) => {
        const v = parsedCell(c.type, vals[i]!);
        if (v !== null && v !== false) row[c.name] = v;
      });
      out.add.push(row);
      continue;
    }
    const old = byShort.get(id) ?? byId.get(id);
    if (!old) return { error: `لا يوجد صف بالمعرّف ${id} في هذه القائمة (اقرأها من جديد)` };
    if (seen.has(old.short)) return { error: `الصف ${id} مكرر في التعديل` };
    seen.add(old.short);
    if (rowLine({ ...old, short: id }) === line.trim() || rowLine(old) === line.trim()) continue;
    const changed: Record<string, string | boolean | null> = {};
    columns.forEach((c, i) => {
      if (vals[i] !== old.cells[i]) changed[c.name] = parsedCell(c.type, vals[i]!);
    });
    if (Object.keys(changed).length) out.update.push({ rowId: old.id, cells: changed });
  }
  return out;
}

/** Rows whose line was in `find` and is not in `replace`: what an edit removes. */
export function removedRows(before: ListRowText[], find: string, replace: string): string[] {
  const ids = (t: string) => new Set(t.split("\n").map((l) => splitRow(l)?.[0]).filter((x): x is string => !!x));
  const was = ids(find);
  const now = ids(replace);
  return before.filter((r) => (was.has(r.short) || was.has(r.id)) && !now.has(r.short) && !now.has(r.id)).map((r) => r.id);
}

// ---------------------------------------------------------------- the context tree

export type TreeInput = {
  here: { name: string; folders: { folder: string; names: string[]; note?: string }[] } | null;
  others: { name: string; files: number }[];
  me: { skills: string[]; memory: boolean; chats: boolean };
  platformSkills: string[];
};

/** Up to 40 names a folder. */
export const TREE_MAX = 40;

/**
 * The short tree in the system prompt, in place of the lists of files, lists, outputs and skills with
 * their ids. Only this chat's space in full; other spaces one line each.
 */
export function renderTree(t: TreeInput): string {
  const lines = ["مساحة العمل (مسارات لأدوات ls و read و write و edit…؛ المسار بلا / في أوله داخل مساحة هذه المحادثة):"];
  if (t.here) {
    lines.push(`/spaces/${t.here.name}/   (هذه المحادثة)`);
    for (const f of t.here.folders) {
      if (!f.names.length && !f.note) continue;
      const shown = f.names.slice(0, TREE_MAX);
      const more = f.names.length > shown.length ? ` · … و${f.names.length - shown.length} غيرها` : "";
      lines.push(`  ${(f.folder + "/").padEnd(11)} ${shown.join(" · ")}${more}${f.note ? ` ${f.note}` : ""}`);
    }
  }
  for (const o of t.others.slice(0, 20)) lines.push(`/spaces/${o.name}/   (${o.files} ملفاً)`);
  const me = [t.me.memory ? "memory.md" : null, "tasks.md", "records.md"].filter(Boolean).join(" · ");
  lines.push(`/me/          ${me}`);
  if (t.me.skills.length) lines.push(`/me/skills/   ${t.me.skills.slice(0, TREE_MAX).join(" · ")}`);
  lines.push("/chat/this.md   هذه المحادثة كاملة");
  if (t.platformSkills.length) lines.push(`/skills/      ${t.platformSkills.join(" · ")}   (مهارات المنصة؛ حمّل إحداها بأداة skill قبل العمل الذي تخصه)`);
  return lines.join("\n");
}
