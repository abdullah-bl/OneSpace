// plans/21 §4 (lasting work): what a task's waiting looks like on a screen (the task card, the
// agent's page). Pure: no database. lasting.ts writes `tasks.waiting`; this only shapes it.

import type { Doc, Id } from "../_generated/dataModel";

export type Waiting = NonNullable<Doc<"tasks">["waiting"]>;

/** The waiting state for a screen: its kind, the person asked (by name), the date, the event's kind. */
export function waitShape(w: Waiting, askedOfName: string | null) {
  return {
    kind: w.kind,
    agentUserId: w.agentUserId as Id<"users">,
    askedOf: w.askedOf ?? null,
    askedOfName,
    until: w.until ?? null,
    event: w.event?.kind ?? null,
    note: w.note ?? null,
    since: w.since,
  };
}

/** How long a member agent's open task may go without a turn before it counts as stuck (AGENT_STUCK_HOURS, default 24). */
export const stuckHours = () => {
  const n = Number(process.env.AGENT_STUCK_HOURS);
  return Number.isFinite(n) && n > 0 ? n : 24;
};

/**
 * Stuck: open (new or in progress), still assigned to the agent, not waiting on anything, and no turn
 * of the agent started on it for `hours`. A task sent for review waits for its manager, not the agent.
 */
export function isStuck(task: Doc<"tasks">, agentUserId: Id<"users">, now: number, hours: number): boolean {
  if (task.status !== "new" && task.status !== "inProgress") return false;
  if (task.waiting) return false;
  const assignees = task.assigneeIds ?? (task.assigneeId ? [task.assigneeId] : []);
  if (!assignees.includes(agentUserId)) return false;
  return (task.agentAt ?? task.createdAt) < now - hours * 3_600_000;
}
