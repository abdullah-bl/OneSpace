// Sandbox analysis runs. The sandbox never talks to the database (plans/02 rule 7): `begin`
// exports only files the user can read (access.ts) and that are in the turn's scope, `finish`
// stores what came back from /output as files in the chosen space after checking write access
// again, and also as Phase 4 artifacts (artifactVersions.runId) for the outputs the side panel can
// show. The target space follows Phase 4's placement rule (artifacts.ts `place`), so a run's files
// and artifacts always live together. Every export and every run is audited, and each run is a
// row in `runs`.

import { scheduleIngest } from "./ingest";
import { fileAdded } from "./triggers";
import { OneBaseError, v } from "onebase/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { actorFor, assertCan, Denied, readableSpaceIds, requireActive, requireUserId } from "./access";
import { homeSpaceOf, insertArtifact, normalizeContent, personalSpaceOf, place, type Source } from "./artifacts";
import { writeAudit } from "./audit";
import { keyed, msg } from "./lib/say";
import { inputsPreamble } from "./skills";
import { artifactKind } from "./outputsSchema";
import { artifactForOutput } from "./lib/outputArtifacts";
import { executeAnalysis, runAnalysisTool } from "./tools/run_analysis";
import type { ToolResult } from "./tools/types";

export const MAX_INPUT_FILES = 20;
export const MAX_CODE_CHARS = 100_000;

const limitsV = v.object({ timeoutMs: v.number(), memoryMb: v.number(), cpus: v.number(), pids: v.number(), outputMb: v.number() });

function sha256(text: string) {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

/** Output file names: no directories, no control characters. */
function outputName(name: string) {
  const n = name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f]/g, "_").trim().slice(0, 255);
  return n || "output";
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  html: "text/html",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export const mimeFor = (name: string) => MIME[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

/**
 * Checks everything before any byte leaves OneBase, records the run, audits the export.
 * Inputs: each file readable by the user AND in the turn's scope. Target: writable by the user.
 * Outputs built on a sensitive space stay in that space unless the user manages it (plans/02 rule 4).
 */
export const begin = internalMutation({
  args: {
    userId: v.id("users"),
    fileIds: v.array(v.string()),
    scopeSpaceIds: v.array(v.string()),
    targetSpaceId: v.optional(v.string()),
    code: v.string(),
    limits: limitsV,
    threadId: v.optional(v.string()),
    agentId: v.optional(v.string()),
    // A skill's saved script (plans/09 §2): INPUTS = the files' paths in fileIds order is prepended.
    skill: v.optional(v.object({ id: v.string(), name: v.string(), version: v.number(), script: v.string() })),
    /** plans/23 step 5 (`python`): a read. Nothing is saved; the run is recorded where its inputs are (or the personal space). */
    preview: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const actor = await actorFor(ctx, a.userId);
    if (!actor) throw new Denied();
    if (!a.code.trim()) throw new OneBaseError(keyed(msg("srv.analysis.noCode")));
    const ids = [...new Set(a.fileIds)];
    if (ids.length > MAX_INPUT_FILES) throw new OneBaseError(keyed(msg("srv.analysis.maxFiles", { n: String(MAX_INPUT_FILES) })));
    const scope = new Set(a.scopeSpaceIds);
    const files: { file: Doc<"files">; space: Doc<"spaces"> }[] = [];
    for (const id of ids) {
      const fid = ctx.db.normalizeId("files", id);
      const file = fid ? await ctx.db.get(fid) : null;
      if (!file || file.status !== "active") throw new Denied();
      const { space } = await assertCan(ctx, a.userId, file.spaceId, "read");
      if (!scope.has(space._id)) throw new Denied();
      files.push({ file, space });
    }
    // Where the outputs (files and artifacts) go: Phase 4's placement rule (artifacts.ts `place`,
    // plans/02 rule 4): one input space → it (if writable) or personal; several → personal; a
    // sensitive one → that space only, unless the user manages it (then any writable target,
    // still classified sensitive); write access on the target, and in the turn's scope.
    const sources: Source[] = files.map(({ file, space }) => ({ type: "file", id: file._id, spaceId: space._id }));
    // A preview run writes nowhere: where it is recorded only says where its inputs were.
    const target = a.preview
      ? ((await place(ctx, actor, sources, new Set(), undefined, scope, { home: await homeSpaceOf(ctx, actor.userId, a.threadId) }).then((p) => p.space).catch(() => null)) ?? files.find((f) => f.space.sensitive)?.space ?? files[0]?.space ?? (await personalSpaceOf(ctx, actor)))
      : (await place(ctx, actor, sources, new Set(), a.targetSpaceId, scope, { managerMayExport: true, home: await homeSpaceOf(ctx, actor.userId, a.threadId) })).space;
    const code = a.skill ? inputsPreamble(files.map(({ file }) => file.name)) + a.code : a.code;
    if (code.length > MAX_CODE_CHARS) throw new OneBaseError(keyed(msg("srv.analysis.codeTooLong")));
    const codeHash = sha256(code);
    const runId = await ctx.db.insert("runs", {
      kind: "sandbox",
      userId: a.userId,
      spaceId: target._id,
      status: "running",
      code,
      codeHash,
      inputs: files.map(({ file, space }) => ({ fileId: file._id, name: file.name, sha256: null, size: file.size, spaceId: space._id })), // hex hash of the exported bytes is set by finish
      outputs: [],
      limits: a.limits,
      threadId: a.threadId,
      agentId: a.agentId,
      ...(a.skill ? { skill: a.skill } : {}),
      createdAt: Date.now(),
    });
    for (const { file, space } of files) {
      await writeAudit(ctx, { userId: a.userId, action: "sandbox.export", resourceType: "file", resourceId: file._id, spaceId: space._id, detail: { fileName: file.name, runId, sha256: file.sha256 } });
    }
    await writeAudit(ctx, { userId: a.userId, action: "sandbox.run", resourceType: "run", resourceId: runId, spaceId: target._id, detail: { runId, tool: a.preview ? "python" : "run_analysis", inputs: files.length, inputNames: files.map((f) => f.file.name).join(", ").slice(0, 500), codeHash, agentId: a.agentId ?? null, ...(a.skill ? { skill: a.skill.name, skillVersion: a.skill.version } : {}) } });
    return {
      runId,
      code,
      targetSpaceId: target._id,
      targetName: target.kind === "personal" ? "مساحتي" : target.name,
      inputSpaceIds: [...new Set(files.map((f) => f.space._id as string))],
      inputs: files.map(({ file }) => ({ fileId: file._id as string, storageId: file.storageId, name: file.name, size: file.size })),
    };
  },
});

const resultV = v.object({
  ok: v.boolean(),
  exitCode: v.union(v.number(), v.null()),
  timedOut: v.boolean(),
  oomKilled: v.boolean(),
  durationMs: v.number(),
  outputTruncated: v.boolean(),
  error: v.optional(v.string()),
  stdout: v.string(),
  stderr: v.string(),
  runtime: v.optional(v.string()),
  limits: v.optional(limitsV),
});

/**
 * Stores the outputs as files in the target space (write re-checked now), creates an artifact
 * (artifactVersions.runId = this run) for each output the side panel can show, and closes the run.
 *
 * Artifacts land in the run's target space, which `begin` chose with Phase 4's `place()`, so
 * files and artifacts of one run are always together. Classification follows artifacts.ts:
 * sensitive (origin = that space) when the target or an input space is sensitive. Sources = the
 * input files as they were at export time (space recorded by `begin`).
 */
export const finish = internalMutation({
  args: {
    runId: v.id("runs"),
    /** Hex SHA-256 of the exact bytes sent to the sandbox, in input order. */
    inputSha256: v.array(v.string()),
    result: resultV,
    outputs: v.array(v.object({ storageId: v.id("_storage"), name: v.string(), size: v.number(), sha256: v.string() })),
    /** Viewable outputs (lib/outputArtifacts.ts), by index into `outputs`. */
    artifacts: v.optional(v.array(v.object({ output: v.number(), kind: artifactKind, content: v.string() }))),
  },
  handler: async (ctx, { runId, inputSha256, result, outputs, artifacts }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.status !== "running") throw new Denied();
    let canWrite = true;
    try {
      await assertCan(ctx, run.userId, run.spaceId, "write");
    } catch {
      canWrite = false;
    }
    const saved: { fileId: string; name: string; sha256: string; size: number }[] = [];
    const artifactIds: string[] = [];
    if (canWrite) {
      const now = Date.now();
      for (const o of outputs) {
        const name = outputName(o.name);
        const mime = mimeFor(name);
        const fileId = await ctx.db.insert("files", {
          spaceId: run.spaceId,
          storageId: o.storageId,
          name,
          mime,
          size: o.size,
          sha256: o.sha256,
          version: 1,
          uploadedBy: run.userId,
          ingest: "pending",
          status: "active",
          updatedAt: now,
        });
        await ctx.db.insert("fileVersions", { fileId, version: 1, storageId: o.storageId, name, mime, size: o.size, sha256: o.sha256, uploadedBy: run.userId, uploadedAt: now });
        await writeAudit(ctx, { userId: run.userId, action: "file.upload", resourceType: "file", resourceId: fileId, spaceId: run.spaceId, detail: { fileName: name, size: o.size, via: "sandbox", runId } });
        // Like an upload: index it, so the assistant can read and search what it made.
        await scheduleIngest(ctx, fileId);
        await fileAdded(ctx, fileId, run.userId);
        saved.push({ fileId, name, sha256: o.sha256, size: o.size });
      }
      if (artifacts?.length) {
        const target = (await ctx.db.get(run.spaceId))!;
        const inputSpaces = (await Promise.all([...new Set(run.inputs.map((i) => i.spaceId).filter((s): s is Id<"spaces"> => !!s))].map((id) => ctx.db.get(id)))).filter(Boolean) as Doc<"spaces">[];
        const origin = target.sensitive ? target : (inputSpaces.find((s) => s.sensitive) ?? null);
        const sources: Source[] = run.inputs.filter((i) => i.fileId && i.spaceId).map((i) => ({ type: "file", id: i.fileId!, spaceId: i.spaceId! }));
        for (const art of artifacts) {
          const file = saved[art.output];
          if (!file) continue;
          let content: string;
          try {
            content = normalizeContent(art.kind, art.content);
          } catch {
            continue; // too large / malformed for an artifact: the output stays a file only
          }
          const artifactId = await insertArtifact(ctx, {
            spaceId: run.spaceId,
            ownerId: run.userId,
            kind: art.kind,
            title: file.name,
            content,
            sources,
            classification: origin ? "sensitive" : "normal",
            originSpaceId: origin?._id,
            threadId: run.threadId,
            runId,
            via: "sandbox",
          });
          artifactIds.push(artifactId);
        }
      }
    } else {
      for (const o of outputs) await ctx.storage.delete(o.storageId);
    }
    const error = canWrite ? result.error : "لم تعد تملك صلاحية الكتابة في مساحة المخرجات";
    await ctx.db.patch(runId, {
      status: result.ok && canWrite ? "done" : "failed",
      inputs: run.inputs.map((input, i) => ({ ...input, sha256: inputSha256[i] ?? input.sha256 })),
      outputs: saved,
      artifactIds,
      exit: { code: result.exitCode, timedOut: result.timedOut, oomKilled: result.oomKilled, durationMs: result.durationMs, outputTruncated: result.outputTruncated, ...(error ? { error } : {}) },
      stdout: result.stdout.slice(0, 64 * 1024),
      stderr: result.stderr.slice(0, 64 * 1024),
      runtime: result.runtime,
      ...(result.limits ? { limits: result.limits } : {}),
      finishedAt: Date.now(),
    });
    return { files: saved, artifactIds };
  },
});

const previewKind = v.optional(v.union(v.literal("markdown"), v.literal("html"), v.literal("table")));

/**
 * plans/23 step 5: closes a `python` run. Running is a read: its /output files are kept with the run,
 * unsaved (the chat shows a preview), until `save` puts one in a space. The audit names the outputs.
 */
export const finishPreview = internalMutation({
  args: {
    runId: v.id("runs"),
    inputSha256: v.array(v.string()),
    result: resultV,
    outputs: v.array(v.object({ storageId: v.id("_storage"), name: v.string(), size: v.number(), sha256: v.string(), preview: previewKind })),
    fromSpaceIds: v.array(v.id("spaces")),
  },
  handler: async (ctx, { runId, inputSha256, result, outputs, fromSpaceIds }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.status !== "running") throw new Denied();
    const pending = outputs.map((o) => ({ ...o, name: outputName(o.name) }));
    await ctx.db.patch(runId, {
      status: result.ok ? "done" : "failed",
      inputs: run.inputs.map((input, i) => ({ ...input, sha256: inputSha256[i] ?? input.sha256 })),
      pending,
      fromSpaceIds: [...new Set([...fromSpaceIds, ...run.inputs.map((i) => i.spaceId).filter((s): s is Id<"spaces"> => !!s)])],
      exit: { code: result.exitCode, timedOut: result.timedOut, oomKilled: result.oomKilled, durationMs: result.durationMs, outputTruncated: result.outputTruncated, ...(result.error ? { error: result.error } : {}) },
      stdout: result.stdout.slice(0, 64 * 1024),
      stderr: result.stderr.slice(0, 64 * 1024),
      runtime: result.runtime,
      ...(result.limits ? { limits: result.limits } : {}),
      finishedAt: Date.now(),
    });
    await writeAudit(ctx, {
      userId: run.userId,
      action: "sandbox.run.done",
      resourceType: "run",
      resourceId: runId,
      spaceId: run.spaceId,
      detail: { runId, tool: "python", ok: result.ok, outputs: pending.length, outputNames: pending.map((o) => `${o.name} (${o.size})`).join(", ").slice(0, 1000) },
    });
    return { outputs: pending.map((o) => ({ name: o.name, size: o.size, sha256: o.sha256, preview: o.preview ?? null })) };
  },
});

/** The newest unsaved output of this name a person's `python` run made in this chat (or in the named run). */
export async function findPending(ctx: QueryCtx | MutationCtx, a: { userId: Id<"users">; threadId?: string; name: string; runId?: string }) {
  const name = outputName(String(a.name ?? "").trim().replace(/^\/?output\//, ""));
  const rid = a.runId ? ctx.db.normalizeId("runs", a.runId) : null;
  const runs = rid ? [await ctx.db.get(rid)].filter((r): r is Doc<"runs"> => !!r) : await ctx.db.query("runs").withIndex("by_user", (q) => q.eq("userId", a.userId)).order("desc").take(200);
  for (const run of runs) {
    if (run.userId !== a.userId || !run.pending) continue;
    if (!rid && (run.threadId ?? null) !== (a.threadId ?? null)) continue;
    const out = run.pending.find((o) => o.name === name);
    if (out) return { run, out };
  }
  return null;
}

/** For `save` (tools/save.ts): what saving this output would read, by its run. */
export const pendingOutput = internalQuery({
  args: { userId: v.id("users"), threadId: v.optional(v.string()), name: v.string(), runId: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ error: string } | { runId: string; name: string; storageId: string; size: number; sha256: string }> => {
    const hit = await findPending(ctx, a);
    if (!hit) {
      const recent = await ctx.db.query("runs").withIndex("by_user", (q) => q.eq("userId", a.userId)).order("desc").take(50);
      const names = [...new Set(recent.filter((r) => (r.threadId ?? null) === (a.threadId ?? null)).flatMap((r) => (r.pending ?? []).map((o) => o.name)))].slice(0, 20);
      return { error: names.length ? `لا يوجد مخرج غير محفوظ بهذا الاسم. الموجود: ${names.join("، ")}` : "لا توجد مخرجات غير محفوظة في هذه المحادثة؛ شغّل python أولاً واكتب الملف في /output/" };
    }
    return { runId: hit.run._id as string, name: hit.out.name, storageId: hit.out.storageId as string, size: hit.out.size, sha256: hit.out.sha256 };
  },
});

/** Sources and the spaces a pending output's data may come from, for `place()` (tiers.ts and saveOutput). */
export async function pendingSources(ctx: QueryCtx | MutationCtx, run: Doc<"runs">) {
  const sources: Source[] = run.inputs.filter((i) => i.fileId && i.spaceId).map((i) => ({ type: "file", id: i.fileId!, spaceId: i.spaceId! }));
  const sensitive = new Set<Id<"spaces">>();
  for (const sid of run.fromSpaceIds ?? []) {
    const sp = await ctx.db.get(sid);
    if (sp?.sensitive) sensitive.add(sp._id);
  }
  return { sources, sensitive };
}

/**
 * plans/24: the files a `bash` command made in outputs/ that aren't outputs (an .xlsx, a chart .png),
 * recorded as a finished run's unsaved outputs, so `save` keeps each one exactly as it keeps a python
 * run's: tiers, delegation, «تراجع», and data from a sensitive space only in that space.
 */
export const commandOutputs = internalMutation({
  args: {
    userId: v.id("users"),
    threadId: v.optional(v.string()),
    spaceId: v.id("spaces"),
    fromSpaceIds: v.array(v.id("spaces")),
    command: v.string(),
    outputs: v.array(v.object({ storageId: v.id("_storage"), name: v.string(), size: v.number(), sha256: v.string() })),
  },
  handler: async (ctx, a): Promise<string> => {
    const now = Date.now();
    const runId = await ctx.db.insert("runs", {
      kind: "sandbox",
      userId: a.userId,
      spaceId: a.spaceId,
      status: "done",
      code: a.command.slice(0, MAX_CODE_CHARS),
      codeHash: sha256(a.command),
      inputs: [],
      outputs: [],
      threadId: a.threadId,
      pending: a.outputs,
      fromSpaceIds: a.fromSpaceIds,
      createdAt: now,
    });
    return runId;
  },
});

/**
 * plans/23 step 5: puts one of a `python` run's outputs in a space (the `save` tool, after delegation
 * or «نفّذ» decided it may). Write access and the placement rule are checked again now; data from a
 * sensitive space stays in that space, whoever saves it (managers too). `storageId` is a copy of the
 * pending bytes, made by the caller, so «تراجع» on this file never touches the preview.
 */
/** Where `save` would put a pending output when no space was named (for the card to pin), or null. */
export const saveTarget = internalQuery({
  args: { userId: v.id("users"), runId: v.string(), name: v.string(), scopeSpaceIds: v.array(v.string()), threadId: v.optional(v.string()) },
  handler: async (ctx, a): Promise<string | null> => {
    const actor = await actorFor(ctx, a.userId);
    const hit = actor ? await findPending(ctx, { userId: a.userId, name: a.name, runId: a.runId }) : null;
    if (!actor || !hit) return null;
    const { sources, sensitive } = await pendingSources(ctx, hit.run);
    try {
      return (await place(ctx, actor, sources, sensitive, undefined, new Set(a.scopeSpaceIds), { home: await homeSpaceOf(ctx, a.userId, a.threadId) })).space._id;
    } catch {
      return null;
    }
  },
});

export const saveOutput = internalMutation({
  args: {
    userId: v.id("users"),
    runId: v.string(),
    name: v.string(),
    storageId: v.id("_storage"),
    saveAs: v.optional(v.string()),
    targetSpaceId: v.optional(v.string()),
    scopeSpaceIds: v.array(v.string()),
    threadId: v.optional(v.string()),
    artifact: v.optional(v.object({ kind: artifactKind, content: v.string() })),
  },
  handler: async (ctx, a) => {
    const actor = await actorFor(ctx, a.userId);
    if (!actor) throw new Denied();
    const hit = await findPending(ctx, { userId: a.userId, name: a.name, runId: a.runId });
    if (!hit) throw new OneBaseError(keyed(msg("srv.save.gone")));
    const { run, out } = hit;
    const { sources, sensitive } = await pendingSources(ctx, run);
    const placed = await place(ctx, actor, sources, sensitive, a.targetSpaceId, new Set(a.scopeSpaceIds), { home: await homeSpaceOf(ctx, a.userId, a.threadId) });
    const space = placed.space;
    const name = outputName(a.saveAs?.trim() || out.name);
    const mime = mimeFor(name);
    const now = Date.now();
    const fileId = await ctx.db.insert("files", { spaceId: space._id, storageId: a.storageId, name, mime, size: out.size, sha256: out.sha256, version: 1, uploadedBy: a.userId, ingest: "pending", status: "active", updatedAt: now });
    await ctx.db.insert("fileVersions", { fileId, version: 1, storageId: a.storageId, name, mime, size: out.size, sha256: out.sha256, uploadedBy: a.userId, uploadedAt: now });
    await writeAudit(ctx, { userId: a.userId, action: "sandbox.save", resourceType: "file", resourceId: fileId, spaceId: space._id, detail: { fileName: name, size: out.size, runId: run._id, output: out.name } });
    await scheduleIngest(ctx, fileId);
    await fileAdded(ctx, fileId, a.userId);
    let artifactId: string | null = null;
    if (a.artifact) {
      try {
        artifactId = await insertArtifact(ctx, {
          spaceId: space._id,
          ownerId: a.userId,
          kind: a.artifact.kind,
          title: name,
          content: normalizeContent(a.artifact.kind, a.artifact.content),
          sources,
          classification: placed.classification,
          originSpaceId: placed.originSpaceId,
          threadId: run.threadId,
          runId: run._id,
          via: "sandbox",
        });
      } catch {
        artifactId = null; // too large / malformed for an artifact: the file is saved
      }
    }
    return { fileId: fileId as string, artifactId, spaceId: space._id as string, spaceName: space.kind === "personal" ? "مساحتي" : space.name, personal: space.kind === "personal", name };
  },
});

/** The person's own space (save to /me), or null (a member agent has none). */
export const personalSpaceId = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const actor = await actorFor(ctx, userId);
    if (!actor) return null;
    return await personalSpaceOf(ctx, actor)
      .then((s) => s._id as string)
      .catch(() => null);
  },
});

/** plans/23 step 5: an unsaved output of my own `python` run, as the chat's preview shows it. */
export const preview = action({
  args: { runId: v.string(), name: v.string() },
  handler: async (ctx, { runId, name }): Promise<{ name: string; kind: "markdown" | "html" | "table" | null; content: string | null; size: number }> => {
    const userId = await requireUserId(ctx);
    const p = await ctx.runQuery(internal.analysis.pendingOutput, { userId, name, runId });
    if ("error" in p) throw new Denied();
    const blob = await ctx.storage.get(p.storageId as Id<"_storage">);
    if (!blob) throw new Denied();
    const art = artifactForOutput(p.name, new Uint8Array(await blob.arrayBuffer()));
    return { name: p.name, kind: art?.kind ?? null, content: art?.content ?? null, size: p.size };
  },
});

/** Marks a run failed when the sandbox could not be reached at all. */
export const fail = internalMutation({
  args: { runId: v.id("runs"), error: v.string() },
  handler: async (ctx, { runId, error }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.status !== "running") return;
    await ctx.db.patch(runId, { status: "failed", exit: { code: null, timedOut: false, oomKilled: false, durationMs: 0, outputTruncated: false, error }, finishedAt: Date.now() });
  },
});

export const scopeFor = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => readableSpaceIds(ctx, userId),
});

/**
 * The UI entry point: the user picked the code, the files and the target space and pressed
 * "شغّل" (that press is the confirmation run_analysis requires). Scope = everything they can read.
 */
export const run = action({
  args: { code: v.string(), fileIds: v.array(v.string()), targetSpaceId: v.optional(v.string()), timeoutSeconds: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const scopeSpaceIds = await ctx.runQuery(internal.analysis.scopeFor, { userId });
    const r = await executeAnalysis({ ctx, userId, scopeSpaceIds }, args);
    return {
      runId: r.runId,
      ok: r.ok,
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      oomKilled: r.oomKilled,
      error: r.error ?? null,
      stdout: r.stdout,
      stderr: r.stderr,
      targetSpaceId: r.targetSpaceId,
      outputs: r.outputs,
      artifactIds: r.artifactIds,
    };
  },
});

/** Calls the agent tool exactly as the agent loop will: run() with a ToolContext. For tests and the Phase 6 loop. */
export const runToolAs = internalAction({
  args: { userId: v.id("users"), scopeSpaceIds: v.optional(v.array(v.string())), args: v.any(), threadId: v.optional(v.string()), agentId: v.optional(v.string()) },
  handler: async (ctx, { userId, scopeSpaceIds, args, threadId, agentId }): Promise<ToolResult> => {
    const scope: string[] = scopeSpaceIds ?? (await ctx.runQuery(internal.analysis.scopeFor, { userId }));
    return await runAnalysisTool.run({ ctx, userId, scopeSpaceIds: scope as Id<"spaces">[], threadId, agentId }, args);
  },
});

/** My own sandbox runs (a run can name input files from spaces others can't read, so runs are private). */
export const myRuns = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireActive(ctx);
    const rows = await ctx.db.query("runs").withIndex("by_user", (q) => q.eq("userId", me.userId)).order("desc").take(50);
    const titles = new Map<string, string>();
    for (const r of rows) {
      if (!r.threadId || titles.has(r.threadId)) continue;
      const t = await ctx.db.query("threadMeta").withIndex("by_thread", (q) => q.eq("threadId", r.threadId!)).unique();
      if (t && t.userId === me.userId && !t.test) titles.set(r.threadId, t.title || keyed(msg("note.aChat")));
    }
    return rows
      .filter((r) => r.kind === "sandbox")
      .map((r) => ({
        _id: r._id,
        thread: r.threadId && titles.has(r.threadId) ? { id: r.threadId, title: titles.get(r.threadId)! } : null,
        status: r.status,
        spaceId: r.spaceId,
        createdAt: r.createdAt,
        inputs: r.inputs.map((i) => ({ fileId: i.fileId ?? null, name: i.name })),
        outputs: r.outputs,
        artifactIds: r.artifactIds ?? [],
        exit: r.exit ?? null,
      }));
  },
});

export const getRun = query({
  args: { runId: v.string() },
  handler: async (ctx, { runId }) => {
    const me = await requireActive(ctx);
    const id = ctx.db.normalizeId("runs", runId);
    const run = id ? await ctx.db.get(id) : null;
    if (!run || run.userId !== me.userId || run.kind !== "sandbox") throw new Denied();
    return run;
  },
});
