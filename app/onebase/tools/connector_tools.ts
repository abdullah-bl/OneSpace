// Agent tool (plans/21 §5): with many connector tools, the prompt lists connectors by name and
// description only (dataSources.sourcesContext); this loads one connector's tools before the model
// calls them with connect. Read-only, and only connectors this person may use in this chat. Offered
// whenever connect is (chat.ts), never on its own.

import { internal } from "../_generated/api";
import type { AppTool, ToolContext, ToolResult } from "./types";

export const connector_tools: AppTool<{ connector?: string }> = {
  name: "connector_tools",
  label: "يعرض أدوات موصّل…",
  description: "Lists the tools of one connector (from the connectors listed in the system prompt), with their arguments. Call it before using a connector whose tools aren't listed, then call them with `connect`.",
  parameters: { type: "object", additionalProperties: false, properties: { connector: { type: "string", description: "The connector id (or exact name) from the list." } }, required: ["connector"] },
  async run(t: ToolContext, a): Promise<ToolResult> {
    const r = await t.ctx.runQuery(internal.dataSources.toolsText, {
      userId: t.userId,
      connector: String(a?.connector ?? ""),
      ...(t.sharedSpaceId ? { spaceId: t.sharedSpaceId } : {}),
      ...(t.threadId ? { threadId: t.threadId } : {}),
    });
    return "error" in r ? { content: r.error } : { content: r.text };
  },
};
