// plans/22 step 3: the server's side of keyed text (src/i18n/msg.ts). A refusal, notice or label
// people read is built as msg(key, values); the screen words it in the reader's language. Where
// only a string can travel (a thrown error, a turn's label), keyed(m) carries the Arabic first and
// the key after an invisible mark; arabic(m) is the plain copy for the model and the audit log.

import { ar } from "../../src/i18n/ar";
import { keyed, unkey } from "../../src/i18n/msg";

export { arabic, isMsg, keyed, msg, unkey, type Msg, type MsgKey } from "../../src/i18n/msg";

/** An error's text without its key: what the model, a comment or a log gets. */
export function plainError(e: unknown): string {
  return unkeyText(e instanceof Error ? e.message : String(e));
}
const unkeyText = (s: string) => unkey(s).plain;

/** A tool's running label, keyed by its name when the dictionaries have it (tool.<name>), else its own. */
export function toolLabel(tool: { name: string; label: string }): string {
  const key = `tool.${tool.name}`;
  return key in ar ? keyed({ key }) : tool.label;
}
