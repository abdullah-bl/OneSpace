// plans/24 step 5: the tool set of toolMode "shell", Claude Code's shape. `bash` (tools/bash.ts) runs
// commands over /workspace; `read`, `edit` and `write` are plan 20's general tools (tools/general.ts) on
// tree paths, and also take the /workspace path a command showed (lib/paths.ts treePath, applied by
// chat.ts before anything reads the call); `search`, `skill` and `share` are plan 20's too. Only their
// descriptions differ here: they speak of bash and /workspace, not of `run`, `/output` or another tool
// the shell replaced. `test_app` takes the app's path (its browser runs on the app server, outside the
// sandbox, so it stays a tool). Each is lowered exactly as before, so tiers, delegation, cards,
// «تراجع» and the audit don't change.

import { generalTools, lowerAppTest, runLowered } from "./general";
import { test_app as testAppNamed } from "./test_app";
import { bash } from "./bash";
import { tools as registry } from "./index";
import type { AppTool } from "./types";

const PATH = {
  type: "string",
  description: "A workspace path, as bash shows it (spaces/<space>/outputs/report.md, me/memory.md) or as the tree writes it (/spaces/<space>/lists/<name>.table). Without a leading / it is in this chat's space.",
};

const read: AppTool = {
  ...generalTools.read!,
  description:
    "Reads one item with line numbers: an uploaded file's text (numbered sources to cite; pages='3-5'), a list as a table (one row a line, with its id r12; lines='501-1000'), " +
    "an output, an app's file, a skill's file, memory.md, a template's fields, /chat/this.md. Read an item before you edit or replace it. For data, use bash with Python instead.",
  parameters: { type: "object", additionalProperties: false, required: ["path"], properties: { path: PATH, lines: { type: "string" }, pages: { type: "string" } } },
};

const write: AppTool = {
  ...generalTools.write!,
  description:
    "Creates an item, or replaces it after a read; append: true adds lines to its end. The kind comes from the path: outputs/<title>.md (document), .html (page; its own scripts don't run), " +
    ".slides.md (slides), .csv (table); lists/<name>.table (a new list: first line `| id | الاسم:text | الحالة:status(لم تبدأ,منجزة) |`, then rows `| | منى | منجزة |`) for things people track; " +
    "apps/<name>/<file> for anything people fill in or compute (load the apps skill first); /me/skills/<name>/SKILL.md; memory.md (append one fact). Uploaded files are read only.",
  parameters: { type: "object", additionalProperties: false, required: ["path", "content"], properties: { path: PATH, content: { type: "string" }, append: { type: "boolean" } } },
};

const edit: AppTool = {
  ...generalTools.edit!,
  description:
    "Changes one exact piece of text in an item you read: `find` must appear once (all: true changes every place). A list is edited as its text: change a row's line (keep its id), " +
    "or take the line out to remove the row. Works on outputs, apps' files, lists, memory.md and your skills' files.",
  parameters: { type: "object", additionalProperties: false, required: ["path", "find", "replace"], properties: { path: PATH, find: { type: "string" }, replace: { type: "string" }, all: { type: "boolean" } } },
};

const search: AppTool = {
  ...generalTools.search!,
  description:
    "Searches by meaning (Arabic documents, not code) under a path, default everything this chat may read: results are numbered sources to cite. path /me searches memory and earlier chats. For exact text use grep in bash.",
  parameters: { type: "object", additionalProperties: false, required: ["query"], properties: { query: { type: "string" }, path: PATH } },
};

const skill: AppTool = {
  ...generalTools.skill!,
  description: "Loads a skill's instructions (from the list of skills): yours, this space's, or the platform's (apps, export, slides). Load the matching one before you start; its scripts run with bash.",
};

const share: AppTool = {
  ...generalTools.share!,
  description:
    'Publishes an output or app at a link (to: "space" | "workspace" | "public" — public only when asked and allowed; test an app first), or sends colleagues a message (to: their names, with message; path optional).',
  parameters: { type: "object", additionalProperties: false, required: ["to"], properties: { path: PATH, to: { description: '"space", "workspace", "public", or a list of colleagues\' names' }, message: { type: "string" } } },
};

const test_app: AppTool<{ path?: string; appId?: string; steps?: unknown }> = {
  name: "test_app",
  label: testAppNamed.label,
  description:
    "Tests an app (path apps/<name>) in a real headless browser, like a visitor: the steps you send, or the ones in its test.json. Returns JavaScript errors, console output, blocked requests, " +
    "each call to the app's API with the handler's response or traceback, the rows that would be written (nothing is saved), and the page's text. " +
    "Steps: {do:'fill', selector, value} · {do:'click', selector | text} · {do:'select', selector, value} · {do:'check', selector, value?:false} · {do:'wait', selector|text|ms} · {do:'expect', text, selector?}. " +
    "Fix what it reports and test again before you share the app.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: { path: PATH, appId: { type: "string" }, steps: (testAppNamed.parameters as { properties: Record<string, unknown> }).properties.steps },
  },
  checkArgs: (a) => (a?.path || a?.appId ? null : "send path: apps/<name>"),
  lower: (t, a) => lowerAppTest(t, a),
  async run(t, a) {
    return await runLowered(t, await lowerAppTest(t, a), async () => ({ content: "nothing to test", failed: true }));
  },
};

/**
 * The tools offered in toolMode "shell", by name. The named tools it keeps (ask_person, wait_until,
 * fill_template, propose_record_set, create_task, update_task) are the registry's own.
 */
export const shellTools: Record<string, AppTool> = { bash, read, edit, write, search, skill, share, test_app };

/** A tool as toolMode "shell" offers it: its shell version, or the registry's. */
export function shellTool(name: string): AppTool | undefined {
  if (Object.hasOwn(shellTools, name)) return shellTools[name];
  return Object.hasOwn(registry, name) ? registry[name] : undefined;
}

/** The tools whose `path` argument may be a /workspace path (chat.ts turns it into the tree's). */
export const SHELL_PATH_TOOLS = new Set(["read", "write", "edit", "search", "share", "ls", "run"]);
