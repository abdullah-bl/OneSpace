// A write tool's mutation throws on any refusal, so nothing it wrote before the refusal is kept
// (the transaction rolls back). The tool turns the error into a message the model can act on.

import { arabic, errorMsg, plainError, type Msg, type MsgValue } from "../lib/say";

const DENIED = /غير موجود أو لا تملك صلاحية|Denied/;

/** The error as plain Arabic for the model (a keyed error's Arabic, without its key). */
export function toolErrorText(e: unknown, denied: string | Msg) {
  const msg = plainError(e);
  return DENIED.test(msg) ? (typeof denied === "string" ? denied : arabic(denied)) : msg.slice(0, 600);
}

/** The same error as a value for a keyed display line, worded in the reader's language (plans/22). */
export function toolErrorMsg(e: unknown, denied: Msg): MsgValue {
  if (DENIED.test(plainError(e))) return denied;
  const m = errorMsg(e);
  return typeof m === "string" ? m.slice(0, 600) : m;
}
