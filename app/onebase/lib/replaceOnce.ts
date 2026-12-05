// «عدّل بالمساعد» (plans/21 §7): the assistant changes one part of an output and leaves the rest as it
// was. The part is given by its exact text; it must occur exactly once, so the change can't land in
// the wrong place. Written over the version the request was pinned to (plans/18), like any edit.

import { OneBaseError } from "onebase/values";
import { keyed, msg, type MsgValue } from "./say";

export function replaceOnce(text: string, find: string, replacement: string, where: MsgValue = msg("srv.replaceOnce.theOutput")): string {
  if (!find) throw new OneBaseError(keyed(msg("srv.replaceOnce.emptyFind")));
  const at = text.indexOf(find);
  if (at < 0) throw new OneBaseError(keyed(msg("srv.replaceOnce.notFound", { where })));
  if (text.indexOf(find, at + 1) >= 0) throw new OneBaseError(keyed(msg("srv.replaceOnce.repeated", { where })));
  return text.slice(0, at) + replacement + text.slice(at + find.length);
}
