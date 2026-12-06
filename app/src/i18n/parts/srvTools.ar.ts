// plans/22 step 3: server text people read (general tools, paths and tool checks), sent as a key and its values and worded in
// the reader's language. English is in srvTools.en.ts.

export const srvToolsAr = {
  // What a general tool is doing while it runs (tool.<name>, read by toolLabel)
  "tool.ls": "يعرض المحتويات…",
  "tool.read": "يقرأ…",
  "tool.search": "يبحث…",
  "tool.write": "يكتب…",
  "tool.edit": "يعدّل…",
  "tool.run": "يشغّل…",
  "tool.skill": "يحمّل المهارة…",
  "tool.share": "يشارك…",

  // Result lines on the action card
  "srv.general.skillFileSaved": "حُفظ {file} في /{skill}",
  // plans/23 step 5: a python output kept in a space.
  "srv.save.saved": "حُفظ {name} في {space}",
  "srv.save.mySpace": "مساحتي",
  "srv.save.gone": "لم يعد هذا الملف موجوداً؛ شغّل التحليل من جديد.",
  "srv.general.skillFileEdited": "عُدّل {file} في /{skill}",
  "srv.general.memoryEdited": "الذاكرة: صُحّح {changed} سطراً وحُذف {removed}.",
  // plans/24 step 3: a shell command, and what became of each file it changed.
  "srv.bash.ran": "شُغّل الأمر (رمز الخروج {code})",
  "srv.bash.ended": "توقف الأمر قبل أن ينتهي",
  "srv.bash.failed": "لم يعمل الأمر: {error}",
  "srv.bash.summary": "حُفظ {kept}، ينتظر الموافقة {waiting}، لم يُحفظ {notKept}",
  "srv.bash.ranWith": "{ran} · {summary}",
  "srv.bash.kept": "حُفظ: {path}",
  "srv.bash.waiting": "ينتظر الموافقة: {path}",
  "srv.bash.refused": "رُفض: {path}",
  "srv.bash.notKept": "لم يُحفظ: {path}",
  // plans/24 step 4: what the command asked OneSpace for (onespace …, a made tool's script).
  "srv.bash.callDone": "نُفّذ: {what}",
  "srv.bash.callWaiting": "ينتظر الموافقة: {what}",
  "srv.bash.callRefused": "رُفض: {what}",
} as const;
