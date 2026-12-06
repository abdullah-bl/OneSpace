// plans/24 step 3: what a shell command changed under /workspace, as plan 20 writes. Pure: which tree
// path a file on disk is (and whether anything may be kept there), lists as CSV diffed by row id, and
// memory diffed by line. tools/bash.ts turns each into the `write` / `edit` a model would have sent, so
// lowering, tiers, delegation, cards, «تراجع» and the audit are the ones every write goes through.
//
//   spaces/<s>/outputs/<name>.md|.html|.slides.md|.csv   an output: a new one, or a new version
//   spaces/<s>/lists/<name>.csv                           a list: rows diffed by id, or a new list
//   spaces/<s>/apps/<app>/<file>                          an app's file (one version per app per command)
//   spaces/<s>/memory.md · me/memory.md                   memory: lines added, corrected or removed
//   me/skills/<name>/<file>                               my skill's file
//   spaces/<s>/outputs/<name>.pdf|.docx|.pptx             beside an output <name>.md…: its export (step 5)
//   files/, the text beside a document, skills/ (the platform's and a space's), chat/, me/tasks.md,
//   README.md                                             read only: dropped, with a line
//   anything else                                         not kept (scratch goes in .tmp/)

import { outputKindOf } from "./paths";
import type { WorkspaceSpace } from "./workspaceFiles";

export type DocFormat = "pdf" | "docx" | "pptx";

export type Mapped =
  | { at: "readOnly"; why: string }
  | { at: "notKept"; why: string }
  | { at: "output" | "list" | "appFile" | "skillFile" | "memory"; tree: string; spaceId?: string; app?: string }
  /** A rendered file beside an output: `tree` is the output's tree path without its extension, `output` the same on disk. */
  | { at: "export"; tree: string; spaceId: string; format: DocFormat; output: string }
  /** A file made in outputs/ that isn't an output (an Excel file, a chart image…): kept as a file in the space, as python's `save` keeps one. */
  | { at: "file"; spaceId: string; name: string };

/** Files outputs/ keeps as files (not outputs): spreadsheets, images, documents, data. */
export const FILE_EXTS = /\.(xlsx|xls|png|jpe?g|gif|webp|svg|pdf|docx|pptx|json|txt|zip)$/i;

/** The extensions an output can have, the longest first (`.slides.md` before `.md`). */
export const OUTPUT_EXTS = [".slides.md", ".md", ".html", ".csv"];

const SCRATCH = "scratch files go in .tmp/";

/**
 * Where a /workspace path lands in plan 20's tree, by its folders alone. A new file at the top of a
 * space's folder (spaces/<s>/report.md) is not kept: the tree has no kind there, and guessing that it
 * meant outputs/ would put files where nobody asked; the line says where outputs go.
 */
export function mapChange(path: string, spaces: WorkspaceSpace[]): Mapped {
  const segs = path.split("/");
  const [head, ...rest] = segs;
  if (segs.length === 1) return head === "README.md" ? { at: "readOnly", why: "README.md is read only" } : { at: "notKept", why: SCRATCH };
  if (head === "chat") return { at: "readOnly", why: "chat/ is read only" };
  if (head === "skills") return { at: "readOnly", why: "the platform's skills/ are read only" };
  if (head === "me") {
    if (rest.length === 1 && rest[0] === "memory.md") return { at: "memory", tree: "/me/memory.md" };
    if (rest.length === 1 && rest[0] === "tasks.md") return { at: "readOnly", why: "me/tasks.md is read only" };
    if (rest[0] === "skills" && rest.length >= 3) return { at: "skillFile", tree: `/me/${rest.join("/")}` };
    return { at: "notKept", why: `me/ keeps memory.md and skills/<name>/; ${SCRATCH}` };
  }
  if (head !== "spaces" || rest.length < 2) return { at: "notKept", why: SCRATCH };
  const [seg, folder, ...inner] = rest as [string, string, ...string[]];
  const space = spaces.find((s) => s.seg === seg);
  if (!space) return { at: "notKept", why: `there is no space spaces/${seg}/ here` };
  const base = `/spaces/${space.name}`;
  const here = `spaces/${seg}`;
  if (!inner.length) {
    if (folder === "memory.md") return { at: "memory", tree: `${base}/memory.md`, spaceId: space.spaceId };
    if (folder === "tasks.md") return { at: "readOnly", why: "tasks.md is read only; change a task with update_task, or ask on the task's page" };
    return { at: "notKept", why: `a space keeps files in its folders; put an output in ${here}/outputs/` };
  }
  switch (folder) {
    case "files":
      return { at: "readOnly", why: "uploaded files are read only; write to outputs/" };
    case "skills":
      return { at: "readOnly", why: "a space's skills are changed by its managers on the skills page" };
    case "outputs": {
      if (inner.length !== 1) return { at: "notKept", why: "outputs/ has no folders" };
      // plans/24 step 5: the export skill's script writes <name>.pdf|docx|pptx beside the output <name>.md.
      const doc = /^(.+)\.(pdf|docx|pptx)$/i.exec(inner[0]!);
      if (doc) return { at: "export", tree: `${base}/outputs/${doc[1]}`, spaceId: space.spaceId, format: doc[2]!.toLowerCase() as DocFormat, output: `${here}/outputs/${doc[1]}` };
      if (!outputKindOf(inner[0]!)) {
        if (FILE_EXTS.test(inner[0]!)) return { at: "file", spaceId: space.spaceId, name: inner[0]! };
        return { at: "notKept", why: "outputs/ keeps outputs (.md, .html, .slides.md, .csv) and files (.xlsx, .png, .jpg, .svg, .pdf, .docx, .pptx, .json, .txt, .zip)" };
      }
      return { at: "output", tree: `${base}/outputs/${inner[0]}`, spaceId: space.spaceId };
    }
    case "lists": {
      if (inner.length !== 1 || !/\.csv$/i.test(inner[0]!)) return { at: "notKept", why: "lists/ holds one .csv file per list" };
      return { at: "list", tree: `${base}/lists/${inner[0]!.replace(/\.csv$/i, ".table")}`, spaceId: space.spaceId };
    }
    case "apps":
      if (inner.length < 2) return { at: "notKept", why: "an app's files go in apps/<app>/" };
      return { at: "appFile", tree: `${base}/apps/${inner.join("/")}`, spaceId: space.spaceId, app: `${space.spaceId}/${inner[0]}` };
  }
  return { at: "notKept", why: `${here}/${folder}/ is not a folder of the space; ${SCRATCH}` };
}

// ---------------------------------------------------------------- CSV

/** RFC 4180-ish: quoted cells may hold commas, quotes ("") and line breaks; a final line break is no row. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

export type CsvDiff = { add: Record<string, string>[]; update: { short: string; cells: Record<string, string> }[]; remove: string[] };

/**
 * A list's CSV as synced against the CSV the command left, by the `id` column (r12) only, never by
 * position: a row whose id is gone is removed, a row with an empty id is new, and only the cells that
 * differ are sent. The header (id, then the columns by name) can't change.
 */
export function diffListCsv(before: string, after: string): CsvDiff | { error: string } {
  const a = parseCsv(before);
  const b = parseCsv(after);
  const head = a[0] ?? [];
  const head2 = b[0] ?? [];
  if (head2.join("\u0000") !== head.join("\u0000")) return { error: `the header can't change: keep it as ${head.join(",")} (columns are added on the list's page or with update_list)` };
  const cols = head.slice(1);
  const was = new Map<string, string[]>();
  for (const r of a.slice(1)) was.set(r[0] ?? "", r.slice(1));
  const out: CsvDiff = { add: [], update: [], remove: [] };
  const seen = new Set<string>();
  for (const [n, r] of b.slice(1).entries()) {
    if (r.length !== head.length) return { error: `row ${n + 1} has ${r.length} cells; the header has ${head.length}` };
    const [id, ...vals] = r as [string, ...string[]];
    const short = id.trim();
    if (!short) {
      const row: Record<string, string> = {};
      cols.forEach((c, i) => {
        if (vals[i]!.trim() !== "" && vals[i] !== "false") row[c] = vals[i]!;
      });
      if (Object.keys(row).length) out.add.push(row);
      continue;
    }
    const old = was.get(short);
    if (!old) return { error: `there is no row ${short} in this list; leave id empty for a new row` };
    if (seen.has(short)) return { error: `row ${short} is there twice` };
    seen.add(short);
    const cells: Record<string, string> = {};
    cols.forEach((c, i) => {
      if (vals[i] !== old[i]) cells[c] = vals[i]!;
    });
    if (Object.keys(cells).length) out.update.push({ short, cells });
  }
  for (const id of was.keys()) if (!seen.has(id)) out.remove.push(id);
  return out;
}

/**
 * A new list from a CSV the command wrote, as plan 20's `write` of a new `.table` takes it: a header
 * line (a column may say its type, `الموعد:date`) and its rows. An `id` column, if any, is dropped.
 */
export function csvAsNewTable(text: string): string | { error: string } {
  const rows = parseCsv(text);
  if (!rows.length) return { error: "the CSV is empty: its first line names the columns" };
  const withId = rows[0]![0]?.trim().toLowerCase() === "id";
  const cut = (r: string[]) => (withId ? r.slice(1) : r);
  const clean = (s: string) => s.replace(/\|/g, "/").replace(/\r?\n/g, " ").trim();
  const head = cut(rows[0]!).map(clean);
  if (!head.length || head.some((h) => !h)) return { error: "every column needs a name in the first line" };
  const line = (cells: string[]) => `| | ${cells.map(clean).join(" | ")} |`;
  return [`| id | ${head.join(" | ")} |`, ...rows.slice(1).map((r) => line(cut(r)))].join("\n");
}

// ---------------------------------------------------------------- memory

/**
 * memory.md as synced against what the command left, one fact a line: lines only in the new text are
 * added (`append`); a line that is gone is corrected by the next new line in its place or removed
 * (`find` → `replace`, plan 20's edit of memory.md). Unchanged lines are untouched.
 */
export function diffMemory(before: string, after: string): { append: string[]; find: string; replace: string } | null {
  const lines = (t: string) => t.split("\n").map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter(Boolean);
  const a = lines(before);
  const b = lines(after);
  const left = [...b];
  const gone: number[] = [];
  a.forEach((l, i) => {
    const at = left.indexOf(l);
    if (at >= 0) left.splice(at, 1);
    else gone.push(i);
  });
  // New lines stand in for gone ones in order (a correction); the rest are new facts.
  const fresh = [...left];
  const next = a.map((l, i) => (gone.includes(i) ? (fresh.length ? fresh.shift()! : null) : l)).filter((l): l is string => l !== null);
  if (!gone.length && !fresh.length) return null;
  return { append: fresh, find: gone.length ? a.join("\n") : "", replace: gone.length ? next.join("\n") : "" };
}

// ---------------------------------------------------------------- the result

export type Outcome = "kept" | "waiting" | "refused" | "notKept";

/** One change's line for the model: short, its path first. */
export function outcomeLine(path: string, outcome: Outcome, why?: string): string {
  const what = { kept: "kept", waiting: "waiting for approval", refused: "refused", notKept: "not kept" }[outcome];
  return `${what}: ${path}${why ? ` (${why})` : ""}`;
}

/** Text a person and the model read from the command's output, cut to `max` characters (head and tail). */
export function clipOutput(s: string, max: number): string {
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return `${s.slice(0, half)}\n[... ${s.length - 2 * half} characters cut ...]\n${s.slice(-half)}`;
}
