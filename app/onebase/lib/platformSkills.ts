// plans/20: the platform's own skills, under /skills/<name>/ (read only). They are only about the
// platform's own tools: how to build an app here, how to export, how a slide deck is laid out. Skills
// about someone's work are made by people, not shipped. A skill grants nothing.

import { APP_GUIDE } from "../tools/write_app";

export type PlatformSkill = { name: string; line: string; files: Record<string, string> };

const APPS = `# apps — بناء تطبيق صغير

التطبيق مجلد في apps/<الاسم>/ تكتب ملفاته بأداة write وتعدّلها بـ edit، وكل ما يُكتب في التطبيق خلال إجابة واحدة نسخة واحدة.

1. أنشئ القائمة التي تُحفظ فيها النتائج إن لم تكن موجودة: write("lists/<الاسم>.table", "| id | الاسم:text | الدرجة:number |").
2. اكتب الملفات: apps/<الاسم>/index.html ثم app.js و style.css وما يلزم (data/… للبيانات العامة، server/<handler>.py للمعالجة الخاصة).
3. اكتب apps/<الاسم>/app.json بما يستعمله التطبيق من القوائم، بالمسار لا بالمعرّف:
   {"data": {"results": {"list": "lists/<الاسم>.table", "write": "handler", "read": "none"}}, "uses": {}}
   يوافق الموظف على هذه الصلاحيات نفسها عند النشر؛ اطلب أقلّ ما يلزم.
4. اكتب apps/<الاسم>/test.json بخطوات التجربة: [{"do":"fill","selector":"#name","value":"منى"},{"do":"click","selector":"button"},{"do":"expect","text":"درجتك"}]
   ثم شغّلها بـ run("apps/<الاسم>"). أصلح ما تذكره التجربة بـ edit ثم شغّلها من جديد حتى تنجح.
5. انشره بـ share("apps/<الاسم>", "space").

قواعد التطبيقات:
${APP_GUIDE}`;

const EXPORT = `# export — تصدير مخرج إلى Word أو PDF أو PowerPoint

صدّر مخرجاً موجوداً بأداة run على سكربت هذه المهارة، ومدخلاته: مسار المخرج ثم الصيغة (docx أو pdf أو pptx):
  run("/skills/export/render.py", inputs: ["outputs/تقرير الحضور.md", "pdf"])
يُحفظ الملف بجانب المخرج في المساحة نفسها. عرض الشرائح (.slides.md) يُصدَّر pptx عادة.
لا تكتب المحتوى من جديد للتصدير: صدّر المخرج كما هو، وعدّله أولاً بـ edit إن لزم.`;

const RENDER = `# render.py — يحوّل مخرج Markdown إلى docx أو pdf أو pptx (يعمل على الخادم بالقالب المعتمد للمنصة).
# المدخلات: [مسار المخرج، الصيغة]. لا يُعدَّل.`;

const SLIDES = `# slides — عرض تقديمي

اكتب العرض مخرجاً بامتداد .slides.md: write("outputs/<العنوان>.slides.md", "...").
- الشرائح يفصل بينها سطر فيه --- وحده، وتبدأ كل شريحة بعنوان # أو ##.
- نقاط قليلة قصيرة في كل شريحة، لا فقرات.
- ملاحظات المقدّم بعد سطر يبدأ بـ «ملاحظات:».
- لا HTML في الشرائح (يظهر نصاً).
يعرضه الموظف بملء الشاشة من اللوحة، ويصدّره PowerPoint بمهارة export.`;

export const PLATFORM_SKILLS: PlatformSkill[] = [
  { name: "apps", line: "بناء تطبيق (اختبار، استبيان، تسجيل، حاسبة) بملفاته وقوائمه وتجربته", files: { "SKILL.md": APPS } },
  { name: "export", line: "تصدير مخرج إلى Word أو PDF أو PowerPoint", files: { "SKILL.md": EXPORT, "render.py": RENDER } },
  { name: "slides", line: "كتابة عرض تقديمي", files: { "SKILL.md": SLIDES } },
];

export const platformSkill = (name: string) => PLATFORM_SKILLS.find((s) => s.name === name.trim().replace(/^\//, ""));

export const DOC_FORMAT_RE = /^(docx|pdf|pptx)$/i;
