// Shared contract for agent tools (Phases 2, 4, 5, 6). Each tool lives in its own file under
// onebase/tools/ and is listed in onebase/tools/index.ts. The model only picks a tool and its
// arguments; the tool itself checks permissions for the *user* (never trusts the model).

import type { Id } from "../_generated/dataModel";
import type { RuleSnapshot } from "../delegations";
import type { ActionCtx } from "../_generated/server";
import type { DbUndo } from "../lib/sourceQuery";

/** Who the tool runs as, and the limits of this turn. Identity comes from the session, never the model. */
export type ToolContext = {
  ctx: ActionCtx;
  userId: Id<"users">;
  /** Spaces this turn may touch: readable spaces of the user ∩ the agent's data scope ∩ the chosen scope chips. */
  scopeSpaceIds: Id<"spaces">[];
  /** Set when the turn is scoped to specific files ("اسأل عن هذا الملف"): tools stay inside them. (Phase 2, optional.) */
  scopeFileIds?: string[];
  /**
   * plans/24: spaces the person picked for this turn (@mentioned, or a mentioned file's). A sensitive
   * space goes into /workspace only when picked, or when the chat is in it or scoped to it.
   */
  chosenSpaceIds?: string[];
  threadId?: string;
  agentId?: string;
  taskId?: string;
  /** plans/14: the turn is in a chat the members of this space read. Nothing personal of the asker goes in. */
  sharedSpaceId?: Id<"spaces">;
  /** plans/18: for a tool that `edits` an output, the version this call is based on. Set by server code only. */
  expectVersion?: number;
  /**
   * plans/21 §5: how a write that needs it was approved. "auto": server code decided it runs at once
   * (tier 1); "user": the person pressed «نفّذ». Set by server code only (chat.ts), never the model.
   */
  approved?: "auto" | "user";
  /**
   * plans/21 §2: a member agent's run under a delegation with a rows-per-run ceiling. A connector's
   * database write changes at most this many rows (counted in its transaction). Server code only.
   */
  rowCeiling?: number;
  /**
   * plans/21 §6: what a made tool's script may call through the bridge is what this turn may call:
   * the tools offered to the model, whether a member agent runs it, and what the turn read so far
   * (data from a sensitive space stays in it). Set by server code only (chat.ts).
   */
  allowedTools?: string[];
  asAgent?: boolean;
  /** plans/21 §2: the turn started from outside content (a trigger): delegation asks for what has no «تراجع». */
  fromOutside?: boolean;
  readSoFar?: () => { spaceIds: string[]; fileIds: string[] };
};

/** plans/21 §6: a write a made tool's script asked for that waits for a person's «نفّذ». */
export type PendingWrite = {
  tool: string;
  label: string;
  args: unknown;
  tier: number;
  approvalSpaceId?: string;
  /** plans/18 / plans/24 step 3: an output's new version waits on the version it was made from. */
  baseVersion?: number;
};
/** plans/21 §6: a write a script made at once (tier 1), shown with its «تراجع» like any other. */
export type AutoRun = { tool: string; label: string; args: unknown; result: string; display?: string; artifactIds: string[]; undo: unknown; spaceIds: string[]; rule?: RuleSnapshot; approvalSpaceId?: string };

export type Citation = {
  fileId: string;
  fileName: string;
  page?: number;
  section?: string;
  quote: string;
  /** plans/12 guard: the file holds text aimed at the assistant; its passage is shown as data. */
  steering?: boolean;
};

export type ToolResult = {
  /** Text handed back to the model (may carry ids and details meant for it only). */
  content: string;
  /**
   * The action did not happen (a refused or invalid write, already rolled back): the chat reports it
   * as a failed step, with no «تراجع» card, and the model is told plainly that nothing changed.
   */
  failed?: boolean;
  /** What the user sees on the action card after «نفّذ». Without it the card shows the raw output folded. */
  display?: string;
  /** How «تراجع» reverses an action that ran without asking (tier 1, onebase/tiers.ts). */
  undo?: {
    deleteArtifacts?: string[];
    deleteFiles?: string[];
    deleteMemories?: string[];
    deleteSkills?: string[];
    deleteLists?: string[];
    /** plans/16: team messages the assistant sent (notify_colleague): withdrawn, not deleted. */
    withdrawMessages?: string[];
    lists?: { listId: string; deleteRows: string[]; restoreRows: { rowId?: string; cells: Record<string, string | number | boolean | null>; order: number }[]; dropColumns?: string[] };
    restore?: { artifactId: string; version: number };
    /** plans/21 §5: a database write through a connector: the rows as they were (lib/sourceQuery.ts DbUndo). */
    connector?: { sourceId: string; tool: string; write: DbUndo };
  };
  citations?: Citation[];
  /** Artifacts created or updated by the tool (shown in the side panel). */
  artifactIds?: string[];
  /** Spaces the tool touched, for the audit log. */
  spaceIds?: string[];
  /** plans/18: the version a tool that `edits` an output saved. */
  version?: number;
  /** plans/21 §6: the result as data, for a script calling this tool through the bridge (rows, text, ids). */
  data?: unknown;
  /** plans/21 §6 (run_tool): writes the script asked for that wait for «نفّذ»; chat.ts shows them as cards. */
  proposals?: PendingWrite[];
  /** plans/21 §6 (run_tool): writes the script made at once, each with its own «تراجع». */
  autoRuns?: AutoRun[];
  /** plans/23 step 5 (python): what the run wrote to /output, unsaved; the chat shows the asker a preview. */
  previews?: { runId: string; name: string; kind: "markdown" | "html" | "table" | null; size: number }[];
  /** plans/24 step 3 (bash): the command, its output and a line per change, shown folded in the step. */
  shell?: { command: string; output: string; lines: string[] };
};

export type AppTool<Args = any> = {
  name: string;
  /** Shown to the model. */
  description: string;
  /** Arabic label shown to the user while the tool runs, e.g. "يبحث في المستندات…". */
  label: string;
  /** JSON Schema for the arguments (used for constrained decoding). */
  parameters: Record<string, unknown>;
  /**
   * Optional: a rule JSON Schema can't say plainly (e.g. "code or skill"), checked with the schema
   * before the call runs or is proposed (tools/validate.ts). Returns what the model must fix, or null.
   */
  checkArgs?(args: Args): string | null;
  /** Write tools: the agent proposes, the user presses "نفّذ" before run() is called. */
  requiresConfirmation?: boolean;
  /**
   * plans/21 §5: a tool whose calls are reads or writes depending on what they call (connect). Decided
   * by server code per call, never the model: "read" runs with the reads; "write" goes through
   * tiers.resolve like a requiresConfirmation tool (run now, a «نفّذ» card, or refused); refused is
   * turned back to the model with the reason.
   */
  classify?(t: ToolContext, args: Args): Promise<"read" | "write" | { refused: string }>;
  /** Its output is data for the model, not an answer: after "نفّذ" the agent writes the reply from it. */
  answerAfterRun?: boolean;
  /**
   * plans/18: the existing output this call would write a new version of, if any. Such a call is
   * pinned to the version its answer began from, and refused once the output has moved on.
   */
  edits?(args: Args): string | null;
  /**
   * Optional: fills in, from the server, what the confirmation card must show and pin before it is
   * proposed (publish_output: the app's version and grants). Its result is what «نفّذ» runs.
   */
  prepare?(t: ToolContext, args: Args): Promise<Args>;
  /**
   * plans/20: a general tool (tools/general.ts) names a path, not an id. Code resolves it to the
   * existing tool that does the work and that tool's arguments (lib/paths.ts PATH_TABLE), before the
   * call is classified, tiered, delegated or proposed; refused: the path or the operation can't be.
   * Null: the general tool does it itself (a read of a list or an output, a memory correction).
   */
  lower?(t: ToolContext, args: Args): Promise<{ tool: string; args: Record<string, unknown> } | { refused: string } | null>;
  run(t: ToolContext, args: Args): Promise<ToolResult>;
};
