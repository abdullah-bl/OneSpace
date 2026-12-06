// Registry of every agent tool. Admins pick from this list when defining an agent (Phase 6);
// they never write tools. Add each new tool here.

import { readFileTool } from "./read_file";
import { searchDocumentsTool } from "./search_documents";
import type { AppTool } from "./types";
import { runAnalysisTool } from "./run_analysis";
import { python } from "./python";
import { save } from "./save";
import { create_artifact } from "./create_artifact";
import { update_artifact } from "./update_artifact";
import { query_records } from "./query_records";
import { my_records } from "./my_records";
import { fill_template } from "./fill_template";
import { propose_record_set } from "./propose_record_set";
import { export_document } from "./export_document";
import { connect } from "./connect";
import { connector_tools } from "./connector_tools";
import { remember } from "./remember";
import { recall } from "./recall";
import { create_skill } from "./create_skill";
import { use_skill } from "./use_skill";
import { create_list } from "./create_list";
import { update_list } from "./update_list";
import { read_list } from "./read_list";
import { publish_output } from "./publish_output";
import { write_app } from "./write_app";
import { read_app } from "./read_app";
import { test_app } from "./test_app";
import { read_chat } from "./read_chat";
import { read_tasks } from "./read_tasks";
import { create_task } from "./create_task";
import { update_task } from "./update_task";
import { notify_colleague } from "./notify_colleague";
import { run_tool } from "./run_tool";
import { ask_person } from "./ask_person";
import { wait_until } from "./wait_until";
import { generalTools } from "./general";
import { bash } from "./bash";

export const tools: Record<string, AppTool> = {
  // Phase 4: outputs, records, templates
  create_artifact,
  update_artifact,
  query_records,
  my_records,
  fill_template,
  // plans/17 §5: an Excel file in the chat becomes a record set (the server proposes, the user confirms)
  propose_record_set,
  export_document,
  // Phase 5 → plans/23 step 5: Python in the chat's sandbox session (a read), and keeping what it made (a write).
  python,
  save,
  // Phase 2 (RAG)
  [searchDocumentsTool.name]: searchDocumentsTool,
  [readFileTool.name]: readFileTool,
  // plans/21 §5: connectors (was query_source, plans/08 §C): each call allowed, asked or refused by its tool's permission
  connect,
  // plans/21 §5: loads one connector's tools when there are too many to list in the prompt. Comes with connect (chat.ts).
  connector_tools,
  // plans/09: memory. Not part of any agent's list: every agent gets them while memory is on (chat.ts).
  remember,
  recall,
  // The user's own skills («مهاراتي»): every agent may save one when asked.
  create_skill,
  // plans/09 §2: loads a skill from the prompt's index (mine, or the chat's space's).
  use_skill,
  // plans/10: live lists («القوائم»), every agent: tracked items belong in a list, not a static table.
  create_list,
  update_list,
  read_list,
  read_chat,
  read_tasks,
  // Tasks: create/assign and move them on, as the person could on the screen; always «نفّذ».
  create_task,
  update_task,
  notify_colleague,
  // plans/11: publish an output or an app (a plain page may carry a form bound to a list).
  publish_output,
  // plans/13: build an app (files, handlers, list grants), test it in a browser, read it back.
  write_app,
  read_app,
  test_app,
  // plans/21 §6: a tool someone made (a script in a skill), run with the bridge; every call checked.
  run_tool,
  // plans/21 §4: a member agent on a task asks a person, or waits for a date or an event (lasting.ts).
  ask_person,
  wait_until,
};

/** plans/21 §4: what a member agent gets in its own task thread, whatever its tool list (chat.ts). */
export const AGENT_TASK_TOOLS = ["ask_person", "wait_until"];

/** Memory tools follow the employee's level and the chat («بلا ذاكرة»), not the agent's tool list. */
export const MEMORY_TOOLS = ["remember", "recall"];
/** Tools every agent gets, whatever its tool list: the user's own skills and the lists they can write (checked per call). */
/** Tools that come with another one (never in an agent's list): connector_tools with connect. */
export const COMPANION_TOOLS: Record<string, string> = { connector_tools: "connect", save: "python" };
export const PERSONAL_TOOLS = ["create_skill", "use_skill", "create_list", "update_list", "read_list", "read_chat", "read_tasks", "create_task", "update_task", "notify_colleague", "publish_output", "write_app", "read_app", "test_app", "run_tool"];

export { currentToolName, renamedCall } from "./renamed";

/**
 * A tool by name: the registry's, or a general one (plans/20). The general tools are kept apart from
 * `tools`: they are never in an agent's saved list and an admin doesn't pick them; they come with the
 * workspace's toolMode "simple" (chat.ts).
 */
export function getTool(name: string): AppTool | undefined {
  if (Object.hasOwn(tools, name)) return tools[name];
  if (Object.hasOwn(generalTools, name)) return generalTools[name];
  if (Object.hasOwn(SHELL_TOOLS, name)) return SHELL_TOOLS[name];
  return Object.hasOwn(LEGACY_TOOLS, name) ? LEGACY_TOOLS[name] : undefined;
}

/**
 * plans/24 step 3: the shell. Like the general tools it is never in an agent's saved list and an admin
 * doesn't pick it: toolMode "simple" offers it to an agent that may run code (lib/paths.ts simpleTools),
 * and so does "shell" (step 5: lib/paths.ts shellToolNames, tools/shell.ts); "full" doesn't. Its changes are writes of the tools they lower to, so
 * an agent keeps only what its own tools and delegation allow.
 */
export const SHELL_TOOLS: Record<string, AppTool> = { bash };

/**
 * Tools under a name the model is no longer offered, kept so what was made with them still works: a
 * «نفّذ» card proposed before the rename runs as proposed (plans/23: run_analysis saved its outputs).
 * A new call by an old name goes to the new tool (renamed.ts).
 */
export const LEGACY_TOOLS: Record<string, AppTool> = { run_analysis: runAnalysisTool };

export { generalTools };
