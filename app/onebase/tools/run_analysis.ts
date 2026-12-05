// Agent tool: run Python analysis code in the sandbox on files the user picked.
//
// Permission model: the model only supplies code + fileIds (+ an optional target space). Every
// file is checked with access.ts for *this user* and must be inside the turn's scope; the target
// must be writable; sensitive inputs keep their outputs in their space. Only the checked files'
// bytes are sent to sandbox-runner (which has no network and no database). Outputs come back as
// regular files in the target space, and each output the side panel can show (table, markdown,
// html, image; lib/outputArtifacts.ts) also becomes a Phase 4 artifact with
// `artifactVersions.runId = runId`, in the same space; the tool returns their ids in `artifactIds`.

import { OneBaseError } from "onebase/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { artifactForOutput } from "../lib/outputArtifacts";
import { callSandbox, callSession, SandboxUnavailable, SessionFilesMissing, SessionsUnavailable, type SandboxResult, type SandboxSessionResult } from "../lib/sandboxClient";
import { sandboxStatus } from "../lib/sandboxHealth";
import { arabic, msg } from "../lib/say";
import type { AppTool, ToolContext, ToolResult } from "./types";

export type RunAnalysisArgs = { code?: string; fileIds: string[]; targetSpaceId?: string; timeoutSeconds?: number; skill?: string; script?: string };

/** Server-side limits for one run; the runner clamps them again to its own ceilings. */
export const RUN_LIMITS = { timeoutMs: 120_000, memoryMb: 2048, cpus: 2, pids: 64, outputMb: 20 };
const MAX_INPUT_BYTES = 100 * 1024 * 1024;
/** At most this many outputs per run also become artifacts (the rest stay files only). */
const MAX_ARTIFACTS = 20;

export type AnalysisOutcome = {
  runId: string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  oomKilled: boolean;
  error?: string;
  stdout: string;
  stderr: string;
  targetSpaceId: string;
  targetName: string;
  inputSpaceIds: string[];
  inputs: { fileId: string; name: string }[];
  outputs: { fileId: string; name: string; size: number; sha256: string }[];
  artifactIds: string[];
  skill?: { name: string; version: number; script: string };
  /** plans/23: the chat's session (null: a one-shot run). */
  session: SessionInfo | null;
  /** plans/23 step 5 (`python`): the /output files kept unsaved with the run (none are in `outputs`). */
  pending: { name: string; size: number; preview: "markdown" | "html" | "table" | null }[];
};

type Begun = { code: string; inputSpaceIds: string[]; inputs: { fileId: string; storageId: string; name: string; size: number }[] };

/** What the session did in this run: new or continued, whether the app knew an earlier one (a restart), and whether this run ended it. */
export type SessionInfo = { state: "new" | "continued"; restarted: boolean; ended?: string };

/**
 * plans/23 step 4: runs the code. In a chat (or an agent's task) it goes to that person's session,
 * when the runner has sessions: only the files the session lacks are sent (by sha256; a 409 sends
 * the missing ones again), and a busy or full runner, or one without sessions, gets today's one-shot
 * run instead. Outside a chat (the UI's «شغّل», tests) it is always one-shot.
 */
async function runCode(t: Pick<ToolContext, "ctx" | "userId" | "threadId">, runId: string, begun: Begun, limits: typeof RUN_LIMITS): Promise<{ res: SandboxResult; inputSha256: string[]; session: SessionInfo | null; fromSpaceIds: string[] }> {
  const { ctx } = t;
  // Export: only the files `begin` approved, read by storage id inside OneBase.
  const bytesOf = new Map<string, Uint8Array>();
  const shaOf = new Map<string, string>();
  let total = 0;
  const load = async (input: Begun["inputs"][number]) => {
    const had = bytesOf.get(input.storageId);
    if (had) return had;
    const blob = await ctx.storage.get(input.storageId as Id<"_storage">);
    if (!blob) throw new SandboxUnavailable(`تعذّر قراءة الملف ${input.name}`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    total += bytes.length;
    if (total > MAX_INPUT_BYTES) throw new SandboxUnavailable("حجم الملفات أكبر من الحد المسموح");
    bytesOf.set(input.storageId, bytes);
    shaOf.set(input.storageId, new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    return bytes;
  };
  const withData = async (input: Begun["inputs"][number]) => ({ name: input.name, b64: Buffer.from(await load(input)).toString("base64") });
  const oneShot = async () => {
    const files = [];
    for (const input of begun.inputs) files.push(await withData(input));
    const res = await callSandbox({ code: begun.code, files, limits });
    return { res, inputSha256: begun.inputs.map((i) => shaOf.get(i.storageId) ?? ""), session: null, fromSpaceIds: begun.inputSpaceIds };
  };
  const s = t.threadId ? await ctx.runQuery(internal.sandboxSessions.forRun, { userId: t.userId, threadId: t.threadId }) : null;
  if (!s) return await oneShot();
  // A runner known to be from before sessions: one-shot, as before (the admin console says it is old).
  const status = await sandboxStatus();
  if (status.state === "outOfDate" && !status.sessions) return await oneShot();
  // Files the session already holds (the same stored bytes under the same name) go by their hash.
  const held = new Map((s.row && !s.row.ended ? s.row.files : []).filter((f) => f.storageId).map((f) => [`${f.storageId}\u0000${f.name}`, f.sha256]));
  const byHash = (input: Begun["inputs"][number]) => held.get(`${input.storageId}\u0000${input.name}`);
  let res: SandboxSessionResult;
  try {
    const files = [];
    for (const input of begun.inputs) {
      const sha = byHash(input);
      files.push(sha ? { name: input.name, sha256: sha } : await withData(input));
    }
    try {
      res = await callSession(s.key, { code: begun.code, files, limits });
    } catch (e) {
      if (!(e instanceof SessionFilesMissing)) throw e;
      // The session restarted, or a file changed under the same name: send every file with its data.
      const all = [];
      for (const input of begun.inputs) all.push(await withData(input));
      res = await callSession(s.key, { code: begun.code, files: all, limits });
    }
  } catch (e) {
    // All sessions busy, its disk quota, or no sessions on this runner: this run goes one-shot.
    if (e instanceof SessionsUnavailable || e instanceof SessionFilesMissing) return await oneShot();
    throw e;
  }
  for (const input of begun.inputs) if (!shaOf.has(input.storageId)) shaOf.set(input.storageId, byHash(input) ?? "");
  // What the session holds now, each with the stored bytes it came from where this app sent them.
  const fromHere = new Map(begun.inputs.map((i) => [`${i.name}\u0000${shaOf.get(i.storageId)}`, i.storageId]));
  const before = new Map((s.row?.files ?? []).map((f) => [`${f.name}\u0000${f.sha256}`, f.storageId]));
  const files = (res.inputs ?? []).map((f) => {
    const storageId = fromHere.get(`${f.name}\u0000${f.sha256}`) ?? before.get(`${f.name}\u0000${f.sha256}`);
    return { name: f.name, sha256: f.sha256, ...(storageId ? { storageId } : {}) };
  });
  const { restarted, spaceIds } = await ctx.runMutation(internal.sandboxSessions.ran, {
    key: s.key,
    userId: t.userId,
    threadId: t.threadId!,
    ...(s.taskId ? { taskId: s.taskId } : {}),
    runId,
    session: res.session,
    files,
    spaceIds: begun.inputSpaceIds as Id<"spaces">[],
    ...(res.sessionEnded ? { sessionEnded: res.sessionEnded } : {}),
  });
  return { res, inputSha256: begun.inputs.map((i) => shaOf.get(i.storageId) ?? ""), session: { state: res.session, restarted, ...(res.sessionEnded ? { ended: res.sessionEnded } : {}) }, fromSpaceIds: spaceIds };
}

/**
 * Runs code in the sandbox on files the person can read. `preview` (the `python` tool, plans/23 step 5):
 * a read, whose /output files stay with the run unsaved until `save`; otherwise (`run_analysis`, the
 * UI's «شغّل») the outputs are saved in the target space as before.
 */
export async function executeAnalysis(t: Pick<ToolContext, "ctx" | "userId" | "scopeSpaceIds" | "threadId" | "agentId">, args: RunAnalysisArgs, opts: { preview?: boolean } = {}): Promise<AnalysisOutcome> {
  const { ctx } = t;
  if (!Array.isArray(args?.fileIds)) throw new OneBaseError("fileIds مطلوبة");
  // A skill's saved script runs as saved: the model names it, the code comes from the skill.
  let skill: { id: string; name: string; version: number; script: string } | undefined;
  let code = args.code;
  if (args.skill) {
    const s = await ctx.runQuery(internal.skills.scriptForTool, { userId: t.userId, name: String(args.skill), script: String(args.script ?? ""), threadId: t.threadId, scopeSpaceIds: t.scopeSpaceIds.map(String) });
    skill = { id: s.id, name: s.name, version: s.version, script: s.script };
    code = s.code;
  }
  if (typeof code !== "string") throw new OneBaseError("code أو skill مطلوب");
  const timeoutMs = Math.min(Math.max(Math.round((Number(args.timeoutSeconds) || RUN_LIMITS.timeoutMs / 1000) * 1000), 1000), RUN_LIMITS.timeoutMs);
  const limits = { ...RUN_LIMITS, timeoutMs };
  const begun = await ctx.runMutation(internal.analysis.begin, {
    userId: t.userId,
    fileIds: args.fileIds.map(String),
    scopeSpaceIds: t.scopeSpaceIds.map(String),
    targetSpaceId: args.targetSpaceId,
    code,
    limits,
    threadId: t.threadId,
    agentId: t.agentId,
    skill,
    ...(opts.preview ? { preview: true } : {}),
  });
  const runId = begun.runId as Id<"runs">;
  try {
    const { res, inputSha256, session, fromSpaceIds } = await runCode(t, runId, begun, limits);
    const result = {
      ok: res.ok,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      oomKilled: res.oomKilled,
      durationMs: res.durationMs,
      outputTruncated: res.outputTruncated,
      ...(res.error ? { error: res.error } : {}),
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      runtime: res.runtime,
      limits: res.limits,
    };
    const base = {
      runId,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      oomKilled: res.oomKilled,
      error: res.error,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      targetSpaceId: begun.targetSpaceId,
      targetName: begun.targetName,
      inputSpaceIds: begun.inputSpaceIds,
      inputs: begun.inputs.map((i) => ({ fileId: i.fileId, name: i.name })),
      skill,
      session,
    };
    if (opts.preview) {
      const outputs = [];
      for (const f of res.files ?? []) {
        const bytes = Buffer.from(f.b64, "base64");
        const storageId = await ctx.storage.store(new Blob([bytes]));
        const kind = artifactForOutput(f.name, new Uint8Array(bytes))?.kind;
        outputs.push({ storageId, name: f.name, size: bytes.length, sha256: f.sha256, ...(kind ? { preview: kind as "markdown" | "html" | "table" } : {}) });
      }
      const done = await ctx.runMutation(internal.analysis.finishPreview, { runId, inputSha256, result, outputs, fromSpaceIds: fromSpaceIds as Id<"spaces">[] });
      return { ...base, ok: res.ok, outputs: [], artifactIds: [], pending: done.outputs };
    }
    const outputs = [];
    const artifacts = [];
    for (const f of res.files ?? []) {
      const bytes = Buffer.from(f.b64, "base64");
      const storageId = await ctx.storage.store(new Blob([bytes]));
      const art = artifactForOutput(f.name, new Uint8Array(bytes));
      if (art && artifacts.length < MAX_ARTIFACTS) artifacts.push({ output: outputs.length, ...art });
      outputs.push({ storageId, name: f.name, size: bytes.length, sha256: f.sha256 });
    }
    const { files: saved, artifactIds } = await ctx.runMutation(internal.analysis.finish, { runId, inputSha256, result, outputs, artifacts });
    return { ...base, ok: res.ok && saved.length === outputs.length, outputs: saved, artifactIds, pending: [] };
  } catch (e) {
    const message = e instanceof SandboxUnavailable ? e.message : "فشل التشغيل";
    await ctx.runMutation(internal.analysis.fail, { runId, error: message });
    if (e instanceof SandboxUnavailable) throw new OneBaseError(message);
    throw e;
  }
}

function clip(s: string, n: number) {
  return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} حرفاً إضافياً)` : s;
}

export function summarize(r: AnalysisOutcome): string {
  const lines = [`تشغيل ${r.runId}: ${r.ok ? "نجح" : "فشل"}${r.skill ? ` (سكربت المهارة /${r.skill.name}: ${r.skill.script}، النسخة ${r.skill.version})` : ""}`];
  // plans/23: the chat's session. One plain line when it restarted, so the model loads again what it needs.
  if (r.session) {
    lines.push(`session: ${r.session.state}`);
    if (r.session.restarted) lines.push(arabic(msg("sandbox.sessionRestarted")));
    if (r.session.ended) lines.push(arabic(msg("sandbox.sessionEndedByRun")));
  }
  if (r.timedOut) lines.push("توقف: تجاوز الحد الزمني");
  if (r.oomKilled) lines.push("توقف: تجاوز حد الذاكرة");
  if (r.error) lines.push(`خطأ: ${r.error}`);
  if (r.exitCode !== null && r.exitCode !== 0) lines.push(`رمز الخروج: ${r.exitCode}`);
  lines.push(`المدخلات: ${r.inputs.map((i) => i.name).join("، ") || "لا شيء"}`);
  if (r.stdout.trim()) lines.push("المخرج النصي:", clip(r.stdout.trim(), 20_000));
  if (!r.ok && r.stderr.trim()) lines.push("الأخطاء:", clip(r.stderr.trim().split("\n").slice(-30).join("\n"), 6000));
  const pending = r.pending ?? [];
  if (pending.length)
    lines.push(
      "ملفات جديدة في /output (لم تُحفظ بعد؛ يرى المستخدم معاينتها في المحادثة):",
      ...pending.map((o) => `- ${o.name} (${o.size} بايت)`),
      'لحفظ ملف منها في مساحة: save مع output="<اسمه>" (أو write على outputs/<اسمه> مع from="/output/<اسمه>"). احفظ ما طلبه المستخدم أو ما يلزم أن يبقى فقط.',
    );
  else if (r.outputs.length) lines.push(`ملفات المخرجات (حُفظت في ${r.targetName}):`, ...r.outputs.map((o) => `- ${o.name} (fileId: ${o.fileId}, ${o.size} بايت)`));
  else if (r.ok) lines.push(r.session ? "لم يُكتب ملف جديد في /output في هذا التشغيل." : "لم يُحفظ أي ملف في هذا التشغيل (لم يُكتب شيء في /output).");
  if (r.artifactIds.length) lines.push(`مخرجات معروضة في اللوحة الجانبية: ${r.artifactIds.map((id) => `artifactId=${id}`).join("، ")}`);
  // The model can't see the images it made; without this it guesses (wrongly) that Arabic failed.
  if ([...r.outputs, ...pending].some((o) => /\.(png|jpe?g|svg|pdf)$/i.test(o.name)))
    lines.push("ملاحظة: الخطوط العربية وربط الحروف واتجاه النص تُضبط تلقائياً في هذه البيئة، فالنصوص العربية في الرسوم تظهر صحيحة. لا تقل إنها لا تظهر أو تحتاج إصلاحاً.");
  return lines.join("\n");
}

export const runAnalysisTool: AppTool<RunAnalysisArgs> = {
  name: "run_analysis",
  label: "يشغّل التحليل في بيئة معزولة…",
  description:
    "Runs Python 3 code (pandas, numpy, scipy, matplotlib, seaborn, scikit-learn, statsmodels, openpyxl, xlsxwriter, pypdf, tabulate, hijridate) " +
    "in an isolated sandbox with no network. Arabic text in charts works as is: write Arabic titles and labels directly; fonts, letter joining " +
    "and right-to-left order are handled automatically (don't set fonts or reshape it yourself). The chosen files are available read-only under /input/<file name>. " +
    "Write result files (charts, tables) to /output/; they are saved as files in the target space, and CSV/XLSX tables, .md, .html, .txt and images " +
    "also open in the side panel (their ids come back as artifactIds); every table in them gets a search box and sortable columns automatically, " +
    "so a searchable web page of a spreadsheet is: read it with pandas and write df.to_html(index=False) (with a title and short summary) to /output/<name>.html. Print a short summary to stdout. " +
    "Variables, imports and loaded files stay for this chat: a later run can use a DataFrame an earlier one loaded (the result says session: new or continued; after a restart load again). " +
    "Each run outside the user's personal space waits for their «نفّذ», so do the whole job in one run where you can; pandas tells you the columns at run time. " +
    "Only files the user can read can be used. " +
    "To rerun a skill's saved script (listed by use_skill), pass skill (its /name) and script (e.g. script.py) instead of code, with the new fileIds in the same order as the skill's inputs: " +
    "the saved code runs unchanged, with INPUTS = the passed files' paths in order. Don't rewrite or retype a saved script.",
  parameters: {
    type: "object",
    properties: {
      code: { type: "string", description: "Python 3 code to run (omit when running a skill's script)." },
      skill: { type: "string", description: "A skill's /name, to run its saved script instead of code." },
      script: { type: "string", description: "The skill's script file name, e.g. script.py." },
      fileIds: { type: "array", items: { type: "string" }, maxItems: 20, description: "Ids of the files to place in /input." },
      targetSpaceId: { type: "string", description: "Space to save /output files in: the inputs' space or the user's personal space (inputs from several spaces: personal; a sensitive space: that space). Default: the inputs' space if writable, else the personal space." },
      timeoutSeconds: { type: "number", minimum: 1, maximum: 120 },
    },
    required: ["fileIds"],
    additionalProperties: false,
  },
  requiresConfirmation: true,
  answerAfterRun: true,
  // The schema can't require "code or skill" in a way every model server accepts.
  checkArgs: (args) => (typeof args.code === "string" && args.code.trim()) || args.skill ? null : "أرسل كود بايثون كاملاً في الحقل code (أو اسم مهارة في skill)، فالتحليل لا يعمل بدونه",
  async run(t: ToolContext, args: RunAnalysisArgs): Promise<ToolResult> {
    const r = await executeAnalysis(t, args);
    return {
      content: summarize(r),
      artifactIds: r.artifactIds,
      spaceIds: [...new Set([...r.inputSpaceIds, r.targetSpaceId])],
      undo: { deleteFiles: r.outputs.map((o) => o.fileId), deleteArtifacts: r.artifactIds },
    };
  },
};
