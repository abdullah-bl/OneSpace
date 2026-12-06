// plans/20: the platform's own skills, under /skills/<name>/ (read only). They are only about the
// platform's own tools: how to build an app here, how to export, how a slide deck is laid out. Skills
// about someone's work are made by people, not shipped. A skill grants nothing.

import { APP_GUIDE } from "../tools/write_app";

export type PlatformSkill = { name: string; line: string; files: Record<string, string> };

const APPS = `# apps — بناء تطبيق صغير

التطبيق لكل ما يجيب عنه الناس أو يملؤونه أو يحسبونه (اختبار، استبيان، تسجيل، حاسبة)؛ المخرج لا تعمل فيه سكربتاته. التطبيق مجلد في apps/<الاسم>/ تكتب ملفاته بأداة write (أو بـ bash في spaces/<المساحة>/apps/<الاسم>/) وتعدّلها بـ edit، وكل ما يُكتب في التطبيق خلال إجابة واحدة (أو أمر واحد) نسخة واحدة.

1. أنشئ القائمة التي تُحفظ فيها النتائج إن لم تكن موجودة: write("lists/<الاسم>.table", "| id | الاسم:text | الدرجة:number |")؛ عمود لكل قيمة تُحفظ، وعمود شخص «المرسل» إن كان يهمّ من أرسل.
2. اكتب الملفات: apps/<الاسم>/index.html ثم app.js و style.css وما يلزم (data/… للبيانات العامة، server/<handler>.py للمعالجة الخاصة). النصوص بلغة الموظف، ومن اليمين لليسار (dir=rtl) للعربية، ومناسبة للجوال.
3. اكتب apps/<الاسم>/app.json بما يستعمله التطبيق من القوائم، بالمسار لا بالمعرّف:
   {"data": {"results": {"list": "lists/<الاسم>.table", "write": "handler", "read": "none", "sender": "المرسل"}}, "uses": {}}
   يوافق الموظف على هذه الصلاحيات نفسها عند النشر؛ اطلب أقلّ ما يلزم.
4. اكتب apps/<الاسم>/test.json بخطوات تمرّ بالمسار كله (املأ كل حقل، أرسل، ثم توقّع نص النتيجة): [{"do":"fill","selector":"#name","value":"منى"},{"do":"click","selector":"button"},{"do":"expect","text":"درجتك"}]
   ثم جرّبه في المتصفح: test_app("apps/<الاسم>") (أو run("apps/<الاسم>") حيث لا test_app). أصلح ما تذكره التجربة بـ edit ثم جرّب من جديد حتى تنجح.
5. انشره بـ share("apps/<الاسم>", "space").

قواعد التطبيقات:
${APP_GUIDE}`;

const EXPORT = `# export — تصدير مخرج إلى Word أو PDF أو PowerPoint

صدّر مخرجاً موجوداً بسكربت هذه المهارة: مسار المخرج ثم الصيغة (docx أو pdf أو pptx).
- بـ bash: python /workspace/skills/export/render.py spaces/<المساحة>/outputs/تقرير الحضور.md pdf
  يكتب spaces/<المساحة>/outputs/تقرير الحضور.pdf، ويحفظه OneSpace ملفاً للمخرج في مساحته (files/) بعد الأمر.
- بأداة run: run("/skills/export/render.py", inputs: ["outputs/تقرير الحضور.md", "pdf"])
الصيغ: المستند (.md) والجدول (.csv) إلى docx أو pdf أو pptx؛ الشرائح (.slides.md) إلى pptx عادة أو pdf، وكل عنوان # أو ## يبدأ شريحة؛ الصفحة (.html) إلى pdf فقط.
لا تكتب المحتوى من جديد للتصدير: صدّر المخرج كما هو، وعدّله أولاً بـ edit إن لزم. ما يُحفظ يُعاد رسمه على الخادم من النسخة المحفوظة للمخرج بالقالب المعتمد للمنصة.`;

/**
 * plans/24 step 5: the renderer as a script `bash` runs (image 9 has the platform's renderer as
 * onespace_doc). It writes the file beside the output; tools/bash.ts keeps it as export_document on that
 * output, which renders it again from the output's saved version on the server.
 */
const RENDER = `#!/usr/bin/env python3
"""Export an output as Word, PDF or PowerPoint.

usage: python /workspace/skills/export/render.py spaces/<space>/outputs/<name>.md pdf|docx|pptx
.md and .csv: docx, pdf or pptx; .slides.md: pptx or pdf; .html: pdf. The file is written beside the
output (outputs/<name>.pdf) and kept as the output's file once the command ends.
"""
import csv
import glob
import io
import os
import sys

sys.path.insert(0, "/opt/sandbox/lib")

KINDS = ((".slides.md", "slides"), (".md", "markdown"), (".html", "html"), (".csv", "table"))
FORMATS = {"markdown": ("docx", "pdf", "pptx"), "table": ("docx", "pdf", "pptx"), "slides": ("pptx", "pdf"), "html": ("pdf",)}


def fail(message, code=1):
    sys.stderr.write("render.py: " + message + "\\n")
    sys.exit(code)


def find(src):
    for p in (src, os.path.join("/workspace", src)):
        if os.path.isfile(p):
            return p
    rest = src.split("outputs/", 1)[-1]
    hits = glob.glob(os.path.join("/workspace/spaces/*/outputs", glob.escape(rest)))
    if len(hits) == 1:
        return hits[0]
    fail("no output at %s%s" % (src, " (it is in more than one space: give spaces/<space>/outputs/...)" if hits else ""))


def table_md(text):
    rows = [r for r in csv.reader(io.StringIO(text)) if r]
    if not rows:
        return ""
    cell = lambda c: c.replace("|", "\\\\|").replace("\\n", " ")
    head = "| " + " | ".join(cell(c) for c in rows[0]) + " |"
    sep = "| " + " | ".join("---" for _ in rows[0]) + " |"
    return "\\n".join([head, sep] + ["| " + " | ".join(cell(c) for c in r) + " |" for r in rows[1:]])


def slides_md(text):
    out = []
    for i, part in enumerate(p.strip() for p in "\\n".join(text.splitlines()).split("\\n---\\n")):
        part = part.split("\\nملاحظات:", 1)[0].strip()
        if not part:
            continue
        out.append(part if part.startswith(("# ", "## ")) else "## %d\\n\\n%s" % (i + 1, part))
    return "\\n\\n".join(out)


def main(argv):
    if len(argv) != 2:
        fail("usage: python /workspace/skills/export/render.py spaces/<space>/outputs/<name>.md pdf|docx|pptx", 2)
    path, fmt = find(argv[0]), argv[1].lower().lstrip(".")
    kind = next((k for suffix, k in KINDS if path.lower().endswith(suffix)), None)
    if not kind or "/outputs/" not in path:
        fail("export an output: spaces/<space>/outputs/<name>.md, .slides.md, .html or .csv")
    if fmt not in FORMATS[kind]:
        fail("a %s output exports to %s" % (kind, ", ".join(FORMATS[kind])))
    base = path[: -len(next(s for s, k in KINDS if k == kind))]
    title = os.path.basename(base)
    with open(path, encoding="utf-8") as f:
        content = f.read()
    if kind == "table":
        content = table_md(content)
    elif kind == "slides":
        content = slides_md(content)
    import onespace_doc as doc

    out = base + "." + fmt
    if fmt == "pdf":
        doc.render_pdf("html" if kind == "html" else "markdown", content, title, out)
    elif fmt == "docx":
        doc.render_docx(doc.with_title(doc.parse_markdown(content), title), title, out)
    else:
        doc.render_pptx(doc.parse_markdown(content), title, out)
    print("wrote %s (%d bytes); it is kept as the output's file when the command ends" % (os.path.relpath(out, "/workspace"), os.path.getsize(out)))


if __name__ == "__main__":
    main(sys.argv[1:])
`;

const SLIDES = `# slides — عرض تقديمي

اكتب العرض مخرجاً بامتداد .slides.md: write("outputs/<العنوان>.slides.md", "...")، أو بـ bash في spaces/<المساحة>/outputs/<العنوان>.slides.md.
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
