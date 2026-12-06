// Agent tool `python` (plans/23 step 5): runs Python in the chat's sandbox session, on files the person
// can read. Running is a read: it reads only files the person can read (analysis.begin checks each,
// in the turn's scope), has no network, and changes nothing. What it writes stays in the session's
// /output, kept unsaved with the run; the chat shows tables, pages and charts as a preview, and `save`
// (tools/save.ts) puts a file in a space, as a write that follows delegation like any other.
//
// `run_analysis` was this tool's name: a call by that name, with its old arguments (fileIds, skill +
// script), comes here through tools/renamed.ts.

import { internal } from "../_generated/api";
import type { Resolved } from "../workspaceTree";
import { keyed, msg } from "../lib/say";
import { executeAnalysis, summarize } from "./run_analysis";
import type { AppTool, ToolContext, ToolResult } from "./types";

export type PythonArgs = { code?: string; files?: unknown; skill?: string; script?: string; timeoutSeconds?: number; /** old run_analysis */ fileIds?: unknown };

/** A path from the workspace tree (files/report.xlsx), or a file's id (as run_analysis took). */
const isPath = (s: string) => /[/.\s]/.test(s) || /[^\x00-\x7f]/.test(s);

/** The files' ids, from paths or ids. Each is checked again for this person when the run begins. */
export async function fileIdsOf(t: ToolContext, a: PythonArgs): Promise<string[] | { refused: string }> {
  const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : typeof x === "string" && x.trim() ? [x] : []);
  const ids: string[] = [];
  for (const raw of [...list(a.files), ...list(a.fileIds)]) {
    const p = raw.trim();
    if (!p) continue;
    if (!isPath(p)) {
      ids.push(p);
      continue;
    }
    const where = { userId: t.userId, scopeSpaceIds: t.scopeSpaceIds as string[], ...(t.threadId ? { threadId: t.threadId } : {}) };
    let r = (await t.ctx.runQuery(internal.workspaceTree.resolve, { ...where, path: p, create: false })) as Resolved;
    // A bare file name: in this chat's space's files.
    if ((!r.ok || r.kind !== "file") && !p.includes("/")) {
      const again = (await t.ctx.runQuery(internal.workspaceTree.resolve, { ...where, path: `files/${p}`, create: false })) as Resolved;
      if (again.ok && again.kind === "file") r = again;
    }
    if (!r.ok) return { refused: `الملف «${p}»: ${r.error}` };
    if (r.kind !== "file" || !r.id) return { refused: `«${p}» ليس ملفاً مرفوعاً (files/…)` };
    ids.push(r.id);
  }
  return [...new Set(ids)];
}

export const python: AppTool<PythonArgs> = {
  name: "python",
  label: "يشغّل بايثون…",
  description:
    "Runs Python 3 code you write. Use it for any calculation, count, filter, comparison, table, chart or file made from data. " +
    "Pass spreadsheets and data files (Excel, CSV, PDF tables) in files and read them in the code with pandas: don't open them with read_file first, " +
    "and don't compute from text you read. Libraries: pandas, numpy, scipy, matplotlib, seaborn, scikit-learn, statsmodels, openpyxl, xlsxwriter, pypdf, tabulate, hijridate. " +
    "Isolated sandbox, no network, in this chat's session: variables, imports and loaded files stay for the chat, so a follow-up can use " +
    "a DataFrame an earlier run loaded (the result says session: new or continued; after a restart, load again). " +
    "files: the uploaded files to place read-only in /input/<file name> (paths like files/report.xlsx). Arabic text in charts works as is: write Arabic " +
    "titles and labels directly (don't set fonts or reshape). Print what you need to see. Write result files (charts, CSV/XLSX tables, .md, .html) to /output/: " +
    "they are not saved anywhere; the user sees tables, pages and charts as a preview in the chat, and save keeps one in a space when it should stay. " +
    "A searchable web page of a spreadsheet: df.to_html(index=False) with a title to /output/<name>.html. " +
    "To rerun a skill's saved script as is (listed by use_skill): skill (its /name) and script instead of code, with files in the order of the skill's inputs.",
  parameters: {
    type: "object",
    properties: {
      code: { type: "string", description: "Python 3 code to run." },
      files: { type: "array", items: { type: "string" }, maxItems: 20, description: "Uploaded files for /input, by path (files/<name>)." },
      skill: { type: "string", description: "A skill's /name, to run its saved script instead of code." },
      script: { type: "string", description: "The skill's script file name, e.g. script.py." },
      timeoutSeconds: { type: "number", minimum: 1, maximum: 120 },
    },
    additionalProperties: false,
  },
  answerAfterRun: true,
  checkArgs: (a) => ((typeof a.code === "string" && a.code.trim()) || a.skill ? null : "أرسل كود بايثون كاملاً في الحقل code (أو اسم مهارة في skill)، فالتشغيل لا يعمل بدونه"),
  /** A read: files the person can't read are refused here, before anything runs. */
  async classify(t, a) {
    const ids = await fileIdsOf(t, a);
    return Array.isArray(ids) ? "read" : ids;
  },
  async run(t: ToolContext, a: PythonArgs): Promise<ToolResult> {
    const ids = await fileIdsOf(t, a);
    if (!Array.isArray(ids)) return { content: ids.refused, failed: true };
    const r = await executeAnalysis(t, { code: a.code, fileIds: ids, skill: a.skill, script: a.script, timeoutSeconds: a.timeoutSeconds }, { preview: true });
    return {
      content: summarize(r),
      ...(r.session?.restarted ? { display: keyed(msg("sandbox.sessionRestarted")) } : {}),
      spaceIds: [...new Set(r.inputSpaceIds)],
      previews: r.pending.map((o) => ({ runId: r.runId, name: o.name, kind: o.preview, size: o.size })),
    };
  },
};
