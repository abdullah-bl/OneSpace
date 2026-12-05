// Agent tool (plans/21 §4): a member agent's task waits for a date, or for an event in the task's
// space (a list row added or changed, a form reply, a file added). When it comes, the agent's next
// turn runs in the same task (lasting.ts). Waiting changes nothing outside the task: never a write
// that waits for approval. Offered only to a member agent in its own task thread.

import { internal } from "../_generated/api";
import { toolErrorText } from "./errors";
import type { AppTool, ToolContext, ToolResult } from "./types";

type Args = { date?: string; hours?: number; event?: { kind: string; list?: string; column?: string; value?: string }; note?: string };

export const wait_until: AppTool<Args> = {
  name: "wait_until",
  label: "ينتظر…",
  description:
    "Makes the task you are working on wait until a date, or until something happens in its space, then you continue in this same task. " +
    "Give one of: date (YYYY-MM-DD or YYYY-MM-DD HH:MM, Riyadh time), hours (from now), or event. " +
    "event.kind: row.added (a row added to a list), row.changed (a row changed; column and value narrow it), form.submitted, file.added; event.list: the list's name. " +
    "note: what you wait for, in a few words. After calling it, end your reply.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      date: { type: "string", description: "YYYY-MM-DD or YYYY-MM-DD HH:MM" },
      hours: { type: "number", minimum: 0, maximum: 8784 },
      event: {
        type: "object",
        additionalProperties: false,
        required: ["kind"],
        properties: {
          kind: { type: "string", enum: ["row.added", "row.changed", "form.submitted", "file.added"] },
          list: { type: "string" },
          column: { type: "string" },
          value: { type: "string" },
        },
      },
      note: { type: "string", maxLength: 200 },
    },
  },
  async run(t: ToolContext, a: Args): Promise<ToolResult> {
    if (!t.asAgent || !t.threadId) return { failed: true, content: "هذه الأداة للوكلاء الأعضاء داخل مهامهم فقط." };
    try {
      const r = await t.ctx.runMutation(internal.lasting.waitForTool, {
        userId: t.userId,
        threadId: t.threadId,
        ...(a.date ? { date: a.date } : {}),
        ...(typeof a.hours === "number" ? { hours: a.hours } : {}),
        ...(a.event ? { event: a.event } : {}),
        ...(a.note ? { note: a.note } : {}),
      });
      return { content: r.content, display: r.display };
    } catch (e) {
      const error = toolErrorText(e, "تعذّر ضبط الانتظار");
      return { failed: true, content: `لم يُضبط الانتظار: ${error}` };
    }
  },
};
