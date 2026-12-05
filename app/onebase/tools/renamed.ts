// Tool names from before a rename, as agents' and levels' saved lists may still hold them. Read
// through currentToolName wherever a saved list is compared with the registry.

const RENAMED_TOOLS: Record<string, string> = {
  query_source: "connect", // plans/21 §5: connectors
};

export const currentToolName = (name: string): string => RENAMED_TOOLS[name] ?? name;
