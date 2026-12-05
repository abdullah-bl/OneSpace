// «عدّل بالمساعد» (plans/21 §7): the assistant changes one part of an output and leaves the rest as it
// was. The part is given by its exact text; it must occur exactly once, so the change can't land in
// the wrong place. Written over the version the request was pinned to (plans/18), like any edit.

import { OneBaseError } from "onebase/values";

export function replaceOnce(text: string, find: string, replacement: string, where = "المخرج"): string {
  if (!find) throw new OneBaseError("replace.find فارغ: أرسل نص الجزء المراد تغييره كما هو");
  const at = text.indexOf(find);
  if (at < 0) throw new OneBaseError(`لم يُحفظ شيء: النص المراد تغييره غير موجود في ${where} كما أُرسل (تغيّر أو نُسخ بغير حروفه). أرسله كما هو حرفاً بحرف، أو أرسل المحتوى كاملاً.`);
  if (text.indexOf(find, at + 1) >= 0) throw new OneBaseError(`لم يُحفظ شيء: النص المراد تغييره يتكرر في ${where}؛ أرسل جزءاً أطول يحدده.`);
  return text.slice(0, at) + replacement + text.slice(at + find.length);
}
