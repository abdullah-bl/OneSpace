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
  "sandbox.plainStillWork": "التحليل العادي يعمل، والأدوات المصنوعة لا تعمل حتى تُحدَّث.",
  "sandbox.unreachableBody": "لا يصل التطبيق إلى خدمة التشغيل، فلا يعمل تحليل الملفات. تحقق منها على الخادم بالأمر {command}.",
  "sandbox.unconfiguredBody": "لم يُضبط SANDBOX_URL وSANDBOX_SECRET على الخادم، فلا يعمل تحليل الملفات.",
  "sandbox.runtime": "العزل: {runtime}",
  "sandbox.runtimeWeak": "أضعف من gVisor",
  "sandbox.copy": "انسخ",
  "sandbox.copied": "نُسخ",
} as const;
