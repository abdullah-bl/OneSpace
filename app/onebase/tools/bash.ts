// Agent tool `bash` (plans/24 steps 3–4): a shell command in this chat's sandbox session, in /workspace.
//
// Running is a read, as `python` is (plans/23): no card to run it. Before each command /workspace is
// synced with what this person (or agent member) may read now (lib/workspaceFiles.ts); the command
// gets its own bridge (lib/commandBridge.ts: one token, refused once the command is over, so
// `onespace …` and any script it runs call OneSpace as this person or agent); the runner reports the
// files it added, changed or removed. What changed is a write, at once (plan 24: no keep step): each change is mapped back to
// its plan 20 path (lib/bashChanges.ts) and goes through the same path as a model's `write` / `edit`
// of that path: lowered to today's tool (tools/general.ts), then tiers.resolve, delegation
// (routeWrite, claim), a card for what must ask, «تراجع» for what ran, the tool's own checks. So:
//   - my own space or /me: kept at once with «تراجع»;
//   - a shared space: what its delegation says (kept, a card that waits for «نفّذ», refused);
//   - read-only paths (files/, the text beside documents, skills/, chat/, me/tasks.md): dropped;
//   - a session that loaded a sensitive space: nothing is kept outside that space (plans/23);
//   - a file changed in OneSpace since the sync the command ran on is not overwritten (plan 20's
//     read before change);
//   - a card holds the bytes the command wrote (its arguments), so «نفّذ» applies exactly those.
// What the command asked OneSpace for through its bridge (a connector call that asks, a script's
// write) comes back with the change lines: done (with «تراجع»), a card, or refused. A file
// `onespace get` fetched is no change. The command, where each change went and its bridge run (whose
// calls are audited `tool.call`) are audited (`sandbox.exec`).

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { routeWrite } from "../delegations";
import type { Resolution } from "../tiers";
import { clipOutput, csvAsNewTable, diffListCsv, diffMemory, mapChange, outcomeLine, OUTPUT_EXTS, type Mapped, type Outcome } from "../lib/bashChanges";
import { openCommandBridge, type CommandBridge, type CommandBridgeOutcome } from "../lib/commandBridge";
import { execInSession, type ExecChange, type ExecResult } from "../lib/sandboxClient";
import { keyed, msg, plainError, plainText } from "../lib/say";
import { sha256Hex, syncWorkspace, type SyncedEntry, type WorkspaceSync } from "../lib/workspaceFiles";
import { RUN_LIMITS } from "./run_analysis";
import type { AppTool, AutoRun, PendingWrite, ToolContext, ToolResult } from "./types";
import { checkToolArgs } from "./validate";

type Args = { command: string; timeoutSeconds?: number };

/** A command's own time (plans/24): 60 s unless asked, at most 120 s, as `python`. */
const DEFAULT_SECONDS = 60;
const MAX_SECONDS = 120;
/** Writes one command may leave waiting for «نفّذ» (a turn shows at most 5 cards anyway). */
const MAX_WAITING = 5;
/** What the step under the answer keeps of the command's output (the model gets the runner's cut). */
const SHOWN_OUTPUT = 8000;

type Line = { path: string; outcome: Outcome; why?: string; to?: string };
type Read = { spaceIds: string[]; fileIds: string[] };
type Sensitive = { spaceId: string; name: string }[];
type Decided = { outcome: "kept"; autoRun: AutoRun; spaceIds: string[] } | { outcome: "waiting"; pending: PendingWrite } | { outcome: "refused"; why: string };

const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x ?? null));
const may = (t: ToolContext, name: string) =>
  !!t.allowedTools?.includes(name) ||
  // `save` keeps a command's file as python's companion does: allowed wherever python or writing an output is.
  (name === "save" && !!t.allowedTools?.some((n) => n === "python" || n === "create_artifact"));

/** A `write` / `edit` of a tree path as the existing tool that does it, as chat.ts lowers a model's call. */
async function lowered(t: ToolContext, name: "write" | "edit" | "run", args: Record<string, unknown>): Promise<{ tool: AppTool; args: Record<string, unknown> } | { refused: string }> {
  const { getTool } = await import("./index");
  const g = getTool(name)!;
  if (!may(t, name)) return { refused: `${name} is not available to this agent` };
  const c = checkToolArgs(g, args);
  if (c.problems.length) return { refused: c.problems.slice(0, 3).join("; ") };
  let l;
  try {
    l = await g.lower!(t, c.args as never);
  } catch (e) {
    l = { refused: plainError(e) };
  }
  if (l && "refused" in l) return { refused: l.refused };
  if (!l) return { tool: g, args: c.args as Record<string, unknown> };
  return named(t, l.tool, l.args);
}

/** A named tool's call (already lowered), checked against what this turn may call and the tool's schema. */
async function named(t: ToolContext, name: string, args: Record<string, unknown>): Promise<{ tool: AppTool; args: Record<string, unknown> } | { refused: string }> {
  const { getTool } = await import("./index");
  const tool = getTool(name);
  if (!tool || !may(t, name)) return { refused: `this agent may not do this (${name})` };
  const c = checkToolArgs(tool, args);
  if (c.problems.length) return { refused: c.problems.slice(0, 3).join("; ") };
  return { tool, args: c.args as Record<string, unknown> };
}

/**
 * One write, decided as chat.ts and the bridge decide a model's write: its tier where it lands (with
 * what the turn and the session read), the sensitive-space rule, delegation for a member agent, and
 * then run now (with «تراجع») or held as a card with these exact arguments. `ask`: it always asks
 * (removing list rows or memory lines, plan 20).
 */
async function decide(t: ToolContext, tool: AppTool, args: Record<string, unknown>, o: { read: Read; sensitive: Sensitive; ask?: boolean; baseVersion?: number }): Promise<Decided> {
  let kind: "read" | "write" | { refused: string };
  try {
    kind = tool.classify ? await tool.classify(t, args as never) : tool.requiresConfirmation ? "write" : "read";
  } catch (e) {
    kind = { refused: plainError(e) };
  }
  if (typeof kind === "object") return { outcome: "refused", why: kind.refused };
  if (kind === "read") return { outcome: "refused", why: "not a change" };
  const landing: { res: Resolution; target: string | null } = await t.ctx.runQuery(internal.tiers.resolveWithTarget, {
    userId: t.userId,
    tool: tool.name,
    args: plain(args),
    scopeSpaceIds: t.scopeSpaceIds as string[],
    ...(t.threadId ? { threadId: t.threadId } : {}),
    read: { spaceIds: o.read.spaceIds.slice(0, 200), fileIds: o.read.fileIds.slice(0, 500) },
  });
  if (typeof landing.res === "object") return { outcome: "refused", why: landing.res.refused };
  // plans/23: the session loaded a sensitive space; what the command wrote may hold its data, so it is kept only in that space.
  const away = o.sensitive.find((s) => s.spaceId !== landing.target);
  if (away) return { outcome: "refused", why: `this session loaded the sensitive space «${away.name}», and its data stays there` };
  let tier = landing.res;
  // As chat.ts: memory and skills nobody asked for, and removals, wait for «نفّذ».
  if (tier === 1 && (o.ask || tool.name === "remember" || tool.name === "create_skill")) tier = 2;
  const route = await routeWrite(t.ctx, { asAgent: !!t.asAgent, userId: t.userId, tool: tool.name, args: plain(args), tier, target: landing.target, ...(t.threadId ? { threadId: t.threadId } : {}), fromOutside: !!t.fromOutside });
  if (route.kind === "refused") return { outcome: "refused", why: route.reason };
  const pending: PendingWrite = { tool: tool.name, label: tool.label, args: plain(args), tier, ...(t.asAgent && landing.target ? { approvalSpaceId: landing.target } : {}), ...(o.baseVersion !== undefined ? { baseVersion: o.baseVersion } : {}) };
  if (route.kind === "proposal" || o.ask) return { outcome: "waiting", pending };
  const claimed = route.delegated ? await t.ctx.runMutation(internal.delegations.claim, { ruleId: route.delegated.ruleId, agentUserId: t.userId, tool: tool.name, args: plain(args) }) : null;
  if (claimed && "refused" in claimed) return { outcome: "refused", why: claimed.refused };
  if (claimed && "ask" in claimed) return { outcome: "waiting", pending };
  const release = async () => {
    if (claimed && "useId" in claimed) await t.ctx.runMutation(internal.delegations.release, { useId: claimed.useId });
  };
  let out: ToolResult;
  try {
    out = await tool.run({ ...t, approved: "auto", ...(o.baseVersion !== undefined ? { expectVersion: o.baseVersion } : {}), ...(claimed?.rowCeiling !== undefined ? { rowCeiling: claimed.rowCeiling } : {}) }, args as never);
  } catch (e) {
    await release();
    return { outcome: "refused", why: plainError(e) };
  }
  if (out.failed) {
    await release();
    return { outcome: "refused", why: out.content };
  }
  return {
    outcome: "kept",
    spaceIds: out.spaceIds ?? [],
    autoRun: plain({ tool: tool.name, label: tool.label, args, result: out.content, display: out.display, artifactIds: out.artifactIds ?? [], undo: out.undo ?? null, spaceIds: out.spaceIds ?? [], ...(route.delegated ? { rule: route.delegated.rule, ...(t.asAgent && landing.target ? { approvalSpaceId: landing.target } : {}) } : {}) }) as AutoRun,
  };
}

const idOf = (source: string | undefined, prefix: string) => (source?.startsWith(`${prefix}:`) ? source.slice(prefix.length + 1) : undefined);

function decodeText(b64: string): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(b64, "base64"));
  } catch {
    return null;
  }
}

type Work = { c: ExecChange; m: Extract<Mapped, { tree: string }>; text: string; was?: SyncedEntry };

/** The command's changes as writes, one line each. */
async function keep(t: ToolContext, res: ExecResult, sync: WorkspaceSync, key: string, read: Read, sensitive: Sensitive, commandText: string): Promise<{ lines: Line[]; autoRuns: AutoRun[]; proposals: PendingWrite[]; spaceIds: string[] }> {
  const lines: Line[] = [];
  const autoRuns: AutoRun[] = [];
  const proposals: PendingWrite[] = [];
  const touched = new Set<string>();
  const note = (path: string, outcome: Outcome, why?: string, to?: string) => lines.push({ path, outcome, ...(why ? { why } : {}), ...(to ? { to } : {}) });
  if (res.timedOut || res.oomKilled || res.sessionEnded) {
    for (const c of res.changes) note(c.path, "notKept", "the command didn't finish");
    return { lines, autoRuns, proposals, spaceIds: [] };
  }
  const synced = new Map(sync.entries.map((e) => [e.path, e]));
  // Files `onespace get` fetched during the command: the session record holds them now with these bytes.
  const held = res.changes.some((c) => c.kind !== "removed")
    ? ((await t.ctx.runQuery(internal.workspaceFiles.held, { userId: t.userId, key })) as { entries: { path: string; sha256: string }[]; fetched: string[] } | null)
    : null;
  const fetched = new Map((held?.entries ?? []).filter((e) => held!.fetched.includes(e.path)).map((e) => [e.path, e.sha256]));

  // Where each change lands, and its text.
  const work: Work[] = [];
  const exports: { path: string; m: Extract<Mapped, { at: "export" }>; c: ExecChange }[] = [];
  const files: { path: string; spaceId: string; name: string; c: ExecChange }[] = [];
  for (const c of res.changes) {
    if (c.kind !== "removed" && c.sha256 && fetched.get(c.path) === c.sha256) continue;
    const m = mapChange(c.path, sync.spaces);
    if (m.at === "readOnly") {
      note(c.path, "notKept", m.why);
      continue;
    }
    if (m.at === "notKept") {
      note(c.path, "notKept", m.why);
      continue;
    }
    // The export skill's file: its bytes aren't needed, the output's saved version is rendered again (below).
    if (m.at === "export" && c.kind !== "removed") {
      exports.push({ path: c.path, m, c });
      continue;
    }
    // A file (an .xlsx, a chart): kept through `save`, below.
    if (m.at === "file") {
      if (c.kind === "removed") note(c.path, "notKept", "files are deleted by people on their pages; it is back on the next command");
      else files.push({ path: c.path, spaceId: m.spaceId, name: m.name, c });
      continue;
    }
    if (c.kind === "removed" && m.at !== "memory") {
      note(c.path, "notKept", "outputs, lists, apps and skills are deleted by people on their pages; it is back on the next command");
      continue;
    }
    let text = "";
    if (c.kind !== "removed") {
      if (c.dataOmitted || c.b64 === undefined) {
        note(c.path, "notKept", `${((c.size ?? 0) / 1048576).toFixed(1)} MB: over the ${RUN_LIMITS.outputMb} MB one command may keep in all; write it again in a command of its own`);
        continue;
      }
      const decoded = decodeText(c.b64);
      if (decoded === null) {
        note(c.path, "notKept", "only text files are kept here");
        continue;
      }
      text = decoded;
    }
    work.push({ c, m, text, ...(synced.get(c.path) ? { was: synced.get(c.path) } : {}) });
  }

  // Read before change (plan 20): what OneSpace holds at each path now, against what the command ran on.
  const scope = scopeOf(t);
  const now = work.length
    ? new Map(((await t.ctx.runQuery(internal.workspaceFiles.contents, { userId: t.userId, ...scope, ...(t.threadId ? { threadId: t.threadId } : {}), paths: work.map((w) => w.c.path) })) as { path: string; text: string }[]).map((x) => [x.path, x.text]))
    : new Map<string, string>();
  const fresh: (Work & { base: string })[] = [];
  for (const w of work) {
    const cur = now.get(w.c.path);
    const moved = w.was ? cur === undefined || sha256Hex(cur) !== w.was.sha256 : cur !== undefined;
    if (moved) note(w.c.path, "refused", "it changed in OneSpace since this command started; run the command again on the new version");
    else fresh.push({ ...w, base: cur ?? "" });
  }

  const ctx = { read, sensitive };
  let waiting = 0;
  type Applied = { outcome: "kept" | "waiting" | "refused"; why?: string; to?: string };
  /** Decides one write for these paths; notes a line for each unless `quiet` (the caller writes one line for several writes). */
  const apply = async (paths: string[], call: { tool: AppTool; args: Record<string, unknown> } | { refused: string }, o: { ask?: boolean; baseVersion?: number; quiet?: boolean } = {}): Promise<Applied> => {
    let r: Applied;
    if ("refused" in call) r = { outcome: "refused", why: call.refused };
    else {
      const d = await decide(t, call.tool, call.args, { ...ctx, ...o });
      const to = call.tool.name;
      if (d.outcome === "waiting" && waiting >= MAX_WAITING) r = { outcome: "refused", why: `more than ${MAX_WAITING} changes would wait for approval in one command; change fewer at a time`, to };
      else if (d.outcome === "kept") {
        autoRuns.push(d.autoRun);
        for (const s of d.spaceIds) touched.add(s);
        r = { outcome: "kept", to };
      } else if (d.outcome === "waiting") {
        waiting++;
        proposals.push(d.pending);
        r = { outcome: "waiting", to };
      } else r = { outcome: "refused", why: d.why, to };
    }
    if (!o.quiet) for (const p of paths) note(p, r.outcome, r.why, r.to);
    return r;
  };

  // Apps: every file of one app in one command is one version (plan 20), so their writes are merged.
  const apps = new Map<string, { paths: string[]; call: { tool: AppTool; args: Record<string, unknown> } | null; refused?: string }>();
  for (const w of fresh) {
    const path = w.c.path;
    switch (w.m.at) {
      case "output": {
        const call = await lowered(t, "write", { path: w.m.tree, content: w.text });
        if ("refused" in call) {
          await apply([path], call);
          break;
        }
        const artifactId = idOf(w.was?.source, "artifact");
        if (w.was && call.args.artifactId !== artifactId) {
          await apply([path], { refused: "its name doesn't match the output it was; change it with write" });
          break;
        }
        const version = artifactId ? ((await t.ctx.runQuery(internal.workspaceTree.outputText, { userId: t.userId, artifactId })) as { version: number } | null)?.version : undefined;
        await apply([path], call, version !== undefined ? { baseVersion: version } : {});
        break;
      }
      case "list": {
        const listId = idOf(w.was?.source, "list");
        if (!listId) {
          const table = csvAsNewTable(w.text);
          await apply([path], typeof table === "object" ? { refused: table.error } : await lowered(t, "write", { path: w.m.tree, content: table }));
          break;
        }
        const d = diffListCsv(w.base, w.text);
        if ("error" in d) {
          await apply([path], { refused: d.error });
          break;
        }
        const list = (await t.ctx.runQuery(internal.workspaceTree.listForPath, { userId: t.userId, listId })) as { rows: { id: string; short: string }[] } | null;
        if (!list) {
          await apply([path], { refused: "the list is gone" });
          break;
        }
        const idFor = new Map(list.rows.map((r) => [r.short, r.id]));
        const update = d.update.map((u) => ({ rowId: idFor.get(u.short)!, cells: u.cells }));
        const remove = d.remove.map((s) => idFor.get(s)!).filter(Boolean);
        const changes = d.add.length || update.length;
        if (!changes && !remove.length) {
          note(path, "notKept", "no row changed");
          break;
        }
        // Rows added or changed are one write; removing rows is another, which always asks (plan 20).
        const first = changes ? await apply([path], await named(t, "update_list", { listId, ...(d.add.length ? { add: d.add } : {}), ...(update.length ? { update } : {}) }), { quiet: true }) : null;
        if (first?.outcome === "refused" || !remove.length) {
          note(path, first!.outcome, first!.why, first!.to);
          break;
        }
        const removal = await apply([path], await named(t, "update_list", { listId, remove }), { ask: true, quiet: true });
        const rows = d.remove.join(", ");
        if (!first) note(path, removal.outcome, removal.outcome === "refused" ? removal.why : `removing ${rows}`, removal.to);
        else note(path, first.outcome, removal.outcome === "waiting" ? `removing ${rows} waits for approval` : `removing ${rows} was refused: ${removal.why}`, first.to);
        break;
      }
      case "appFile": {
        const app = apps.get(w.m.app!) ?? { paths: [], call: null };
        apps.set(w.m.app!, app);
        app.paths.push(path);
        if (app.refused) break;
        const call = await lowered(t, "write", { path: w.m.tree, content: w.text });
        if ("refused" in call) {
          app.refused = call.refused;
          break;
        }
        if (!app.call) app.call = call;
        else {
          const a = app.call.args as { files?: Record<string, string>; data?: unknown; uses?: unknown };
          const b = call.args as { files?: Record<string, string>; data?: unknown; uses?: unknown; appId?: string; title?: string };
          app.call = { tool: app.call.tool, args: { ...app.call.args, ...(b.appId && !app.call.args.appId ? { appId: b.appId } : {}), files: { ...(a.files ?? {}), ...(b.files ?? {}) }, ...(b.data !== undefined ? { data: b.data } : {}), ...(b.uses !== undefined ? { uses: b.uses } : {}) } };
          if (!Object.keys((app.call.args.files as object) ?? {}).length) delete app.call.args.files;
        }
        break;
      }
      case "skillFile":
        await apply([path], await lowered(t, "write", { path: w.m.tree, content: w.text }));
        break;
      case "memory": {
        if (!w.was && w.c.kind === "added" && !may(t, "remember")) {
          note(path, "notKept", "memory is off in this chat");
          break;
        }
        const d = diffMemory(w.base, w.text);
        if (!d) {
          note(path, "notKept", "no fact changed");
          break;
        }
        // A new fact is plan 20's append (remember); corrections and removals are its edit, which asks.
        const results: Applied[] = [];
        for (const line of d.append) results.push(await apply([path], await lowered(t, "write", { path: w.m.tree, content: line, append: true }), { quiet: true }));
        if (d.find) results.push(await apply([path], await lowered(t, "edit", { path: w.m.tree, find: d.find, replace: d.replace }), { ask: true, quiet: true }));
        // One line for the file: refused if anything was, else waiting if anything waits, else kept.
        const refused = results.find((r) => r.outcome === "refused");
        const outcome: Outcome = refused ? "refused" : results.some((r) => r.outcome === "waiting") ? "waiting" : "kept";
        note(path, outcome, refused?.why ?? `${d.append.length} fact(s) added${d.find ? "; corrections and removals wait for approval" : ""}`, "memory");
        break;
      }
    }
  }
  for (const app of apps.values()) {
    if (app.refused || !app.call) await apply(app.paths, { refused: app.refused ?? "nothing to keep" });
    else await apply(app.paths, app.call);
  }
  // plans/24 step 5: a .pdf/.docx/.pptx beside an output (the export skill's render.py) is that output's
  // export: export_document on it, as `run` of the script lowers to, after this command's own writes to
  // the output. The file is rendered again on the server from the output's saved version with the
  // platform's template, so what is kept always matches the output; the command's bytes are a preview.
  const changed = new Set(res.changes.map((c) => c.path));
  for (const e of exports) {
    const ext = OUTPUT_EXTS.find((x) => synced.has(`${e.m.output}${x}`) || changed.has(`${e.m.output}${x}`));
    if (!ext) {
      // No output of that name: a document the command made itself, kept as a file.
      files.push({ path: e.path, spaceId: e.m.spaceId, name: e.path.split("/").pop()!, c: e.c });
      continue;
    }
    await apply([e.path], await lowered(t, "run", { path: "/skills/export/render.py", inputs: [`${e.m.tree}${ext}`, e.m.format] }));
  }
  // Files: stored, recorded as this command's unsaved outputs (one run), then each one is `save`d
  // into its space like a python run's file.
  const sendable = files.filter((f) => {
    if (f.c.dataOmitted || f.c.b64 === undefined) {
      note(f.path, "notKept", `${((f.c.size ?? 0) / 1048576).toFixed(1)} MB: over the ${RUN_LIMITS.outputMb} MB one command may keep in all; write it again in a command of its own`);
      return false;
    }
    return true;
  });
  const bySpace = new Map<string, typeof sendable>();
  for (const f of sendable) bySpace.set(f.spaceId, [...(bySpace.get(f.spaceId) ?? []), f]);
  for (const [spaceId, group] of bySpace) {
    const outputs = [];
    for (const f of group) {
      const bytes = Buffer.from(f.c.b64!, "base64");
      const storageId = await t.ctx.storage.store(new Blob([bytes]));
      outputs.push({ storageId, name: f.name, size: bytes.length, sha256: f.c.sha256 ?? sha256Hex(bytes.toString("binary")) });
    }
    const runId = (await t.ctx.runMutation(internal.analysis.commandOutputs, { userId: t.userId, ...(t.threadId ? { threadId: t.threadId } : {}), spaceId: spaceId as Id<"spaces">, fromSpaceIds: sync.spaceIds as Id<"spaces">[], command: commandText, outputs })) as string;
    for (const f of group) await apply([f.path], await named(t, "save", { output: f.name, runId, spaceId }));
  }
  if (res.changesTruncated) note(`${res.changesTotal - res.changes.length} more`, "notKept", `a command keeps at most ${res.changes.length} changes; change fewer files at a time`);
  return { lines, autoRuns, proposals, spaceIds: [...touched] };
}

function scopeOf(t: ToolContext) {
  return {
    spaceIds: (t.scopeSpaceIds as string[]).map(String),
    ...(t.scopeFileIds ? { fileIds: t.scopeFileIds.map(String) } : {}),
    ...(t.chosenSpaceIds?.length ? { chosenSpaceIds: t.chosenSpaceIds.map(String) } : {}),
    // Memory follows the turn, as the general tools' does: without remember among its tools, memory.md isn't there.
    ...(t.allowedTools && !t.allowedTools.includes("remember") ? { memory: false } : {}),
  };
}

/** The result the model reads: exit code, output as the runner cut it, one line per change. */
function report(res: ExecResult, sync: WorkspaceSync, lines: Line[], bridged: CommandBridgeOutcome | null): string {
  const out: string[] = [];
  if (sync.restarted) out.push("(the session restarted: what was in .tmp/ is gone)");
  if (res.timedOut) out.push(`timed out (the session ended; the next command starts a new one)`);
  else if (res.oomKilled) out.push("out of memory (the session ended; the next command starts a new one)");
  else if (res.sessionEnded) out.push(`the session ended (${res.sessionEnded}${res.error ? `: ${res.error}` : ""})`);
  out.push(`exit code: ${res.exitCode ?? "none"}`);
  if (res.stdout) out.push(`stdout:\n${res.stdout.replace(/\n$/, "")}`);
  if (res.stderr) out.push(`stderr:\n${res.stderr.replace(/\n$/, "")}`);
  if (lines.length) out.push(`changes:\n${lines.map((l) => outcomeLine(l.path, l.outcome, l.why)).join("\n")}`);
  if (bridged?.lines.length) out.push(`onespace calls:\n${bridged.lines.join("\n")}`);
  if (lines.some((l) => l.outcome === "waiting") && !bridged?.proposals.length) out.push("What waits for approval is not done yet: say it will happen once approved.");
  // A refused or dropped change leaves OneSpace as it was, and that includes what an earlier command
  // already kept: without this line a model took its last refusal to mean nothing had been saved.
  if (lines.some((l) => l.outcome === "refused" || l.outcome === "notKept"))
    out.push("A change that was refused or not kept did not reach OneSpace: OneSpace still has what it had before this command, including anything an earlier command kept, and these files go back to that on your next command. Look at the file again before you say what is saved.");
  return out.join("\n");
}

export const bash: AppTool<Args> = {
  name: "bash",
  label: "يشغّل أمراً…",
  description:
    "Runs a bash command in this chat's sandbox, in /workspace (see /workspace/README.md): the files you may read here, as files, under spaces/<space>/ (files/, lists/<name>.csv, outputs/, apps/, tasks.md: the space's tasks with due dates and overdue marked), me/ and skills/. " +
    "No network. Python 3 with pandas, numpy, openpyxl and the usual data libraries; grep, sed, awk, find, jq, sqlite3, unzip. " +
    "Each command starts fresh: no shell or Python state is kept between commands, only files. Put scratch files in /workspace/.tmp/ (never kept). Run scripts as `bash x.sh` or `python x.py`. " +
    "Files you write under /workspace are kept to OneSpace right after the command, as writes: outputs/<name>.md|.html|.slides.md|.csv (a new output or version), " +
    "lists/<name>.csv (rows by their id; an empty id adds a row; a new .csv makes a list), apps/<app>/…, memory.md, me/skills/<name>/…, " +
    "outputs/<name>.pdf|.docx|.pptx beside an output (the export skill's script) as that output's file, " +
    "and any other file in outputs/ (.xlsx, .png, .jpg, .svg, a .pdf/.docx you made, .json, .zip) as a file saved in that space. " +
    "Read only (changes there are dropped): files/, the .md text beside documents, skills/, a space's tasks.md, chat/, me/tasks.md, README.md. " +
    "A change in a shared space may wait for approval; the result says what was kept, what waits and what wasn't. " +
    "Compute data with code (python, awk), not from text you read. timeoutSeconds: 60 by default, at most 120.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["command"],
    properties: {
      command: { type: "string", description: "The bash command, run in /workspace." },
      timeoutSeconds: { type: "number", minimum: 1, maximum: MAX_SECONDS },
    },
  },
  checkArgs: (a) => (typeof a?.command === "string" && a.command.trim() ? null : "send the command in command"),
  /** Running is a read (plans/23, plan 24): what it changes is decided change by change, inside. */
  async classify() {
    return "read";
  },
  async run(t: ToolContext, a: Args): Promise<ToolResult> {
    const command = String(a?.command ?? "");
    if (!t.threadId) return { content: "bash runs in a chat's sandbox session; there is no chat here", failed: true };
    const s = (await t.ctx.runQuery(internal.sandboxSessions.forRun, { userId: t.userId, threadId: t.threadId })) as { key: string } | null;
    if (!s) return { content: "this chat has no sandbox session", failed: true };
    const scope = scopeOf(t);
    let sync: WorkspaceSync;
    try {
      sync = await syncWorkspace(t.ctx, { userId: t.userId, sessionKey: s.key, threadId: t.threadId, scope });
    } catch (e) {
      const why = plainError(e);
      return { content: `the command did not run: ${why}`, failed: true, display: keyed(msg("srv.bash.failed", { error: why })) };
    }
    const turnRead = t.readSoFar?.() ?? { spaceIds: [], fileIds: [] };
    // The sensitive spaces this session has loaded since it started count as read too: their data stays in them,
    // for what the command writes in /workspace and for what it asks through its bridge.
    const sensitive = (await t.ctx.runQuery(internal.workspaceFiles.loadedSensitive, { userId: t.userId, key: s.key, spaceIds: sync.spaceIds })) as Sensitive;
    const read: Read = { spaceIds: [...new Set([...turnRead.spaceIds, ...sync.spaceIds, ...sensitive.map((x) => x.spaceId)])], fileIds: turnRead.fileIds };
    const timeoutSeconds = Math.min(Math.max(Math.round(Number(a?.timeoutSeconds) || DEFAULT_SECONDS), 1), MAX_SECONDS);

    // This command's own bridge (as each made tool's run has): what it calls is checked call by call.
    let bridge: CommandBridge;
    try {
      bridge = await openCommandBridge(t, { sessionKey: s.key, scope, command, timeoutMs: timeoutSeconds * 1000, read });
    } catch (e) {
      const why = plainError(e);
      return { content: `the command did not run: ${why}`, failed: true, display: keyed(msg("srv.bash.failed", { error: why })) };
    }
    let res: ExecResult;
    try {
      res = await execInSession(s.key, {
        command,
        timeoutSeconds,
        limits: { memoryMb: RUN_LIMITS.memoryMb, cpus: RUN_LIMITS.cpus, pids: RUN_LIMITS.pids, outputMb: RUN_LIMITS.outputMb },
        ...(bridge.bridge ? { bridge: bridge.bridge } : {}),
      });
    } catch (e) {
      const why = plainError(e);
      await bridge.finish(false, why);
      return { content: `the command did not run: ${why}`, failed: true, display: keyed(msg("srv.bash.failed", { error: why })) };
    }
    // The token is refused from here on; what its calls did comes back with the command.
    const bridged = await bridge.finish(!!res.ok, res.error);

    const kept = await keep(t, res, sync, s.key, read, sensitive, command);
    // Writes the command made through the bridge (onespace connector, a script's onespace calls) come back like a made tool's.
    const autoRuns = [...kept.autoRuns, ...bridged.autoRuns];
    const proposals = [...kept.proposals, ...bridged.proposals];
    await t.ctx.runMutation(internal.workspaceFiles.executed, {
      key: s.key,
      userId: t.userId,
      command,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      ...(res.sessionEnded ? { sessionEnded: res.sessionEnded } : {}),
      changes: res.changes.map((c) => ({ path: c.path, kind: c.kind, sha256: c.sha256, size: c.size })),
      outcomes: kept.lines.map((l) => ({ path: l.path, outcome: l.outcome, ...(l.to ? { to: l.to } : {}) })),
      spaceIds: sync.spaceIds as Id<"spaces">[],
      ...(bridged.calls ? { bridge: { runId: bridge.runId, calls: bridged.calls, refused: bridged.refused.length, waiting: bridged.proposals.length, done: bridged.autoRuns.length } } : {}),
    });

    const count = (o: Outcome) => kept.lines.filter((l) => l.outcome === o).length;
    const ran = res.timedOut || res.sessionEnded ? msg("srv.bash.ended") : msg("srv.bash.ran", { code: String(res.exitCode ?? "—") });
    const counted = kept.lines.length + bridged.autoRuns.length + bridged.proposals.length + bridged.refused.length;
    const summary = counted
      ? msg("srv.bash.summary", { kept: count("kept") + bridged.autoRuns.length, waiting: count("waiting") + bridged.proposals.length, notKept: count("notKept") + count("refused") + bridged.refused.length })
      : null;
    const callLines = [
      ...bridged.autoRuns.map((r) => keyed(msg("srv.bash.callDone", { what: r.display ? plainText(r.display) : r.label.replace(/…$/, "") }))),
      ...bridged.proposals.map((p) => keyed(msg("srv.bash.callWaiting", { what: p.label.replace(/…$/, "") }))),
      ...bridged.refused.map((r) => keyed(msg("srv.bash.callRefused", { what: r.detail ? `${r.tool}: ${r.detail}` : r.tool }))),
    ];
    return {
      content: report(res, sync, kept.lines, bridged),
      display: keyed(summary ? msg("srv.bash.ranWith", { ran, summary }) : ran),
      shell: {
        command: command.slice(0, 4000),
        output: clipOutput([res.stdout, res.stderr].filter(Boolean).join("\n"), SHOWN_OUTPUT),
        lines: [...kept.lines.slice(0, 60).map((l) => keyed(msg(`srv.bash.${l.outcome}`, { path: l.path }))), ...callLines.slice(0, 20)],
      },
      // What the command read (the whole /workspace) counts for the turn's later writes, as a read does.
      spaceIds: [...new Set([...sync.spaceIds, ...kept.spaceIds, ...bridged.spaceIds])],
      ...(autoRuns.length ? { autoRuns } : {}),
      ...(proposals.length ? { proposals } : {}),
    };
  },
};
