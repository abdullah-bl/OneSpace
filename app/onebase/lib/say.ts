// plans/22 step 3: the server's side of keyed text (src/i18n/msg.ts). A refusal, notice or label
// people read is built as msg(key, values); the screen words it in the reader's language. Where
// only a string can travel (a thrown error, a turn's label), keyed(m) carries the Arabic first and
// the key after an invisible mark; arabic(m) is the plain copy for the model and the audit log.

import { ar } from "../../src/i18n/ar";
import { keyed, unkey, type MsgValue } from "../../src/i18n/msg";

export { arabic, isMsg, keyed, msg, plainText, unkey, type Msg, type MsgKey, type MsgValue } from "../../src/i18n/msg";

/** An error's text without its key: what the model, a comment or a log gets. */
export function plainError(e: unknown): string {
  return unkeyText(errorString(e));
}
const unkeyText = (s: string) => unkey(s).plain;

/** An error's own text, without the runtime's «Uncaught Error:» prefix. */
const errorString = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Uncaught (?:OneBase)?Error:\s*/s, "") : String(e));

/** A thrown error as a value inside another message: its key when it is keyed, else its text. */
export function errorMsg(e: unknown): MsgValue {
  const s = errorString(e);
  return unkey(s).msg ?? s;
}

/** A text that may be keyed (a display line, an error's text) as a value inside another message. */
export function textMsg(s: string): MsgValue {
  return unkey(s).msg ?? s;
}

/** A tool's label inside another message («نُفّذ: {label}»): its key when the dictionaries have one, else its own words. */
export function toolLabelMsg(tool: { name: string; label: string }): MsgValue {
  const key = `tool.${tool.name}`;
  return key in ar ? { key } : tool.label.replace(/…$/, "");
}

/** A tool's running label, keyed by its name when the dictionaries have it (tool.<name>), else its own. */
export function toolLabel(tool: { name: string; label: string }): string {
  const key = `tool.${tool.name}`;
  return key in ar ? keyed({ key }) : tool.label;
}
