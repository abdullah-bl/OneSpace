// Agent tool: saves a skill to «مهاراتي» (skills.ts) when the user asks for one ("اكتبها كمهارة",
// "احفظها مهارة", a pasted SKILL.md). Private to the user, so it runs at once with «تراجع» when
// their own message asks for a skill; otherwise it waits for «نفّذ» (chat.ts). It never grants a
// tool, a space or a file: a skill is only the user's own instructions, applied with /name.

import { internal } from "../_generated/api";
import type { AppTool, ToolContext, ToolResult } from "./types";
import { arabic, keyed, msg, plainText, textMsg } from "../lib/say";

type Args = {
  name: string;
  title?: string;
  description?: string;
  instructions: string;
  scope?: "user" | "space";
  runIds?: string[];
  tool?: { name: string; description: string; parameters?: Record<string, unknown>; uses?: { connectors?: string[]; data?: string[] }; code: string };
};

export const create_skill: AppTool<Args> = {
  name: "create_skill",
  label: "يحفظ مهارة…",
  requiresConfirmation: true,
  description:
    "Saves a skill to the user's «مهاراتي» (their own reusable instructions, run later with /name). Use it — not create_artifact — when the user asks to make, save or write something as a skill/مهارة, " +
    "or pastes a skill (e.g. a SKILL.md with name/description) to add. " +
    "name: the /name, 2–40 letters, digits, - or _, no spaces (e.g. arabic-writing). title: a short Arabic title. description: when to use it (≤ 300 chars). " +
    "instructions: the whole skill text, in one piece (≤ 16000 chars): merge any reference sections into it, condensed if needed; never leave parts for later. " +
    "scope: \"user\" (default) saves to the user's «مهاراتي»; \"space\" saves it for everyone in this chat's shared space (a manager approves a member's). " +
    "Saved from a chat, the skill also keeps the Python that ran successfully here (the last run, or the runIds you name, oldest first) to rerun on new files, " +
    "and the last output you wrote as the example whose shape is kept. Write the instructions as the steps around them (what to ask for, how to check the result), not the code again. " +
    "Never include keys, passwords or personal data. " +
    "To make a TOOL (a script that does a recurring job and is called later with run_tool), add `tool`: {name (snake_case), description, " +
    "parameters (JSON Schema of its arguments, type object), uses {connectors: [\"connector:tool\" it calls], data: [\"lists\"|\"files\"|\"outputs\"]}, code}. " +
    "The code is Python 3 run in a sandbox with no network: `import onespace`; `a = onespace.args()` gives its arguments; " +
    "`onespace.read(\"list\", listId)` → {rows: [{rowId, column: value}]}, `onespace.read(\"file\", fileId)` → {text}; " +
    "`onespace.connect(connector, tool, {...})` → {columns, rows, text}; `onespace.write(\"list\", listId, add=[...], update=[{rowId, cells}])`, " +
    "`onespace.write(\"output\", title=..., content=..., kind=\"markdown\")`. A call the runner may not make raises onespace.Refused; a change that needs approval " +
    "returns {\"status\": \"needs_approval\"} and is shown after the run. Print a short result. Saving again under the same skill name adds a new version.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["name", "instructions"],
    properties: {
      name: { type: "string", maxLength: 40 },
      title: { type: "string", maxLength: 80 },
      description: { type: "string", maxLength: 300 },
      instructions: { type: "string" },
      scope: { type: "string", enum: ["user", "space"] },
      runIds: { type: "array", items: { type: "string" }, maxItems: 3, description: "Sandbox runs of this chat to keep as the skill's scripts (default: the last successful one)." },
      tool: {
        type: "object",
        description: "A tool to save in this skill (see above).",
        required: ["name", "description", "code"],
        properties: {
          name: { type: "string", maxLength: 40 },
          description: { type: "string", maxLength: 300 },
          parameters: { type: "object" },
          uses: { type: "object", properties: { connectors: { type: "array", items: { type: "string" } }, data: { type: "array", items: { type: "string" } } } },
          code: { type: "string" },
        },
      },
    },
  },
  async run(t: ToolContext, a: Args): Promise<ToolResult> {
    let spaceId: string | undefined;
    if (a?.scope === "space") {
      spaceId = (await t.ctx.runQuery(internal.skills.spaceForTool, { userId: t.userId, threadId: t.threadId, scopeSpaceIds: t.scopeSpaceIds as string[] })) ?? undefined;
      if (!spaceId) return { content: "لم تُحفظ المهارة: هذه المحادثة ليست في مساحة مشتركة. احفظها في «مهاراتي» (scope=user).", display: keyed(msg("srv.createSkill.notSharedChat")) };
    }
    const r = await t.ctx.runMutation(internal.skills.createFromTool, { userId: t.userId, name: String(a?.name ?? ""), title: String(a?.title ?? ""), description: String(a?.description ?? ""), instructions: String(a?.instructions ?? ""), threadId: t.threadId, spaceId, runIds: Array.isArray(a?.runIds) ? a.runIds.map(String).slice(0, 3) : undefined, ...(a?.tool !== undefined ? { tool: a.tool } : {}) });
    if (!r.ok) return { content: `لم تُحفظ المهارة: ${plainText(r.error)}`, display: keyed(msg("srv.createSkill.notSaved", { error: textMsg(r.error) })), ...(a?.tool !== undefined ? { failed: true } : {}) };
    // plans/21 §6: a new version of a made tool in an existing skill (the earlier one is kept).
    if ("update" in r && r.update) {
      const m = msg("srv.createSkill.newVersion", { version: r.version, tool: a.tool!.name, name: r.name });
      return { content: `${arabic(m)} تُشغَّل بأداة run_tool.`, display: keyed(m) };
    }
    const keptM = r.files.length ? msg("srv.createSkill.kept", { files: r.files }) : "";
    const kept = typeof keptM === "string" ? keptM : arabic(keptM);
    if (r.space) {
      const m = msg(r.state === "active" ? "srv.createSkill.savedSpace" : "srv.createSkill.proposedSpace", { name: r.name, kept: keptM, space: r.space });
      return { content: arabic(m), display: keyed(m) };
    }
    return { content: `حُفظت المهارة /${r.name}${kept} في «مهاراتي». يشغّلها المستخدم بكتابة /${r.name} في أي محادثة.`, display: keyed(msg("srv.createSkill.savedMine", { name: r.name, kept: keptM })), undo: { deleteSkills: [r.id] } };
  },
};
