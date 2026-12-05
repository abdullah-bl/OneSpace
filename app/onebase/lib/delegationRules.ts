// Delegation («التفويض», plans/21 §2): what a member agent may do without asking. Pure functions
// only (no database): the vocabulary, the one mapping from today's tool names to actions, and the
// decision. delegations.ts loads the rules and the call's facts; chat.ts acts on the answer.
//
// The vocabulary is kept apart from tool names on purpose: a rule says "create outputs in «المالية»"
// or "add rows to the connector «الموارد»", never "create_artifact". When plans/20 replaces today's
// tools with general ones, only `stepsOf` changes; the rules people wrote stay valid.
//
// The rules of the decision (all enforced in code, whatever any text said):
//   - No rule means ask. The most restrictive rule that covers the call wins: block > ask > allow.
//   - A rule only moves a call between allow / ask / block. It never reaches past what tiers.resolve
//     already refused (the space role, a sensitive space's data, a connector tool «محظور»), and a
//     connector tool set to «يحتاج موافقة» still asks.
//   - Tier 3 and anything without «تراجع» need a rule that names them: a broad rule (any action, any
//     kind of thing, any space, any tool of a connector) doesn't allow official documents, sensitive
//     spaces, public publishing, tasks, or a connector tool with no undo. A broad block still blocks.
//   - A turn started from outside content asks for anything without undo, even under an allow
//     (unless the admin turned that off for the agent).

import { generalSteps, isGeneral } from "./paths";
import { keyed, msg } from "./say";

export type Mode = "allow" | "ask" | "block";
export const MODES: Mode[] = ["allow", "ask", "block"];

/** Kinds of write inside OneSpace. */
export const ACTIONS = ["create", "edit", "delete", "share", "run", "message"] as const;
export type Action = (typeof ACTIONS)[number];

/** Kinds of thing a write lands on. */
export const THINGS = ["output", "list", "task", "memory", "skill", "message", "official", "public", "record"] as const;
export type Thing = (typeof THINGS)[number];

/** What a rule that names no kind of thing allows: things with «تراجع» that aren't official or public. */
export const ORDINARY: readonly Thing[] = ["output", "list", "memory", "skill", "message"];

/** `action` of a rule: an Action, "*" (any), or a connector's tool: "tool:<name>" / "tool:*". */
export const ANY = "*";
export const TOOL_PREFIX = "tool:";
export const ANY_TOOL = "tool:*";

export type Limit = {
  /** Runs a day under this rule. */
  perDay?: number;
  /** Rows one run may add, change or remove (lists; a connector's database tools, counted in its transaction). */
  rowsPerRun?: number;
  /** A named number field, and the highest value a run may write in it. */
  field?: string;
  max?: number;
};

export type Where = { kind: "spaces"; spaceIds?: string[]; things?: string[] } | { kind: "connector"; connectorId: string };

export type Rule = { _id: string; action: string; where: Where; mode: Mode; limit?: Limit; at?: number };

/** One part of a write: a call can be several (update_list adding rows and removing others). */
export type Step = { action: Action; thing: Thing; undo: boolean };

export type Call =
  | { kind: "space"; steps: Step[]; target: string | null; sensitive: boolean; tier: 1 | 2 | 3 }
  | { kind: "connector"; connectorId: string; tool: string; group: "read" | "change" | "delete"; undo: boolean; permission: Mode };

/** Why it asks: no rule, a broad rule that doesn't name it, an ask rule, the connector's own «يحتاج موافقة», outside content. */
export type Why = "none" | "broad" | "rule" | "connector" | "outside";

export type Decision = { mode: "allow"; rule: Rule } | { mode: "ask"; why: Why; rule?: Rule } | { mode: "block"; rule: Rule };

const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/**
 * The one mapping from today's tool names to actions (plans/20 changes only this). Null: a tool the
 * vocabulary doesn't know, which always asks. `connect` is decided from the connector's tool instead.
 */
export function stepsOf(tool: string, args: unknown): Step[] | null {
  const a = (args ?? {}) as Record<string, unknown>;
  switch (tool) {
    case "create_artifact":
    case "export_document":
      return [{ action: "create", thing: "output", undo: true }];
    case "update_artifact":
      return [{ action: "edit", thing: "output", undo: true }];
    case "write_app":
      return [{ action: a.appId ? "edit" : "create", thing: "output", undo: true }];
    case "run_analysis":
      return [{ action: "run", thing: "output", undo: true }];
    // plans/23 step 5: running python is a read (no steps); keeping one of its files is creating an output.
    case "save":
      return [{ action: "create", thing: "output", undo: true }];
    case "create_list":
      return [{ action: "create", thing: "list", undo: true }];
    case "update_list": {
      const steps: Step[] = [];
      if (arr(a.add).length || arr(a.update).length || arr(a.addColumns).length) steps.push({ action: "edit", thing: "list", undo: true });
      if (arr(a.remove).length) steps.push({ action: "delete", thing: "list", undo: true });
      return steps.length ? steps : [{ action: "edit", thing: "list", undo: true }];
    }
    case "create_task":
      return [{ action: "create", thing: "task", undo: false }];
    case "update_task":
      return [{ action: "edit", thing: "task", undo: false }];
    case "notify_colleague":
      return [{ action: "message", thing: "message", undo: true }];
    case "remember":
      // A space's memory is proposed to its managers: nothing to take back with «تراجع».
      return [{ action: "create", thing: "memory", undo: a.scope !== "space" }];
    case "create_skill":
      // plans/21 §6: a skill that declares a tool runs code, and saving a new version of an existing
      // one has no «تراجع» (the earlier versions are kept, not restored): only a rule that names skills
      // allows it, and a turn from outside content asks.
      return [{ action: "create", thing: "skill", undo: a.tool === undefined }];
    case "publish_output":
      return [{ action: "share", thing: a.audience === "public" ? "public" : "output", undo: false }];
    case "fill_template":
      return [{ action: "create", thing: "official", undo: false }];
    case "propose_record_set":
      return [{ action: "edit", thing: "record", undo: false }];
    default:
      // plans/20: a general tool (write, edit, run, share…) by its path's kind and operation, read
      // from the one table in lib/paths.ts (PATH_TABLE): the steps of the existing tool that does it.
      if (isGeneral(tool)) return generalSteps(tool, args, stepsOf) as Step[] | null;
      return null;
  }
}

/** Rows a call adds, changes or removes, where the arguments say (edits and deletes through a connector are counted in its transaction). */
export function rowsOf(tool: string, args: unknown): number {
  const a = (args ?? {}) as Record<string, unknown>;
  if (tool === "update_list") return arr(a.add).length + arr(a.update).length + arr(a.remove).length;
  if (tool === "create_list") return arr(a.rows).length;
  if (tool === "connect") {
    const inner = (a.arguments ?? {}) as Record<string, unknown>;
    return arr(inner.rows).length;
  }
  return 0;
}

/** The highest number written in a field with this name anywhere in the arguments (cells, rows, set…). */
export function highestIn(args: unknown, field: string): number | null {
  let best: number | null = null;
  const want = field.trim().toLowerCase();
  const walk = (x: unknown, depth: number) => {
    if (depth > 8 || x === null || typeof x !== "object") return;
    if (Array.isArray(x)) {
      for (const y of x) walk(y, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (k.trim().toLowerCase() === want) {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.replace(/[,،٬\s]/g, "")) : NaN;
        if (Number.isFinite(n)) best = best === null ? n : Math.max(best, n);
      }
      walk(v, depth + 1);
    }
  };
  walk(args, 0);
  return best;
}

/** Why a run would pass a rule's ceiling (rows, a field's maximum), or null. Runs a day are counted in delegations.claim. */
export function overLimit(limit: Limit | undefined, tool: string, args: unknown): string | null {
  if (!limit) return null;
  if (limit.rowsPerRun !== undefined) {
    const n = rowsOf(tool, args);
    if (n > limit.rowsPerRun) return `يغيّر ${n} صفاً، والتفويض يسمح بـ ${limit.rowsPerRun} في المرة`;
  }
  if (limit.field && limit.max !== undefined) {
    const top = highestIn(tool === "connect" ? ((args ?? {}) as any).arguments : args, limit.field);
    if (top !== null && top > limit.max) return `قيمة «${limit.field}» ${top}، والتفويض يسمح بـ ${limit.max} على الأكثر`;
  }
  return null;
}

const spacesOf = (r: Rule) => (r.where.kind === "spaces" ? (r.where.spaceIds ?? []) : []);
const thingsOf = (r: Rule) => (r.where.kind === "spaces" ? (r.where.things ?? []) : []);

/** The rule reaches this part of the call at all (broadly or by name). */
function covers(r: Rule, call: Call, step?: Step): boolean {
  if (call.kind === "connector") return r.where.kind === "connector" && r.where.connectorId === call.connectorId && (r.action === ANY_TOOL || r.action === TOOL_PREFIX + call.tool);
  if (r.where.kind !== "spaces" || !step) return false;
  if (r.action !== ANY && r.action !== step.action) return false;
  const things = thingsOf(r);
  if (things.length && !things.includes(step.thing)) return false;
  const spaces = spacesOf(r);
  return !spaces.length || (!!call.target && spaces.includes(call.target));
}

/** The rule names this part explicitly: its action, its kind of thing, and a sensitive target space by name. */
function names(r: Rule, call: Call, step?: Step): boolean {
  if (call.kind === "connector") return r.action === TOOL_PREFIX + call.tool;
  if (!step || r.action !== step.action || !thingsOf(r).includes(step.thing)) return false;
  return !call.sensitive || (!!call.target && spacesOf(r).includes(call.target));
}

/** This part may be allowed only by a rule that names it. */
function needsName(call: Call, step?: Step): boolean {
  if (call.kind === "connector") return !call.undo || call.group === "delete";
  return call.tier === 3 || call.sensitive || !step!.undo || !ORDINARY.includes(step!.thing);
}

const byAge = (a: Rule, b: Rule) => (a.at ?? 0) - (b.at ?? 0);

function decideOne(rules: Rule[], call: Call, step?: Step): Decision {
  const reach = rules.filter((r) => covers(r, call, step)).sort(byAge);
  const block = reach.find((r) => r.mode === "block");
  if (block) return { mode: "block", rule: block };
  if (call.kind === "connector" && call.permission === "block") return { mode: "ask", why: "connector" }; // refused before this (tiers.resolve)
  if (call.kind === "connector" && call.permission === "ask") return { mode: "ask", why: "connector" };
  const ask = reach.find((r) => r.mode === "ask");
  if (ask) return { mode: "ask", why: "rule", rule: ask };
  const allows = reach.filter((r) => r.mode === "allow");
  if (!allows.length) return { mode: "ask", why: "none" };
  const strict = needsName(call, step);
  // Named rules first (they are what the admin meant for this), then the broad ones.
  const named = allows.filter((r) => names(r, call, step));
  const allow = named[0] ?? (strict ? undefined : allows[0]);
  return allow ? { mode: "allow", rule: allow } : { mode: "ask", why: "broad" };
}

/** Whether the call has nothing «تراجع» can take back. */
export function lacksUndo(call: Call): boolean {
  return call.kind === "connector" ? !call.undo : call.steps.some((s) => !s.undo);
}

/**
 * The decision for one call of a member agent. `steps` null (a tool outside the vocabulary): asks.
 * Every part must be allowed for the call to run; the first part's rule is the one shown.
 */
export function decide(rules: Rule[], call: Call | null, o: { fromOutside: boolean; outsideAsks: boolean }): Decision {
  if (!call || (call.kind === "space" && !call.steps.length)) return { mode: "ask", why: "none" };
  const parts = call.kind === "connector" ? [decideOne(rules, call)] : call.steps.map((s) => decideOne(rules, call, s));
  const block = parts.find((d) => d.mode === "block");
  if (block) return block;
  const ask = parts.find((d) => d.mode === "ask");
  if (ask) return ask;
  const first = parts[0] as Extract<Decision, { mode: "allow" }>;
  if (o.fromOutside && o.outsideAsks && lacksUndo(call)) return { mode: "ask", why: "outside", rule: first.rule };
  return first;
}

/** Cleans a rule as the admin sent it; throws a plain message when it can't be a rule. */
export function normalizeRule(r: { action: string; where: Where; mode: string; limit?: Limit }): { action: string; where: Where; mode: Mode; limit?: Limit } {
  if (!MODES.includes(r.mode as Mode)) throw new Error(keyed(msg("srv.delegations.pickMode")));
  const posInt = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined);
  const limit: Limit = {};
  if (r.limit) {
    const perDay = posInt(r.limit.perDay);
    const rows = posInt(r.limit.rowsPerRun);
    if (perDay !== undefined) limit.perDay = Math.min(perDay, 100_000);
    if (rows !== undefined) limit.rowsPerRun = Math.min(rows, 500);
    const field = typeof r.limit.field === "string" ? r.limit.field.trim().slice(0, 80) : "";
    if (field && typeof r.limit.max === "number" && Number.isFinite(r.limit.max)) {
      limit.field = field;
      limit.max = r.limit.max;
    } else if (field || r.limit.max !== undefined) throw new Error(keyed(msg("srv.delegations.fieldLimit")));
  }
  const hasLimit = Object.keys(limit).length > 0;
  if (r.where.kind === "connector") {
    if (!r.where.connectorId) throw new Error(keyed(msg("srv.delegations.pickConnector")));
    const tool = r.action.startsWith(TOOL_PREFIX) ? r.action.slice(TOOL_PREFIX.length).trim() : "";
    if (!tool) throw new Error(keyed(msg("srv.delegations.pickConnectorTool")));
    return { action: tool === "*" ? ANY_TOOL : TOOL_PREFIX + tool.slice(0, 200), where: { kind: "connector", connectorId: r.where.connectorId }, mode: r.mode as Mode, ...(hasLimit ? { limit } : {}) };
  }
  if (r.action !== ANY && !(ACTIONS as readonly string[]).includes(r.action)) throw new Error(keyed(msg("srv.delegations.unknownAction")));
  const things = [...new Set((r.where.things ?? []).filter((t) => (THINGS as readonly string[]).includes(t)))];
  const spaceIds = [...new Set((r.where.spaceIds ?? []).map(String))].slice(0, 100);
  return { action: r.action, where: { kind: "spaces", spaceIds, things }, mode: r.mode as Mode, ...(hasLimit ? { limit } : {}) };
}
