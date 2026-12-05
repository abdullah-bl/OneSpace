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
} as const;
