// Agent tool (plans/21 §4): a member agent working on a task asks a person a question. The question
// is a comment on the task and that person is told; the task then waits for their reply, which
// wakes the agent on the same task (lasting.ts). A message on the task, not a write that waits for
// approval. Offered only to a member agent in its own task thread (chat.ts turnContext).

import { internal } from "../_generated/api";
import { toolErrorText } from "./errors";
import type { AppTool, ToolContext, ToolResult } from "./types";

type Args = { person: string; question: string };

export const ask_person: AppTool<Args> = {
  name: "ask_person",
  label: "يسأل زميلاً…",
  description:
    "Asks a person a question about the task you are working on, when you need their answer to go on (a missing detail, a choice, a confirmation). " +
    "The question is posted as a comment on the task and the person is told. The task then waits: end your reply; you continue in this same task when they answer. " +
    "person: their name as it appears in the space.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["person", "question"],
    properties: {
      person: { type: "string", maxLength: 200 },
      question: { type: "string", maxLength: 2000 },
    },
  },
  async run(t: ToolContext, a: Args): Promise<ToolResult> {
    if (!t.asAgent || !t.threadId) return { failed: true, content: "هذه الأداة للوكلاء الأعضاء داخل مهامهم فقط." };
    try {
      const r = await t.ctx.runMutation(internal.lasting.askForTool, { userId: t.userId, threadId: t.threadId, person: a.person, question: a.question });
      return { content: r.content, display: r.display };
    } catch (e) {
      const error = toolErrorText(e, "تعذّر إرسال السؤال");
      return { failed: true, content: `لم يُرسل السؤال: ${error}` };
    }
  },
};
