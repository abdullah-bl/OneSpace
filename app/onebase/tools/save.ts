// Agent tool `save` (plans/23 step 5): keeps one of a `python` run's /output files in a space. Running
// was a read; this is the write. It goes through tiers.resolve and delegation like any other write
// (allowed, needs approval, or blocked), with «تراجع»: saving to the person's own space runs at once,
// elsewhere it asks. The output is placed like a run's outputs always were (artifacts.place), from
// every space the run's session had loaded: data from a sensitive space can be saved only in that space.
// A card pins the run and the space, not the names.

import { OneBaseError } from "onebase/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { artifactForOutput } from "../lib/outputArtifacts";
import { keyed, msg } from "../lib/say";
import type { Resolved } from "../workspaceTree";
import type { AppTool, ToolContext, ToolResult } from "./types";

export type SaveArgs = { output: string; to?: string; name?: string; /** pinned by prepare */ runId?: string; spaceId?: string };

/** Where `to` points: a space (its folder or any path in it), or /me for the personal space. Undefined: the default place. */
async function targetOf(t: ToolContext, to: unknown): Promise<string | undefined | { refused: string }> {
  const s = typeof to === "string" ? to.trim() : "";
  if (!s) return undefined;
  if (/^\/?me(\/|$)/i.test(s)) {
    const id = await t.ctx.runQuery(internal.analysis.personalSpaceId, { userId: t.userId });
    return id ?? { refused: "لا توجد مساحة خاصة؛ احفظ في إحدى المساحات (to: /spaces/<الاسم>)" };
  }
  const r = (await t.ctx.runQuery(internal.workspaceTree.resolve, { userId: t.userId, scopeSpaceIds: t.scopeSpaceIds as string[], ...(t.threadId ? { threadId: t.threadId } : {}), path: s, create: true })) as Resolved;
  if (!r.ok) return { refused: `to: ${r.error}` };
  if (!r.spaceId) return { refused: "to: مساحة، مثل /spaces/<الاسم> أو outputs (مساحة هذه المحادثة) أو /me" };
  return r.spaceId;
}

const pending = (t: ToolContext, a: SaveArgs) =>
  t.ctx.runQuery(internal.analysis.pendingOutput, { userId: t.userId, ...(t.threadId ? { threadId: t.threadId } : {}), name: String(a?.output ?? ""), ...(a?.runId ? { runId: String(a.runId) } : {}) });

export const save: AppTool<SaveArgs> = {
  name: "save",
  label: "يحفظ المخرج…",
  requiresConfirmation: true,
  description:
    "Keeps a file a python run wrote to /output, as a file in a space (tables, pages and charts also open in the side panel). " +
    "output: its name in /output (e.g. report.xlsx). to: the space (/spaces/<name>, outputs for this chat's space, /me for the user's own); " +
    "default: where its input files are, else this chat's space or the user's own. name: a new file name (optional). " +
    "Save only what the user asked to keep or what must stay; a preview needs no saving.",
  parameters: {
    type: "object",
    required: ["output"],
    additionalProperties: false,
    properties: {
      output: { type: "string", description: "The file's name in /output." },
      to: { type: "string", description: "Where: /spaces/<name>, outputs, or /me." },
      name: { type: "string", description: "Save under this name (optional)." },
    },
  },
  /** A write; refused here when the output isn't there or `to` names no space. */
  async classify(t, a) {
    const p = await pending(t, a);
    if ("error" in p) return { refused: p.error };
    const target = a?.spaceId ? String(a.spaceId) : await targetOf(t, a?.to);
    if (target && typeof target === "object") return target;
    return "write";
  },
  /** The card pins the run and the space. */
  async prepare(t, a) {
    const p = await pending(t, a);
    if ("error" in p) return a;
    let target = a.spaceId ?? (await targetOf(t, a.to));
    if (target === undefined)
      target =
        (await t.ctx.runQuery(internal.analysis.saveTarget, { userId: t.userId, runId: p.runId, name: p.name, scopeSpaceIds: t.scopeSpaceIds as string[], ...(t.threadId ? { threadId: t.threadId } : {}) })) ?? undefined;
    return { ...a, output: p.name, runId: p.runId, ...(typeof target === "string" ? { spaceId: target } : {}) };
  },
  async run(t: ToolContext, a: SaveArgs): Promise<ToolResult> {
    const p = await pending(t, a);
    if ("error" in p) return { content: p.error, failed: true };
    const target = a.spaceId ?? (await targetOf(t, a.to));
    if (target && typeof target === "object") return { content: target.refused, failed: true };
    const blob = await t.ctx.storage.get(p.storageId as Id<"_storage">);
    if (!blob) throw new OneBaseError(keyed(msg("srv.save.gone")));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Its own copy: «تراجع» removes the saved file and never the preview it came from.
    const storageId = await t.ctx.storage.store(new Blob([bytes]));
    const saveAs = typeof a.name === "string" && a.name.trim() ? a.name.trim() : undefined;
    const art = artifactForOutput(saveAs ?? p.name, bytes);
    let r;
    try {
      r = await t.ctx.runMutation(internal.analysis.saveOutput, {
        userId: t.userId,
        runId: p.runId,
        name: p.name,
        storageId,
        ...(saveAs ? { saveAs } : {}),
        ...(target ? { targetSpaceId: target } : {}),
        scopeSpaceIds: t.scopeSpaceIds as string[],
        ...(t.threadId ? { threadId: t.threadId } : {}),
        ...(art ? { artifact: art } : {}),
      });
    } catch (e) {
      await t.ctx.storage.delete(storageId);
      throw e;
    }
    const artifactIds = r.artifactId ? [r.artifactId] : [];
    return {
      content: `حُفظ ${r.name} في ${r.spaceName} (fileId: ${r.fileId}${r.artifactId ? `، artifactId=${r.artifactId}` : ""}).`,
      display: keyed(msg("srv.save.saved", { name: r.name, space: r.personal ? msg("srv.save.mySpace") : r.spaceName })),
      artifactIds,
      spaceIds: [r.spaceId],
      undo: { deleteFiles: [r.fileId], deleteArtifacts: artifactIds },
    };
  },
};
