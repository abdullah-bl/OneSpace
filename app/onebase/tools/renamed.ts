// Tool names from before a rename, as agents' and levels' saved lists may still hold them, and as a
// model may still call them. Read through currentToolName wherever a saved list is compared with the
// registry, and through renamedCall where a model's call is matched to a tool (chat.ts).

const RENAMED_TOOLS: Record<string, string> = {
  query_source: "connect", // plans/21 §5: connectors
  run_analysis: "python", // plans/23 step 5: the code tool is called python; running is a read, saving is `save`
};

export const currentToolName = (name: string): string => RENAMED_TOOLS[name] ?? name;

/**
 * A call by an old name as a call to the tool that has it now, with its arguments in the new shape.
 * run_analysis {code | skill + script, fileIds, targetSpaceId?} → python {code | skill + script, files}:
 * the ids still work (python takes ids or paths); the target space is now save's.
 */
export function renamedCall(name: string, args: unknown): { name: string; args: unknown } {
  const to = RENAMED_TOOLS[name];
  if (!to) return { name, args };
  if (name === "run_analysis" && args && typeof args === "object" && !Array.isArray(args)) {
    const { fileIds, targetSpaceId: _target, ...rest } = args as Record<string, unknown>;
    return { name: to, args: { ...rest, ...(fileIds !== undefined ? { files: fileIds } : {}) } };
  }
  return { name: to, args };
}
