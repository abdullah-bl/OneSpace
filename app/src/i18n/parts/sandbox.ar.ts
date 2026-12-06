// plans/23 step 1 (knowing when the analysis environment is stale): Arabic keys, spread into ar.ts.
// English is in sandbox.en.ts. Screens: AdminConsole (overview); the server's refusal in run_tool.

export const sandboxAr = {
  "sandbox.title": "بيئة التحليل",
  "sandbox.state.working": "تعمل",
  "sandbox.state.outOfDate": "قديمة",
  "sandbox.state.unreachable": "لا تستجيب",
  "sandbox.state.unconfigured": "غير مضبوطة",
  // The same sentence in the admin console and in a refusal (a feature that needs a newer runner).
  "sandbox.outOfDate": "بيئة التحليل على الخادم قديمة. حدّثها بالأمر {command} من مجلد deploy.",
  "sandbox.oldList": "القديم: {list}.",
  "sandbox.old.runner": "خدمة التشغيل",
  "sandbox.old.image": "صورة التشغيل",
  "sandbox.old.checks": "فحص العزل",
  "sandbox.old.bridge": "الاتصال الذي تحتاجه الأدوات المصنوعة",
  // plans/23 step 3: a session keeps the analysis's variables and files between runs in one chat.
  "sandbox.old.sessions": "حفظ المتغيرات بين التشغيلات",
  // plans/24: the agent's shell (commands in the chat's sandbox, with the workspace as files).
  "sandbox.old.shell": "سطر الأوامر للمساعد",
  "sandbox.workspaceFull": "ملفات هذه المحادثة لا تتسع في بيئة التحليل ({mb} من {limit} MB)؛ أبلغ مدير المنصة.",
  "sandbox.shellOnly": "التحليل والأدوات المصنوعة تعمل، وسطر أوامر المساعد لا يعمل حتى تُحدَّث.",
  "sandbox.sessionsFull": "بيئة التحليل مشغولة الآن؛ أعد المحاولة بعد قليل.",
  "sandbox.plainStillWork": "التحليل العادي يعمل، والأدوات المصنوعة لا تعمل حتى تُحدَّث.",
  "sandbox.unreachableBody": "لا يصل التطبيق إلى خدمة التشغيل، فلا يعمل تحليل الملفات. تحقق منها على الخادم بالأمر {command}.",
  "sandbox.unconfiguredBody": "لم يُضبط SANDBOX_URL وSANDBOX_SECRET على الخادم، فلا يعمل تحليل الملفات.",
  "sandbox.runtime": "العزل: {runtime}",
  "sandbox.runtimeWeak": "أضعف من gVisor",
  // plans/23 step 2: gVisor. {doc} is where the install steps are (deploy/SETUP.md).
  "sandbox.state.gvisorMissing": "gVisor مطلوب وغير مثبّت",
  "sandbox.gvisorMissingBody": "يشترط هذا الخادم gVisor (SANDBOX_REQUIRE_GVISOR) لكن التشغيل يستخدم {runtime}، فلا يعمل تحليل الملفات. ثبّته كما في {doc}.",
  "sandbox.weakBody": "يعمل التحليل في Docker العادي ({runtime}). لعزل أقوى ثبّت gVisor كما في {doc}.",
  "sandbox.gvisorNoBridge": "لا تصل التشغيلات تحت gVisor إلى الاتصال الذي تحتاجه الأدوات المصنوعة. سجّل runsc مع {flag} كما في {doc}.",
  "sandbox.gvisorRequiredRun": "تحليل الملفات متوقف: يشترط هذا الخادم gVisor وهو غير مثبّت. أبلغ مدير المنصة.",
  "sandbox.copy": "انسخ",
  "sandbox.copied": "نُسخ",
  // plans/23 step 4: a chat's session started again (idle, age, a timeout…): what was in memory is gone.
  "sandbox.sessionRestarted": "بدأت جلسة التحليل من جديد: المتغيرات والملفات المحمّلة من قبل لم تعد موجودة، فحمّلها مرة أخرى.",
  "sandbox.sessionEndedByRun": "انتهت جلسة التحليل مع هذا التشغيل، والتشغيل التالي يبدأ جلسة جديدة.",
} as const;
