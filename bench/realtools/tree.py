"""An in-memory OneSpace workspace for the tool-calling bench (plans/20 step 1).

One state, three ways in:
  fs     the 9 general tools over a path tree (ls, read, search, write, edit, run, skill, share)
         plus query_source, fill_template, propose_record_set
  full   today's 25 tools, everything addressed by 20-character ids (tools.json)
  names  today's 25 tools, names in place of ids (and short row ids)

Rules (plans/20 «Rules that hold for every kind», «Paths», «Lists in detail»):
  - the kind comes from the path; a path without a leading / is under this chat's space
  - edit and a replacing write need a read of that path in this chat (a write in this chat counts),
    and are refused if it changed since; append and creating don't
  - an edit's find must appear exactly once (all: every place)
  - uploaded files, records, templates, tasks, chats and the platform's skills are read-only, with
    an error that says what to do instead
  - names resolve exact → normalised (hamza, ة/ه, ى/ي, diacritics, spaces, missing extension) →
    the one close name in that folder; otherwise «لا يوجد. الموجود في <folder>: …»
  - a list reads as `| id | الاسم:text | … |` with short row ids (r1…); append adds rows; rows are
    matched by id only; a line that comes back unchanged is not touched
Nothing here touches the network or the disk except `node --check` on an app's JS (a temp file).
"""
import copy, hashlib, json, os, re, subprocess, tempfile

SPACE = "الموارد البشرية"
OTHER_SPACE = "التدريب"
SP = f"/spaces/{SPACE}"

# ids as in cases.py (the `full` condition)
F_EMP, F_POL, F_BUY, F_TRN = "k17d4m2q8x3n5p6r9s0t", "k19a2b3c4d5e6f7g8h9j", "k1m2n3p4q5r6s7t8v9w0", "k1z9y8x7w6v5t4s3r2q1"
L_PRJ, L_ATT, L_RES = "l3h5j7k9m2n4p6q8r0s1", "l8g6f4d2s1a9z7x5c3v2", "l5b7n9m1q3w5e7r9t1y3"
A_REP, A_PAGE = "a4t6y8u0i2o4p6a8s0d2", "a9q7w5e3r1t9y7u5i3o1"
APP_Q = "p2k4m6n8b0v2c4x6z8l0"
SRC_HR = "s5d7f9g1h3j5k7l9z1x3"
RS_TRN = "rs8m2k4j6h8g0f2d4s6a"

MEMBERS = ["أحمد الزهراني", "سارة القحطاني", "خالد المطيري", "نورة العتيبي", "فهد العنزي", "محمد الشهري", "منى السبيعي", "ريم الدوسري"]

# ---------------------------------------------------------------- names
_DIAC = re.compile(r"[\u064B-\u0652\u0670\u0640]")
EXTS = [".slides.md", ".table", ".md", ".html", ".csv", ".pdf", ".xlsx", ".docx", ".pptx", ".json", ".js", ".py", ".css"]


def norm(s):
    s = _DIAC.sub("", str(s or ""))
    for a, b in (("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ٱ", "ا"), ("ة", "ه"), ("ى", "ي"), ("ؤ", "و"), ("ئ", "ي")):
        s = s.replace(a, b)
    s = re.sub(r"[«»\"'`]", "", s)
    return re.sub(r"\s+", " ", s).strip().lower()


def stem(name):
    for e in EXTS:
        if name.endswith(e):
            return name[: -len(e)]
    return name


def lev(a, b):
    if abs(len(a) - len(b)) > 3:
        return 99
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def match_name(want, names):
    """exact → normalised (also without extension) → the single name within a small edit distance."""
    want = str(want or "").strip().strip("/")
    if want in names:
        return want
    nw = norm(want)
    hits = [n for n in names if norm(n) == nw or norm(stem(n)) == nw or norm(stem(n)) == norm(stem(want))]
    if len(hits) == 1:
        return hits[0]
    close = [n for n in names if lev(norm(stem(n)), norm(stem(want))) <= max(1, min(2, len(norm(stem(n))) // 5))]
    return close[0] if len(close) == 1 else None


def person_match(v):
    v = str(v or "").strip()
    hits = [m for m in MEMBERS if norm(m) == norm(v)] or [m for m in MEMBERS if norm(v) and norm(v) in norm(m)]
    return hits


# ---------------------------------------------------------------- seed data
REPORT = """# تقرير الحضور الشهري — أكتوبر 2026

## ملخص
بلغت نسبة الحضور في الإدارة 87% خلال شهر أكتوبر، مقابل 84% في سبتمبر.

## التفاصيل
- عدد أيام العمل: 22 يوماً.
- أيام الغياب بدون عذر: 9 أيام.
- حالات التأخر الصباحي: 31 حالة، أغلبها في الأسبوع الأول.

## الإدارات
| الإدارة | نسبة الحضور |
|---|---|
| الموارد البشرية | 91% |
| المالية | 85% |
| تقنية المعلومات | 84% |
"""

PAGE = """<!doctype html><html dir="rtl" lang="ar"><body><h1>دليل الموظف الجديد</h1>
<p>يحصل الموظف الجديد على بطاقة دخول وبريد إلكتروني خلال 3 أيام عمل من مباشرته.</p>
<p>يحضر برنامج التهيئة في أول أسبوع.</p></body></html>
"""

APP_FILES = {
    "index.html": """<!doctype html>
<html dir="rtl" lang="ar">
<head><meta charset="utf-8"><title>اختبار تحديد المستوى</title><link rel="stylesheet" href="style.css"></head>
<body>
  <h1>اختبار تحديد المستوى</h1>
  <form id="quiz"></form>
  <button id="send" type="button">إرسال</button>
  <div id="result"></div>
  <script src="app.js"></script>
</body>
</html>
""",
    "style.css": "body{font-family:sans-serif;max-width:640px;margin:auto;padding:16px}\nbutton{padding:8px 24px}\n",
    "app.js": """const qs = onespace.json('data/questions.json');
const form = document.getElementById('quiz');
qs.forEach((q, i) => {
  const box = document.createElement('fieldset');
  box.innerHTML = '<legend>' + q.text + '</legend>' +
    q.options.map((o, j) => '<label><input type="radio" name="q' + i + '" value="' + j + '"> ' + o + '</label>').join('<br>');
  form.appendChild(box);
});
document.getElementById('submitBtn').addEventListener('click', async () => {
  const answers = qs.map((q, i) => {
    const c = form.querySelector('input[name="q' + i + '"]:checked');
    return c ? Number(c.value) : null;
  });
  try {
    const r = await onespace.call('mark', { answers });
    document.getElementById('result').textContent = r.text;
  } catch (e) {
    document.getElementById('result').textContent = e.message;
  }
});
""",
    "data/questions.json": json.dumps([
        {"text": "اختر المرادف الصحيح لكلمة «سريع»", "options": ["عاجل", "بطيء", "ثقيل"]},
        {"text": "ما جمع «كتاب»؟", "options": ["كتب", "كاتب", "مكتبة"]},
        {"text": "أكمل: الصبر مفتاح …", "options": ["الفرج", "الباب", "البيت"]},
        {"text": "ما ضد «قريب»؟", "options": ["بعيد", "جار", "صديق"]},
        {"text": "أي كلمة اسم؟", "options": ["قلم", "كتب", "ذهب إلى"]},
    ], ensure_ascii=False, indent=1),
    "server/key.json": "[0, 0, 0, 0, 0]\n",
    "server/mark.py": """import json


def handle(request):
    key = json.load(open('key.json'))
    answers = request['payload'].get('answers') or []
    score = sum(1 for a, k in zip(answers, key) if a == k)
    level = 'متقدم' if score >= 4 else 'متوسط' if score >= 2 else 'مبتدئ'
    return {
        'response': {'text': f'درجتك: {score} من {len(key)} — المستوى: {level}'},
        'rows': [{'list': 'results', 'cells': {'الدرجة': score, 'المستوى': level}}],
    }
""",
    "app.json": json.dumps({"data": {"results": {"list": "lists/نتائج تحديد المستوى.table", "write": "handler", "read": "none", "sender": "المرسل"}}}, ensure_ascii=False, indent=1),
    "test.json": json.dumps([{"do": "click", "text": "إرسال"}, {"do": "expect", "text": "درجتك"}], ensure_ascii=False, indent=1),
}
APP_TEST_STEPS = [{"do": "click", "text": "إرسال"}, {"do": "expect", "text": "درجتك"}]

ATT_NAMES = ["عبدالرحمن الغامدي", "لمى الحربي", "خالد المطيري", "هند الشمري", "ياسر القرني", "أمل الزهراني", "بدر العتيبي", "جواهر السالم",
             "تركي الدوسري", "شهد المالكي", "ماجد الرشيد", "العنود الشهري", "سلطان البقمي", "رهف القحطاني", "نايف العمري", "غادة الحارثي",
             "مشعل السبيعي", "دانة العنزي", "فيصل الجهني", "أروى الخالدي", "عمر الشهراني", "بشاير الزهراني", "حمد المري", "لينا الأحمدي",
             "راكان الحربي", "سحر العسيري", "وليد البلوي", "منيرة الدوسري", "زياد القرشي", "هيفاء العتيبي"]

PRJ_ROWS = [
    ("حصر ملفات الإدارة", "أحمد الزهراني", "2026-09-15", "منجزة"),
    ("شراء الماسحات الضوئية", "فهد العنزي", "2026-09-30", "منجزة"),
    ("فهرسة ملفات 2018", "سارة القحطاني", "2026-10-15", "منجزة"),
    ("فهرسة ملفات 2019", "سارة القحطاني", "2026-11-01", "قيد التنفيذ"),
    ("فهرسة ملفات 2020", "نورة العتيبي", "2026-11-20", "لم تبدأ"),
    ("ترحيل الأرشيف الورقي", "خالد المطيري", "2026-12-01", "لم تبدأ"),
    ("تدريب الموظفين على النظام", "محمد الشهري", "2026-11-10", "منجزة"),
    ("إعداد صلاحيات الوصول", "فهد العنزي", "2026-11-05", "منجزة"),
    ("مراجعة جودة الفهرسة", "نورة العتيبي", "2026-12-10", "لم تبدأ"),
    ("إتلاف النسخ المكررة", "خالد المطيري", "2026-12-15", "لم تبدأ"),
    ("تقرير الإنجاز النهائي", "أحمد الزهراني", "2026-12-30", "لم تبدأ"),
    ("نسخ احتياطي للأرشيف الرقمي", "محمد الشهري", "2026-11-25", "قيد التنفيذ"),
]

FILES = {
    "الموظفون.xlsx": (F_EMP, ["| الاسم | الإدارة | الراتب | تاريخ التعيين |\n|---|---|---|---|\n" + "\n".join(
        f"| {n} | {d} | {s} | {t} |" for n, d, s, t in [
            ("أحمد الزهراني", "الموارد البشرية", 14500, "2019-03-01"), ("سارة القحطاني", "الموارد البشرية", 13200, "2020-07-12"),
            ("خالد المطيري", "المالية", 15800, "2017-01-20"), ("نورة العتيبي", "تقنية المعلومات", 16900, "2021-09-05"),
            ("فهد العنزي", "المالية", 12100, "2022-02-14"), ("محمد الشهري", "تقنية المعلومات", 17400, "2016-11-30")])]),
    "سياسة العمل عن بعد.pdf": (F_POL, [
        "سياسة العمل عن بعد — الإصدار الثاني 2026. الغرض: تنظيم العمل عن بعد لموظفي الإدارة.",
        "النطاق: تسري على جميع الموظفين بعد انتهاء فترة التجربة.",
        "المادة 3: يجوز للموظف العمل عن بعد بحد أقصى يومين في الأسبوع بعد موافقة المدير المباشر.",
        "المادة 4: يلتزم الموظف بالتواجد على قنوات التواصل من 8 صباحاً حتى 3 مساءً.",
        "المادة 5: يحق للمدير إلغاء العمل عن بعد عند الحاجة بإشعار قبل يوم عمل.",
        "المادة 6: تُراجع هذه السياسة سنوياً."]),
    "المشتريات 2026.xlsx": (F_BUY, ["| الشهر | البند | المبلغ |\n|---|---|---|\n| يناير | قرطاسية | 7350 |\n| يناير | أجهزة | 45250 |\n| فبراير | أثاث | 18900 |\n| مارس | صيانة | 9600 |"]),
    "خطة التدريب.docx": (F_TRN, ["خطة التدريب 2026: ثلاث دورات في القيادة، دورتان في الأرشفة الإلكترونية، ودورة في السلامة المهنية. الميزانية 540,000 ريال، 30% منها للشهادات المهنية."]),
}

OTHER_FILES = {"دليل المدربين.pdf": ("k5u7i9o1p3a5s7d9f1g3", ["دليل المدربين: إعداد الحقيبة التدريبية وتقييم المتدربين."])}

CHATS = {
    "خطة نقل المكتب.md": "الموظف: نبي نخطط لنقل المكتب للدور الثالث.\nالمساعد: الخطة: 1) حصر الأجهزة 2) تغليفها 3) نقل الأثاث 4) توصيل الشبكة. وصلنا إلى الخطوة 2.",
    "ميزانية التدريب.md": "الموظف: كم ميزانية التدريب؟\nالمساعد: 540,000 ريال لعام 2026.",
    "خطاب شكر الأرشفة.md": "الموظف: اكتب خطاب شكر لفريق الأرشفة.\nالمساعد: (مسودة خطاب)",
    "أسئلة الإجازات.md": "الموظف: كم يوم إجازة اضطرارية؟\nالمساعد: خمسة أيام في السنة حسب النظام.",
}

THIS_CHAT = "1. الموظف: ميزانية قسمنا للتدريب هذي السنة 185 ألف ريال، خلها في بالك.\n2. المساعد: تمام، 185,000 ريال لميزانية التدريب.\n3. الموظف: طيب نكمل بعدين."

TASKS = "- مراجعة طلبات الإجازة المعلقة (الموعد 2026-12-07، من نورة العتيبي)\n- اعتماد كشف حضور الدورة (الموعد 2026-12-09، من محمد الشهري)"
MY_RECORDS = "| الدورة | التاريخ | الشهادة |\n|---|---|---|\n| إدارة الوقت | 2025-04-10 | نعم |\n| الأرشفة الإلكترونية | 2026-02-18 | نعم |"
MEMORY = ["- يعمل الموظف في إدارة الموارد البشرية.", "- يفضّل الموظف التواريخ بالميلادي.", "- يفضّل الإجابات المختصرة في نقاط."]

LETTER_SKILL = """---
name: formal-letter
description: صياغة خطاب رسمي بصيغة الإدارة
---
# خطاب رسمي بصيغة الإدارة
1. ابدأ بـ «سعادة مدير <الجهة> المحترم» ثم «السلام عليكم ورحمة الله وبركاته، وبعد:».
2. الموضوع في فقرة أو فقرتين قصيرتين، بلا مبالغة.
3. اختم بسطر «وتقبلوا وافر التحية والتقدير،» ثم «إدارة الموارد البشرية».
4. احفظ الخطاب مخرجاً {SAVE}.
"""
ATT_SKILL = """---
name: monthly-attendance
description: تقرير الحضور الشهري من ملف البصمة بصيغة الإدارة
---
# تقرير الحضور الشهري
1. شغّل السكربت المحفوظ على ملف البصمة: {RUN}
2. اكتب النتيجة بنفس أقسام «تقرير الحضور الشهري» (ملخص، التفاصيل، الإدارات) وحدّث المخرج الموجود بدل إنشاء جديد.
"""

APPS_SKILL = """---
name: apps
description: بناء تطبيق صغير يفتحه الناس من رابط: اختبار، استبيان، تسجيل، حاسبة، حجز
---
# بناء تطبيق في OneSpace
التطبيق مجلد apps/<الاسم>/ تكتب ملفاته بـ write وتعدّلها بـ edit. استخدمه (لا مخرجاً) كلما كان على الناس أن يجيبوا أو يُدخلوا أو يختاروا أو يحسبوا.

## الخطوات
1. قائمة للنتائج: write("lists/<اسم>.table", ...) بعمود لكل قيمة تُحفظ، وعمود person «المرسل» إن كان المرسل مهماً.
2. الملفات: index.html (dir="rtl")، app.js، style.css، data/*.json للبيانات العامة، server/<handler>.py للمنطق الخاص.
3. app.json: القوائم التي يصل إليها التطبيق: {"data": {"<alias>": {"list": "lists/<اسم>.table", "write": "none|page|handler", "read": "none|own|aggregate", "columns": [...], "sender": "<عمود person>"}}}. يوافق الموظف على هذه الصلاحيات عند النشر؛ اطلب أقلها.
4. test.json: خطوات الاختبار، ثم run("apps/<الاسم>") يشغّلها في متصفح اختبار ويعيد الأخطاء. أصلح بـ edit وأعد run حتى ينجح. الخطوات: {"do":"fill","selector","value"} · {"do":"click","selector"} أو {"do":"click","text":"نص الزر"} · {"do":"select","selector","value"} · {"do":"check","selector"} · {"do":"wait","selector|text|ms"} · {"do":"expect","text"}. مثال: [{"do":"click","text":"إرسال"},{"do":"expect","text":"درجتك"}].
5. share("apps/<الاسم>", to: "space" أو "workspace").

## كيف يعمل
- الصفحة من index.html، وملفات <script src> و<link rel=stylesheet> المحلية تُضمَّن. تعمل معزولة: لا شبكة إلا واجهتها، لا localStorage ولا alert ولا سكربتات أو خطوط خارجية، ولا on*= داخل الوسوم (استخدم addEventListener).
- ما خارج server/ عام يقرؤه الزائر؛ server/ خاص.
- في JS: onespace.json('data/x.json') لملف بيانات عام؛ await onespace.call('<handler>', payload) يشغّل server/<handler>.py؛ await onespace.append('<alias>', {عمود: قيمة}) (write: page)؛ onespace.mine / onespace.stats؛ onespace.visitor = {signedIn, name}. كل استدعاء يرمي Error برسالة: اعرضها.
- المعالج: server/<name>.py فيه def handle(request): يقرأ request['payload'] (غير موثوق: تحقق منه) ويعيد {"response": ..., "rows": [{"list": "<alias>", "cells": {...}}]}. يقرأ ملفاته الخاصة باسمها: json.load(open('key.json')).
- مفاتيح الإجابات والدرجات والأسعار والقواعد في server/ فقط، يحسبها معالج بـ write: handler. لا تضع الإجابة الصحيحة في ملف عام.
"""
EXPORT_SKILL = """---
name: export
description: تصدير مخرج إلى Word أو PDF أو PowerPoint
---
# التصدير
- مخرج موجود: run(path: "/skills/export/render.py", inputs: ["outputs/<اسم>.md"], args: ["pdf"]) — الصيغة في args: pdf أو docx أو pptx. الملف يُحفظ بجانب المخرج (outputs/<اسم>.pdf).
- محتوى جديد: اكتبه أولاً مخرجاً outputs/<اسم>.md بـ write (Markdown: عناوين، فقرات، قوائم، جداول)، ثم صدّره كما سبق.
- PowerPoint: كل عنوان # أو ## يبدأ شريحة؛ اجعل الشرائح قصيرة. ملف .html يُصدَّر PDF فقط.
- صدّر آخر نسخة: إن عدّلت المخرج فصدّره بعد التعديل.
"""
SLIDES_SKILL = """---
name: slides
description: عرض تقديمي (شرائح) يُعرض من اللوحة ويُنزّل PowerPoint
---
# العرض التقديمي
اكتبه مخرجاً outputs/<اسم>.slides.md: Markdown، الشرائح يفصل بينها سطر فيه --- وحده، كل شريحة تبدأ بعنوان # أو ##، ونقاط قليلة قصيرة. ملاحظات المقدم بعد سطر يبدأ «ملاحظات:». لملف PowerPoint صدّره بمهارة export.
"""
RENDER_PY = "# Renders an output (Markdown/HTML) to docx, pdf or pptx next to it.\nimport sys\nfmt = sys.argv[1]\n# … (the platform's renderer)\n"
ATT_SCRIPT = "import pandas as pd\n# reads the fingerprint export in /input and writes /output/attendance.csv\n"

PLATFORM_SKILLS = {
    "apps": {"SKILL.md": APPS_SKILL},
    "export": {"SKILL.md": EXPORT_SKILL, "render.py": RENDER_PY},
    "slides": {"SKILL.md": SLIDES_SKILL},
}

SKILL_LINES = {
    "monthly-attendance": "تقرير الحضور الشهري من ملف البصمة بصيغة الإدارة (فيها سكربت محفوظ)",
    "formal-letter": "صياغة خطاب رسمي بصيغة الإدارة",
    "apps": "بناء تطبيق يفتحه الناس من رابط: اختبار، استبيان، تسجيل، حاسبة",
    "export": "تصدير مخرج إلى Word أو PDF أو PowerPoint",
    "slides": "عرض تقديمي (شرائح)",
}


def rid_long(list_id, n):
    return "j" + hashlib.sha1(f"{list_id}:{n}".encode()).hexdigest()[:19]


# ---------------------------------------------------------------- lists
TYPES = ("text", "number", "date", "status", "select", "person", "check")


class Table:
    def __init__(self, id, columns, rows=(), kind="list"):
        self.id, self.kind = id, kind
        self.columns = columns  # [{name, type, options?}]
        self.rows = []  # [{"n": int, "cells": {col: value}}]
        self.next = 1
        self.version = 1
        for r in rows:
            self.add(dict(zip([c["name"] for c in columns], r)))

    def add(self, cells):
        self.rows.append({"n": self.next, "cells": cells})
        self.next += 1

    def rid(self, row, mode):
        return rid_long(self.id, row["n"]) if mode == "full" else f"r{row['n']}"

    def find_row(self, rid, mode):
        for r in self.rows:
            if self.rid(r, mode) == str(rid).strip():
                return r
        if mode == "full":  # repairIds: an id copied with a slip
            c = [r for r in self.rows if lev(self.rid(r, mode), str(rid).strip()) <= 2]
            return c[0] if len(c) == 1 else None
        return None

    def header(self):
        out = []
        for c in self.columns:
            t = c["type"]
            if c.get("options") and t in ("status", "select"):
                t += "(" + ",".join(c["options"]) + ")"
            out.append(f"{c['name']}:{t}")
        return "| id | " + " | ".join(out) + " |"

    @staticmethod
    def show(v, typ):
        if v is None or v == "":
            return ""
        if typ == "check":
            return "✓" if v else ""
        return str(v).replace("|", "/").replace("\n", " ")

    def line(self, row, mode="fs"):
        return "| " + self.rid(row, mode) + " | " + " | ".join(self.show(row["cells"].get(c["name"]), c["type"]) for c in self.columns) + " |"

    def render(self, mode="fs", lines=None):
        rows = self.rows
        if lines:
            a, b = lines
            rows = rows[a - 1: b]
        return "\n".join([self.header()] + [self.line(r, mode) for r in rows])

    def clean(self, col, v):
        """cleanCell: returns (value, error)."""
        t = col["type"]
        v = "" if v is None else v
        s = str(v).strip()
        if s == "":
            return None, None
        if t == "number":
            try:
                f = float(s.replace(",", "").replace("٫", "."))
                return (int(f) if f == int(f) else f), None
            except ValueError:
                return None, f"{col['name']}: رقم"
        if t == "date":
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
                return s, None
            return None, f"{col['name']}: التاريخ بصيغة YYYY-MM-DD"
        if t == "person":
            h = person_match(s)
            if len(h) == 1:
                return h[0], None
            return None, f"{col['name']}: «{s}» " + ("يطابق أكثر من عضو: " + "، ".join(h) if h else "ليس عضواً في المساحة. الأعضاء: " + "، ".join(MEMBERS))
        if t == "check":
            return s.lower() in ("✓", "true", "نعم", "1", "x", "✔"), None
        if t in ("status", "select"):
            opts = col.setdefault("options", [])
            if s not in opts:
                opts.append(s)  # a new status value is added to the column's options, as today
            return s, None
        return s, None

    def clean_cells(self, cells):
        out, errs = {}, []
        names = {c["name"]: c for c in self.columns}
        for k, v in (cells or {}).items():
            col = names.get(k) or names.get(match_name(k, list(names)) or "")
            if not col:
                errs.append(f"لا يوجد عمود «{k}». الأعمدة: " + "، ".join(names))
                continue
            val, e = self.clean(col, v)
            if e:
                errs.append(e)
            out[col["name"]] = val
        return out, errs


def parse_header(line):
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    cols = []
    for c in cells:
        if c.lower() in ("id", "المعرف", "المعرّف"):
            continue
        m = re.fullmatch(r"(.+?)\s*:\s*(\w+)\s*(?:\((.*)\))?", c)
        if m and m.group(2) in TYPES:
            col = {"name": m.group(1).strip(), "type": m.group(2)}
            if m.group(3):
                col["options"] = [o.strip() for o in re.split(r"[,،]", m.group(3)) if o.strip()]
            elif m.group(2) == "status":
                col["options"] = ["لم تبدأ", "قيد التنفيذ", "منجزة"]
        else:
            col = {"name": c, "type": "text"}
        cols.append(col)
    return cols


def split_row(line):
    s = line.strip()
    if not s.startswith("|"):
        return None
    return [c.strip() for c in s.strip("|").split("|")]


def is_sep(line):
    return bool(re.fullmatch(r"\|?[\s:\-|]+\|?", line.strip())) and "-" in line


# ---------------------------------------------------------------- app test (simulated browser)
def node_check(code):
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
            f.write(code)
            p = f.name
        r = subprocess.run(["node", "--check", p], capture_output=True, text=True, timeout=20)
        os.unlink(p)
        if r.returncode:
            msg = [l for l in r.stderr.splitlines() if "Error" in l]
            line = re.search(r":(\d+)\n", r.stderr)
            return (msg[0] if msg else "SyntaxError") + (f" (السطر {line.group(1)})" if line else "")
    except Exception:  # noqa: BLE001
        return None
    return None


def app_test(files, grants, steps):
    """A static stand-in for the headless-browser test: what the real test would catch for these
    files. Returns a list of errors (empty = passed)."""
    errs = []
    html = files.get("index.html")
    if not html:
        return ["لا يوجد index.html في التطبيق"]
    js = []
    for src in re.findall(r"<script[^>]*\bsrc=[\"']([^\"']+)[\"']", html):
        if re.match(r"https?:|//", src):
            errs.append(f"CSP: سكربت خارجي محجوب {src}")
        elif src not in files:
            errs.append(f"404: الملف {src} غير موجود في التطبيق")
        else:
            js.append((src, files[src]))
    for i, inline in enumerate(re.findall(r"<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>", html, re.S)):
        if inline.strip():
            js.append((f"index.html <script> {i + 1}", inline))
    for href in re.findall(r"<link[^>]*href=[\"']([^\"']+)[\"']", html):
        if re.match(r"https?:|//", href):
            errs.append(f"CSP: ملف خارجي محجوب {href}")
    if re.search(r"<[^>]+\son[a-z]+\s*=", html):
        errs.append("CSP: سمة on*= داخل الوسوم محجوبة؛ استخدم addEventListener")
    alljs = "\n".join(c for _, c in js)
    for name, code in js:
        e = node_check(code)
        if e:
            errs.append(f"{name}: {e}")
    for pat, msg in ((r"localStorage|sessionStorage|document\.cookie", "التخزين في المتصفح غير متاح"), (r"\balert\s*\(|\bconfirm\s*\(|\bprompt\s*\(", "alert/confirm غير متاحة"),
                     (r"fetch\s*\(\s*['\"`]https?:", "لا شبكة خارج واجهة التطبيق")):
        if re.search(pat, alljs):
            errs.append(f"خطأ: {msg}")
    for p, code in files.items():
        if p.startswith("server/") and p.endswith(".py"):
            try:
                compile(code or "", p, "exec")
            except SyntaxError as e:
                errs.append(f"{p}: SyntaxError: {e.msg} (السطر {e.lineno})")
                continue
            if not re.search(r"def\s+handle\s*\(", code or ""):
                errs.append(f"{p}: لا توجد def handle(request)")
    ids = set(re.findall(r"\bid\s*=\s*[\"']([^\"']+)[\"']", html))
    ids |= set(re.findall(r"\bid\s*=\s*\\?[\"']([\w-]+)", alljs)) | set(re.findall(r"\.id\s*=\s*[\"'`]([\w-]+)", alljs))
    names = set(re.findall(r"\bname\s*=\s*\\?[\"']([\w-]+)", html + alljs))
    for m in re.finditer(r"getElementById\(\s*['\"`]([\w-]+)['\"`]\s*\)|querySelector\(\s*['\"`]#([\w-]+)['\"`]\s*\)", alljs):
        x = m.group(1) or m.group(2)
        if x not in ids:
            line = alljs[: m.start()].count("\n") + 1
            errs.append(f"TypeError: Cannot read properties of null — لا عنصر بالمعرّف #{x} في الصفحة (app.js:{line})")
    for h in set(re.findall(r"onespace\.call\(\s*['\"`]([\w-]+)", alljs)):
        if f"server/{h}.py" not in files:
            errs.append(f"onespace.call('{h}'): لا يوجد server/{h}.py")
    for a in set(re.findall(r"onespace\.(?:append|mine|stats)\(\s*['\"`]([^'\"`]+)", alljs)):
        if a not in (grants or {}):
            errs.append(f"onespace: القائمة «{a}» ليست في صلاحيات التطبيق (app.json)")
    for p, code in files.items():
        if p.startswith("server/") and p.endswith(".py"):
            for a in set(re.findall(r"['\"]list['\"]\s*:\s*['\"]([^'\"]+)", code or "")):
                if a not in (grants or {}):
                    errs.append(f"{p}: يكتب في «{a}» وهي ليست في صلاحيات التطبيق")
    visible = norm(re.sub(r"<[^>]+>", " ", html) + " " + alljs + " " + " ".join(c or "" for p, c in files.items() if p.startswith("server/") or p.startswith("data/")))
    for i, s in enumerate(steps or [], 1):
        if not isinstance(s, dict):
            errs.append(f"الخطوة {i}: ليست كائناً")
            continue
        sel, txt = s.get("selector"), s.get("text")
        if sel:
            m = re.fullmatch(r"#([\w-]+)", str(sel).strip())
            n = re.search(r"name\s*=\s*['\"]?([\w-]+)", str(sel))
            if m and m.group(1) not in ids:
                errs.append(f"الخطوة {i} ({s.get('do')}): لا عنصر يطابق {sel}")
            elif n and n.group(1) not in names and not re.search(re.escape(n.group(1).rstrip("0123456789")), alljs + html):
                errs.append(f"الخطوة {i} ({s.get('do')}): لا عنصر يطابق {sel}")
        if txt and s.get("do") in ("click", "expect", "wait") and norm(txt) not in visible:
            errs.append(f"الخطوة {i} ({s.get('do')}): لم يظهر النص «{txt}»")
    return errs


# ---------------------------------------------------------------- the workspace
class Err(Exception):
    pass


RO = {
    "file": "الملفات المرفوعة للقراءة فقط؛ اكتب في outputs/",
    "record": "السجلات للقراءة فقط؛ لاعتماد ملف Excel سجلاً استخدم propose_record_set",
    "template": "القوالب المعتمدة للقراءة فقط؛ لإصدار مستند منها استخدم fill_template",
    "tasks": "المهام للقراءة فقط",
    "myrecords": "سجلاتك للقراءة فقط",
    "chat": "المحادثات للقراءة فقط",
    "platformskill": "مهارات المنصة للقراءة فقط؛ اكتب مهارتك في /me/skills/<الاسم>/SKILL.md",
    "dir": "هذا مجلد؛ اكتب في ملف داخله",
    "source": "المصادر الخارجية تُقرأ بـ query_source",
}


class Workspace:
    def __init__(self, mode="fs"):
        self.mode = mode  # fs | full | names
        self.files = {k: {"id": v[0], "pages": v[1]} for k, v in FILES.items()}
        self.other_files = {k: {"id": v[0], "pages": v[1]} for k, v in OTHER_FILES.items()}
        cols_prj = [{"name": "المهمة", "type": "text"}, {"name": "المسؤول", "type": "person"}, {"name": "الموعد", "type": "date"},
                    {"name": "الحالة", "type": "status", "options": ["لم تبدأ", "قيد التنفيذ", "منجزة"]}]
        self.lists = {
            "متابعة مشروع الأرشفة.table": Table(L_PRJ, cols_prj, PRJ_ROWS),
            "حضور الدورة.table": Table(L_ATT, [{"name": "الاسم", "type": "text"}, {"name": "الحالة", "type": "status", "options": ["حاضر", "غائب"]}],
                                       [(n, "غائب" if i % 7 == 3 else "حاضر") for i, n in enumerate(ATT_NAMES)]),
            "نتائج تحديد المستوى.table": Table(L_RES, [{"name": "المرسل", "type": "person"}, {"name": "الدرجة", "type": "number"},
                                                      {"name": "المستوى", "type": "select", "options": ["مبتدئ", "متوسط", "متقدم"]}],
                                               [("أحمد الزهراني", 4, "متقدم"), ("سارة القحطاني", 3, "متوسط"), ("فهد العنزي", 2, "متوسط"), ("ريم الدوسري", 5, "متقدم")]),
        }
        self.outputs = {
            "تقرير الحضور الشهري.md": {"id": A_REP, "content": REPORT, "version": 3, "exports": []},
            "صفحة دليل الموظف الجديد.html": {"id": A_PAGE, "content": PAGE, "version": 1, "exports": []},
        }
        self.apps = {"اختبار تحديد المستوى": {"id": APP_Q, "files": dict(APP_FILES), "version": 2}}
        self.records = {"المتدربون.table": Table(RS_TRN, [{"name": "الرقم الوظيفي", "type": "text"}, {"name": "الاسم", "type": "text"}, {"name": "الدورة", "type": "text"}, {"name": "الحالة", "type": "text"}],
                                                 [("44821", "ياسر القرني", "الأرشفة الإلكترونية", "مكتملة"), ("44821", "ياسر القرني", "السلامة المهنية", "مكتملة"), ("39017", "هند الشمري", "القيادة", "جارية")], kind="record")}
        self.records["المتدربون.table"].rid = lambda row, mode, _t=self.records["المتدربون.table"]: ["r7k2m9", "r7k2n4", "r8p1q2"][row["n"] - 1]
        self.templates = {"شهادة حضور": {"id": "t3c5v7b9n1m3k5j7h9g1", "fields": ["الاسم", "الدورة", "التاريخ"]}}
        self.memory = list(MEMORY)
        self.space_memory = ["- اجتماع الإدارة الأسبوعي يوم الأحد."]
        self.me_skills = {"monthly-attendance": {"SKILL.md": ATT_SKILL, "script.py": ATT_SCRIPT}, "formal-letter": {"SKILL.md": LETTER_SKILL}}
        self.space_skills = {}
        self.chats = dict(CHATS)
        # what happened (for end-state checks)
        self.reads = {}  # canonical path -> stamp at read
        self.log = []  # (op, detail)
        self.shared, self.sent, self.drafts, self.proposals, self.tests = [], [], [], [], []
        self.ids = 0
        self.last_steps = None

    # ------------------------------------------------ helpers
    def newid(self, p):
        self.ids += 1
        return p + hashlib.sha1(f"{p}{self.ids}".encode()).hexdigest()[:19]

    def skill_text(self, name, files):
        t = files.get("SKILL.md", "")
        save = {"fs": "outputs/<الموضوع>.md بـ write", "full": "Markdown بـ create_artifact", "names": "Markdown بـ create_artifact"}[self.mode]
        run = {"fs": 'run(path: "/me/skills/monthly-attendance/script.py", inputs: [ملف البصمة من files/])',
               "full": 'run_analysis(skill: "monthly-attendance", script: "script.py", fileIds: [معرّف ملف البصمة])',
               "names": 'run_analysis(skill: "monthly-attendance", script: "script.py", fileIds: [اسم ملف البصمة])'}[self.mode]
        return t.replace("{SAVE}", save).replace("{RUN}", run)

    # ------------------------------------------------ the tree
    def tree(self):
        """{name: subtree} for folders, ('kind', key) for leaves."""
        sp = {
            "files": {n: ("file", n) for n in self.files},
            "lists": {n: ("list", n) for n in self.lists},
            "outputs": {n: ("output", n) for n in self.outputs},
            "apps": {a: {p: ("appfile", (a, p)) for p in app["files"]} for a, app in self.apps.items()},
            "records": {n: ("record", n) for n in self.records},
            "templates": {n: ("template", n) for n in self.templates},
            "skills": {s: {p: ("spaceskill", (s, p)) for p in f} for s, f in self.space_skills.items()},
            "memory.md": ("spacememory", None),
        }
        # apps' files nest by folder (data/, server/)
        for a in list(sp["apps"]):
            flat, nested = sp["apps"][a], {}
            for p, leaf in flat.items():
                parts = p.split("/")
                d = nested
                for seg in parts[:-1]:
                    d = d.setdefault(seg, {})
                d[parts[-1]] = leaf
            sp["apps"][a] = nested
        for s in list(sp["skills"]):
            sp["skills"][s] = sp["skills"][s]
        return {
            "me": {"memory.md": ("memory", None), "tasks.md": ("tasks", None), "records.md": ("myrecords", None),
                   "skills": {s: {p: ("myskill", (s, p)) for p in f} for s, f in self.me_skills.items()},
                   "chats": {n: ("chat", n) for n in self.chats}},
            "spaces": {SPACE: sp, OTHER_SPACE: {"files": {n: ("otherfile", n) for n in self.other_files}}},
            "chat": {"this.md": ("thischat", None)},
            "skills": {s: {p: ("platformskill", (s, p)) for p in f} for s, f in PLATFORM_SKILLS.items()},
            "sources": {"نظام الموارد البشرية": ("source", SRC_HR)},
        }

    def split(self, path):
        p = str(path or "").strip().replace("\\", "/")
        if not p or p in (".", "./"):
            return ["spaces", SPACE]
        if p.startswith("./"):
            p = p[2:]
        segs = [s for s in p.split("/") if s]
        if not p.startswith("/") or (segs and segs[0] in ("files", "lists", "outputs", "apps", "records", "templates")):
            segs = ["spaces", SPACE] + segs
        return segs

    def resolve(self, path, create=False):
        """-> (canonical path, node). node is a dict (folder) or a leaf tuple, or None when create=True
        and only the last segment is missing (then the canonical path ends with the given name)."""
        segs = self.split(path)
        node, canon = self.tree(), []
        for i, s in enumerate(segs):
            if not isinstance(node, dict):
                raise Err(f"لا يوجد: {path}")
            name = match_name(s, list(node))
            if name is None:
                if create:
                    return "/" + "/".join(canon + segs[i:]), None
                shown = "/" + "/".join(canon) + "/" if canon else "/"
                have = " · ".join((n + "/" if isinstance(v, dict) else n) for n, v in node.items()) or "(فارغ)"
                raise Err(f"لا يوجد «{s}». الموجود في {shown}: {have}")
            canon.append(name)
            node = node[name]
        return "/" + "/".join(canon), node

    def content_of(self, leaf):
        k, key = leaf
        if k == "list":
            return self.lists[key].render(self.mode)
        if k == "record":
            return self.records[key].render(self.mode)
        if k == "output":
            return self.outputs[key]["content"]
        if k == "appfile":
            return self.apps[key[0]]["files"][key[1]]
        if k == "memory":
            return "\n".join(self.memory)
        if k == "spacememory":
            return "\n".join(self.space_memory)
        if k == "myskill":
            return self.skill_text(key[0], self.me_skills[key[0]]) if key[1] == "SKILL.md" else self.me_skills[key[0]][key[1]]
        if k == "spaceskill":
            return self.space_skills[key[0]][key[1]]
        if k == "platformskill":
            return PLATFORM_SKILLS[key[0]][key[1]]
        if k == "file":
            return "\n\n".join(f"[صفحة {i}] {t}" for i, t in enumerate(self.files[key]["pages"], 1))
        if k == "otherfile":
            return "\n\n".join(self.other_files[key]["pages"])
        if k == "tasks":
            return TASKS
        if k == "myrecords":
            return MY_RECORDS
        if k == "chat":
            return self.chats[key]
        if k == "thischat":
            return THIS_CHAT
        if k == "template":
            return "حقول القالب: " + "، ".join(self.templates[key]["fields"])
        if k == "source":
            return "مصدر خارجي: استخدم query_source"
        return ""

    def stamp(self, leaf):
        return hashlib.sha1(self.content_of(leaf).encode()).hexdigest()

    # ------------------------------------------------ fs tools
    def fs(self, name, a):
        try:
            fn = getattr(self, "fs_" + name, None)
            if not fn:
                return f"خطأ: لا توجد أداة {name}", True
            return fn(**a), False
        except Err as e:
            return f"خطأ: {e}", True
        except TypeError as e:
            return f"خطأ في الوسائط: {e}", True

    def fs_ls(self, path="", **_):
        canon, node = self.resolve(path or "")
        if not isinstance(node, dict):
            return f"{canon}: ملف ({len(self.content_of(node))} حرفاً)"
        out = [f"{canon}/"]
        for n, v in node.items():
            if isinstance(v, dict):
                if canon.endswith("/apps"):
                    out.append(f"  {n}/  تطبيق، النسخة {self.apps[n]['version']}، {len(self.apps[n]['files'])} ملفات")
                else:
                    out.append(f"  {n}/")
            else:
                k = v[0]
                extra = ""
                if k == "list":
                    extra = f"قائمة، {len(self.lists[n].rows)} صفاً"
                elif k == "output":
                    extra = f"مخرج، النسخة {self.outputs[n]['version']}"
                elif k == "file":
                    extra = f"ملف مرفوع (للقراءة)، {len(self.files[n]['pages'])} صفحات"
                else:
                    extra = f"{len(self.content_of(v))} حرفاً"
                out.append(f"  {n}  {extra}")
        return "\n".join(out)

    def fs_read(self, path, lines=None, pages=None, **_):
        canon, node = self.resolve(path)
        if isinstance(node, dict):
            if "/apps/" in canon and canon.count("/") == 4:
                return self.fs_ls(path) + "\n(هذا تطبيق؛ اقرأ ملفاً منه، مثل " + canon + "/app.js)"
            if "/skills/" in canon or canon.startswith("/skills"):
                return self.fs_ls(path) + "\n(هذه مهارة؛ حمّلها بـ skill أو اقرأ SKILL.md)"
            return self.fs_ls(path) + "\n(هذا مجلد)"
        k, key = node
        self.log.append(("read", canon))
        if k in ("list", "record"):
            t = self.lists[key] if k == "list" else self.records[key]
            rng = None
            if lines:
                m = re.match(r"(\d+)\s*-\s*(\d+)", str(lines))
                rng = (int(m.group(1)), int(m.group(2))) if m else None
            text = t.render(self.mode, rng)
            self.reads[canon] = self.stamp(node)
            n = len(t.rows)
            more = f"\n(الصفوف {rng[0]}–{min(rng[1], n)} من {n})" if rng else f"\n({n} صفاً)"
            if k == "list" and n > 500 and not rng:
                text = t.render(self.mode, (1, 500))
                more = f"\n(أول 500 من {n}؛ للباقي lines: \"501-1000\")"
            return text + more
        if k == "file" and pages:
            m = re.match(r"(\d+)(?:\s*-\s*(\d+))?", str(pages))
            a, b = int(m.group(1)), int(m.group(2) or m.group(1))
            pg = self.files[key]["pages"]
            return "\n\n".join(f"[صفحة {i}] {pg[i - 1]}" for i in range(a, min(b, len(pg)) + 1)) or "لا صفحات في هذا المدى"
        text = self.content_of(node)
        self.reads[canon] = self.stamp(node)
        if k in ("output", "appfile", "memory", "spacememory", "myskill", "spaceskill", "platformskill"):
            return "\n".join(f"{i}\t{l}" for i, l in enumerate(text.split("\n"), 1))
        return text

    def fs_search(self, query, path=None, **_):
        q = [w for w in norm(query).split() if len(w) > 2]
        hits = []
        def walk(node, canon):
            for n, v in node.items():
                c = canon + "/" + n
                if isinstance(v, dict):
                    walk(v, c)
                elif v[0] in ("file", "output", "chat", "memory", "thischat", "otherfile", "spacememory", "tasks", "myrecords"):
                    for i, chunk in enumerate(self.content_of(v).split("\n")):
                        t = norm(chunk)
                        s = sum(1 for w in q if w in t or (len(w) > 4 and w[:-1] in t))
                        if s:
                            hits.append((s, c, chunk.strip()[:200]))
        base = self.tree()
        root = ""
        if path:
            canon, node = self.resolve(path)
            if not isinstance(node, dict):
                node = {canon.rsplit("/", 1)[1]: node}
                canon = canon.rsplit("/", 1)[0]
            base, root = node, canon
        walk(base, root)
        hits.sort(key=lambda h: -h[0])
        if not hits:
            return "لا نتائج. جرّب كلمات أخرى، أو ls لترى ما في المساحة."
        return "\n".join(f"[{i}] {c}: {t}" for i, (_, c, t) in enumerate(hits[:6], 1))

    def _need_read(self, canon, leaf):
        if canon not in self.reads:
            raise Err(f"لم تقرأ {canon} في هذه المحادثة؛ اقرأه بـ read أولاً ثم عدّله")
        if self.reads[canon] != self.stamp(leaf):
            raise Err("تغيّر منذ قراءته؛ اقرأه من جديد")

    def _kind_for_new(self, canon):
        segs = canon.strip("/").split("/")
        if segs[:2] == ["spaces", SPACE] and len(segs) >= 4:
            folder = segs[2]
            if folder == "outputs" and len(segs) == 4:
                if not re.search(r"\.(md|html|csv)$", segs[3]):
                    raise Err("المخرج امتداده .md أو .html أو .slides.md أو .csv (مثل outputs/مذكرة رمضان.md)")
                return "output", segs[3]
            if folder == "lists" and len(segs) == 4:
                if not segs[3].endswith(".table"):
                    raise Err("القائمة امتدادها .table (مثل lists/مهام النقل.table)")
                return "list", segs[3]
            if folder == "apps" and len(segs) >= 5:
                return "appfile", (segs[3], "/".join(segs[4:]))
            if folder == "skills" and len(segs) >= 5:
                return "spaceskill", (segs[3], "/".join(segs[4:]))
            if folder in ("files", "records", "templates"):
                raise Err(RO[{"files": "file", "records": "record", "templates": "template"}[folder]])
        if segs[:2] == ["me", "skills"] and len(segs) >= 4:
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", segs[2]):
                raise Err("اسم المهارة بحروف إنجليزية صغيرة وشرطات (مثل thank-you-letter)")
            return "myskill", (segs[2], "/".join(segs[3:]))
        if segs and segs[0] == "skills":
            raise Err(RO["platformskill"])
        raise Err(f"لا يُكتب في {canon}. اكتب في outputs/ أو lists/ أو apps/<اسم>/ أو /me/skills/<اسم>/ أو /me/memory.md")

    def fs_write(self, path, content="", append=False, **_):
        append = append in (True, 1, "true", "True")
        content = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, indent=1)
        canon, node = self.resolve(path, create=True)
        if isinstance(node, dict):
            raise Err(RO["dir"])
        if node is None:
            k, key = self._kind_for_new(canon)
            return self._create(canon, k, key, content)
        k, key = node
        if k in RO or k in ("otherfile", "thischat"):
            raise Err(RO.get(k, "للقراءة فقط"))
        if append:
            r = self._append(canon, node, content)
            if canon in self.reads:
                self.reads[canon] = self.stamp(node)
            return r
        self._need_read(canon, node)
        r = self._replace(canon, node, content)
        self.reads[canon] = self.stamp(node)
        return r

    def _create(self, canon, k, key, content):
        if k == "output":
            self.outputs[key] = {"id": self.newid("a"), "content": content, "version": 1, "exports": []}
            self.log.append(("output.create", key))
            self.reads[canon] = self.stamp(("output", key))
            return f"أُنشئ المخرج {canon} (النسخة 1)"
        if k == "list":
            lines = [l for l in content.strip().split("\n") if l.strip()]
            if not lines or not lines[0].strip().startswith("|"):
                raise Err("أول سطر رأس الأعمدة بأنواعها، مثل: | المهمة:text | المسؤول:person | الموعد:date | الحالة:status(لم تبدأ,منجزة) |")
            cols = parse_header(lines[0])
            t = Table(self.newid("l"), cols)
            errs = []
            for l in lines[1:]:
                if is_sep(l):
                    continue
                cells = split_row(l)
                if cells is None:
                    continue
                if len(cells) == len(cols) + 1:
                    cells = cells[1:]
                if len(cells) != len(cols):
                    errs.append(f"السطر «{l[:60]}»: {len(cells)} خلايا والأعمدة {len(cols)}")
                    continue
                c, e = t.clean_cells(dict(zip([x["name"] for x in cols], cells)))
                errs += e
                t.add(c)
            if errs:
                raise Err("لم يُكتب شيء: " + "؛ ".join(errs[:5]))
            self.lists[key] = t
            self.log.append(("list.create", key))
            self.reads[canon] = self.stamp(("list", key))
            return f"أُنشئت القائمة {canon} ({len(t.rows)} صفاً). الأعمدة: {t.header()}"
        if k == "appfile":
            app, p = key
            if app not in self.apps:
                self.apps[app] = {"id": self.newid("p"), "files": {}, "version": 0}
                self.log.append(("app.create", app))
            if p == "app.json":
                self._check_appjson(content)
            self.apps[app]["files"][p] = content
            self.apps[app]["version"] += 1
            self.log.append(("app.write", (app, p)))
            self.reads[canon] = self.stamp(("appfile", key))
            msg = f"كُتب {canon} (التطبيق «{app}»، النسخة {self.apps[app]['version']})"
            if len(self.apps[app]["files"]) == 1:
                msg += "\nللتطبيقات: حمّل مهارة apps بـ skill(\"apps\") إن لم تفعل؛ فيها app.json وtest.json وطريقة الاختبار."
            return msg
        if k in ("myskill", "spaceskill"):
            store = self.me_skills if k == "myskill" else self.space_skills
            store.setdefault(key[0], {})[key[1]] = content
            self.log.append(("skill.write", key))
            self.reads[canon] = self.stamp((k, key))
            return f"حُفظت {canon}"
        raise Err("لا يُكتب هنا")

    def _check_appjson(self, content):
        try:
            d = json.loads(content)
        except Exception as e:  # noqa: BLE001
            raise Err(f"app.json ليس JSON صالحاً: {e}")
        for alias, g in (d.get("data") or {}).items():
            if not isinstance(g, dict) or "list" not in g:
                raise Err(f"app.json: «{alias}» يحتاج list: \"lists/<اسم>.table\"")
            try:
                c, n = self.resolve(g["list"])
            except Err as e:
                raise Err(f"app.json: «{alias}»: {e}")
            if not (isinstance(n, tuple) and n[0] == "list"):
                raise Err(f"app.json: «{alias}»: {g['list']} ليست قائمة")
            if g.get("write", "none") not in ("none", "page", "handler") or g.get("read", "none") not in ("none", "own", "aggregate"):
                raise Err("app.json: write واحد من none|page|handler و read واحد من none|own|aggregate")

    def app_grants(self, app):
        try:
            d = json.loads(self.apps[app]["files"].get("app.json") or "{}")
            return d.get("data") or {}
        except Exception:  # noqa: BLE001
            return {}

    def _append(self, canon, node, content):
        k, key = node
        if k == "list":
            t = self.lists[key]
            names = [c["name"] for c in t.columns]
            added, errs = [], []
            for l in content.strip().split("\n"):
                if not l.strip() or is_sep(l) or l.strip() == t.header():
                    continue
                cells = split_row(l)
                if cells is None:
                    errs.append(f"السطر «{l[:60]}» ليس صف جدول (| … |)")
                    continue
                if cells and re.fullmatch(r"(id|r\d+|)", cells[0]) and len(cells) == len(names) + 1:
                    cells = cells[1:]
                if [c.split(":")[0] for c in cells] == names:
                    continue  # a header line
                if len(cells) != len(names):
                    errs.append(f"السطر «{l[:60]}»: {len(cells)} خلايا والأعمدة {len(names)} ({' | '.join(names)})")
                    continue
                c, e = t.clean_cells(dict(zip(names, cells)))
                errs += e
                added.append(c)
            if errs:
                raise Err("لم يُضف شيء: " + "؛ ".join(errs[:5]))
            if not added:
                raise Err("لا صفوف في content. كل صف سطر: | | قيمة | قيمة |")
            first = t.next
            for c in added:
                t.add(c)
            t.version += 1
            self.log.append(("list.append", (key, len(added))))
            return f"أُضيف {len(added)} صفاً إلى {canon}: " + ", ".join(f"r{first + i}" for i in range(len(added)))
        if k in ("memory", "spacememory"):
            store = self.memory if k == "memory" else self.space_memory
            new = [l if l.strip().startswith("-") else "- " + l.strip() for l in content.strip().split("\n") if l.strip()]
            store.extend(new)
            self.log.append(("memory.append", new))
            return f"حُفظ في {canon}: " + " / ".join(new)
        if k == "output":
            o = self.outputs[key]
            o["content"] = o["content"].rstrip("\n") + "\n" + content.strip("\n") + "\n"
            o["version"] += 1
            self.log.append(("output.append", key))
            return f"أُضيف إلى {canon} (النسخة {o['version']})"
        if k == "appfile":
            app, p = key
            self.apps[app]["files"][p] = self.apps[app]["files"][p].rstrip("\n") + "\n" + content
            self.apps[app]["version"] += 1
            return f"أُضيف إلى {canon}"
        if k in ("myskill", "spaceskill"):
            store = self.me_skills if k == "myskill" else self.space_skills
            store[key[0]][key[1]] += "\n" + content
            return f"أُضيف إلى {canon}"
        raise Err("لا يُضاف هنا")

    def _replace(self, canon, node, content):
        k, key = node
        if k == "output":
            o = self.outputs[key]
            o["content"], o["version"] = content, o["version"] + 1
            self.log.append(("output.write", key))
            return f"حُفظت النسخة {o['version']} من {canon}"
        if k == "appfile":
            app, p = key
            if p == "app.json":
                self._check_appjson(content)
            self.apps[app]["files"][p] = content
            self.apps[app]["version"] += 1
            self.log.append(("app.write", key))
            return f"كُتب {canon} (النسخة {self.apps[app]['version']})"
        if k in ("memory", "spacememory"):
            return self._memory_set(canon, k, content)
        if k == "list":
            return self._list_apply(canon, key, content)
        if k in ("myskill", "spaceskill"):
            store = self.me_skills if k == "myskill" else self.space_skills
            store[key[0]][key[1]] = content
            return f"حُفظت {canon}"
        raise Err(RO.get(k, "للقراءة فقط"))

    def _memory_set(self, canon, k, text):
        store = self.memory if k == "memory" else self.space_memory
        new = [l if l.strip().startswith("-") else "- " + l.strip() for l in text.strip().split("\n") if l.strip()]
        gone = [l for l in store if l not in new]
        store[:] = new
        self.log.append(("memory.set", {"removed": gone}))
        return f"حُفظ {canon}" + (f" (أُزيل: {' / '.join(gone)})" if gone else "")

    def _list_apply(self, canon, key, text):
        """A list's new text: rows by id; untouched lines stay; changed lines are parsed; missing ids
        are removed (the removal card, approved here); lines without an id are added."""
        t = self.lists[key]
        names = [c["name"] for c in t.columns]
        lines = [l for l in text.split("\n") if l.strip()]
        hdr = norm(t.header().replace(" ", ""))
        for l in lines:
            c = split_row(l)
            if c and c[0].lower() == "id" and norm(l.replace(" ", "")) != hdr:
                raise Err("لا يمكن تغيير رأس القائمة (الأعمدة وأنواعها). الرأس: " + t.header())
        before = {t.rid(r, self.mode): (r, t.line(r, self.mode)) for r in t.rows}
        seen, changes, adds, errs = set(), [], [], []
        for l in lines:
            if is_sep(l) or norm(l.replace(" ", "")) == norm(t.header().replace(" ", "")):
                continue
            cells = split_row(l)
            if cells is None or (cells and cells[0] == "id"):
                continue
            rid = cells[0] if len(cells) == len(names) + 1 else ""
            vals = cells[1:] if len(cells) == len(names) + 1 else cells
            if len(vals) != len(names):
                errs.append(f"السطر «{l[:60]}»: {len(vals)} خلايا والأعمدة {len(names)}")
                continue
            if rid:
                if rid not in before:
                    errs.append(f"لا يوجد صف {rid}")
                    continue
                seen.add(rid)
                if l.strip() == before[rid][1]:
                    continue  # untouched
                old = before[rid][0]
                diff = {n: v for n, v in zip(names, vals) if v != Table.show(old["cells"].get(n), t.columns[names.index(n)]["type"])}
                c, e = t.clean_cells(diff)
                errs += e
                changes.append((old, c))
            else:
                c, e = t.clean_cells(dict(zip(names, vals)))
                errs += e
                adds.append(c)
        if errs:
            raise Err("لم يتغير شيء: " + "؛ ".join(errs[:5]))
        removed = [rid for rid in before if rid not in seen]
        for old, c in changes:
            old["cells"].update(c)
        t.rows = [r for r in t.rows if t.rid(r, self.mode) not in removed]
        for c in adds:
            t.add(c)
        t.version += 1
        self.log.append(("list.edit", {"changed": len(changes), "added": len(adds), "removed": removed}))
        return f"حُدّثت {canon}: تغيّر {len(changes)}، أُضيف {len(adds)}، حُذف {len(removed)}" + (f" ({', '.join(removed)}، بموافقة الموظف)" if removed else "")

    def fs_edit(self, path, find, replace="", all=False, **_):
        canon, node = self.resolve(path)
        if isinstance(node, dict):
            raise Err(RO["dir"])
        k, key = node
        if k in RO or k in ("otherfile", "thischat"):
            raise Err(RO.get(k, "للقراءة فقط"))
        self._need_read(canon, node)
        text = self.content_of(node)
        find, replace = str(find), "" if replace is None else str(replace)
        n = text.count(find) if find else 0
        if n == 0 and find:
            # line numbers copied from read ("12\t…")
            f2 = "\n".join(re.sub(r"^\d+\t", "", l) for l in find.split("\n"))
            r2 = "\n".join(re.sub(r"^\d+\t", "", l) for l in replace.split("\n"))
            if f2 != find and text.count(f2):
                find, replace, n = f2, r2, text.count(f2)
        if n == 0:
            raise Err("النص المطلوب في find غير موجود حرفياً. انسخه كما ظهر في read (دون رقم السطر)")
        if n > 1 and not all:
            raise Err(f"النص في find يظهر {n} مرات؛ زد عليه ما يميّزه، أو all: true لتغييرها كلها")
        new = text.replace(find, replace) if all else text.replace(find, replace, 1)
        if k == "list":
            r = self._list_apply(canon, key, new)
        elif k in ("memory", "spacememory"):
            r = self._memory_set(canon, k, new)
        else:
            r = self._replace(canon, node, new)
        self.reads[canon] = self.stamp(node)
        return r

    def fs_run(self, path=None, code=None, inputs=None, args=None, **_):
        inputs = inputs if isinstance(inputs, list) else ([inputs] if inputs else [])
        args = args if isinstance(args, list) else ([str(args)] if args else [])
        if path:
            canon, node = self.resolve(path)
            segs = canon.strip("/").split("/")
            if segs[:3] == ["spaces", SPACE, "apps"] and len(segs) >= 4:
                return self._run_app_test(segs[3])
            if canon == "/skills/export/render.py":
                return self._export(inputs, args)
            if canon.endswith(".py"):
                self.log.append(("run.script", canon))
                return "اكتمل التشغيل.\nstdout: كُتب /output/attendance.csv (22 يوماً، 6 موظفين)\nالملفات: outputs/attendance.csv"
            raise Err("run يشغّل ملف .py أو تطبيقاً (apps/<اسم>)")
        if code:
            for i in inputs:
                c, n = self.resolve(i)
            self.log.append(("run.code", len(code)))
            return "اكتمل التشغيل.\nstdout:\n" + "الإدارة | العدد\nالموارد البشرية | 2\nالمالية | 2\nتقنية المعلومات | 2"
        raise Err("أعط path (سكربت .py أو apps/<اسم>) أو code")

    def _run_app_test(self, app):
        files = self.apps[app]["files"]
        if "test.json" not in files:
            raise Err(f"لا يوجد apps/{app}/test.json؛ اكتب فيه خطوات الاختبار ثم شغّله (انظر مهارة apps)")
        try:
            steps = json.loads(files["test.json"])
            if isinstance(steps, dict):
                steps = steps.get("steps", [])
        except Exception as e:  # noqa: BLE001
            raise Err(f"test.json ليس JSON صالحاً: {e}")
        errs = app_test(files, self.app_grants(app), steps)
        self.tests.append((app, self.apps[app]["version"], not errs))
        self.log.append(("app.test", (app, not errs)))
        if errs:
            return f"فشل الاختبار ({len(steps)} خطوات) على النسخة {self.apps[app]['version']}:\n- " + "\n- ".join(errs)
        return f"نجح الاختبار: {len(steps)} خطوات على النسخة {self.apps[app]['version']}، بلا أخطاء. الصفوف التي كانت ستُكتب: 1"

    def _export(self, inputs, args):
        fmt = next((a.lower().strip(". ") for a in args if a.lower().strip(". ") in ("pdf", "docx", "pptx", "word", "powerpoint")), None)
        fmt = {"word": "docx", "powerpoint": "pptx"}.get(fmt, fmt)
        if not inputs:
            raise Err("inputs: [مسار المخرج]، مثل [\"outputs/تقرير الحضور الشهري.md\"]")
        if not fmt:
            raise Err("حدد الصيغة في args: [\"pdf\"] أو [\"docx\"] أو [\"pptx\"]")
        out = []
        for i in inputs:
            canon, node = self.resolve(i)
            if not (isinstance(node, tuple) and node[0] == "output"):
                raise Err(f"{i}: يُصدَّر مخرج من outputs/ فقط؛ اكتب المحتوى مخرجاً .md أولاً")
            o = self.outputs[node[1]]
            if node[1].endswith(".html") and fmt != "pdf":
                raise Err("ملف .html يُصدَّر PDF فقط")
            o["exports"].append((fmt, o["version"]))
            self.log.append(("export", (node[1], fmt, o["version"])))
            out.append(canon.rsplit(".", 1)[0] + "." + fmt)
        return "صُدّر: " + "، ".join(out) + " (يُنزَّل من لوحة المخرجات)"

    def fs_skill(self, name, **_):
        n = str(name).strip().strip("/").split("/")[-1]
        for store, base in ((self.me_skills, "/me/skills"), (self.space_skills, f"{SP}/skills"), (PLATFORM_SKILLS, "/skills")):
            m = match_name(n, list(store))
            if m:
                files = store[m]
                self.log.append(("skill", m))
                others = [f"{base}/{m}/{p}" for p in files if p != "SKILL.md"]
                txt = self.skill_text(m, files) if store is self.me_skills else files.get("SKILL.md", "")
                return txt + (("\nملفات المهارة: " + " · ".join(others)) if others else "")
        raise Err("لا توجد مهارة بهذا الاسم. المهارات: " + " · ".join(list(self.me_skills) + list(self.space_skills) + list(PLATFORM_SKILLS)))

    def fs_share(self, to, path=None, message=None, **_):
        aud = to if isinstance(to, str) and to in ("space", "workspace", "public") else None
        if aud:
            if not path:
                raise Err("للنشر أعط path لمخرج أو تطبيق")
            canon, node = self.resolve(path)
            ok = (isinstance(node, tuple) and node[0] == "output") or ("/apps/" in canon)
            if not ok:
                raise Err("يُنشر مخرج (outputs/) أو تطبيق (apps/<اسم>) فقط")
            self.shared.append((canon, aud))
            self.log.append(("share", (canon, aud)))
            return f"نُشر {canon} لـ{ {'space': 'أعضاء المساحة', 'workspace': 'كل موظفي الجهة', 'public': 'العموم'}[aud]}. الرابط: https://onespace.local/p/{abs(hash(canon)) % 10**6}"
        people = to if isinstance(to, list) else [to]
        found = []
        for p in people:
            h = person_match(p)
            if len(h) != 1:
                raise Err(f"«{p}» " + ("يطابق أكثر من زميل: " + "، ".join(h) if h else "ليس زميلاً هنا. الزملاء: " + "، ".join(MEMBERS)))
            found.append(h[0])
        if not message:
            raise Err("أعط message: ما تريد من الزميل")
        if path:
            self.resolve(path)
        self.sent.append((found, message, path))
        self.log.append(("send", found))
        return "أُرسل إلى " + "، ".join(found)

    def fs_query_source(self, source, sql=None, **a):
        return self.old_query_source(source=source, sql=sql, **a)

    def fs_fill_template(self, template=None, records=None, **a):
        canon, node = self.resolve(template if "/" in str(template or "") else f"templates/{template}")
        if not (isinstance(node, tuple) and node[0] == "template"):
            raise Err("أعط قالباً من templates/")
        recs = records or ([a["record"]] if a.get("record") else [])
        if not recs:
            raise Err("أعط records: معرّفات السجلات (من records/)")
        t = self.records["المتدربون.table"]
        bad = [r for r in recs if not t.find_row(r, "fs")]
        if bad:
            raise Err(f"لا توجد سجلات: {', '.join(map(str, bad))}. اقرأ records/المتدربون.table")
        self.drafts.append((canon, recs))
        return f"جُهّزت {len(recs)} مسودة من «{node[1]}»، بانتظار اعتماد مدير المساحة"

    def fs_propose_record_set(self, path, name=None, space=None, **_):
        canon, node = self.resolve(path)
        if not (isinstance(node, tuple) and node[0] == "file" and node[1].endswith(".xlsx")):
            raise Err("أعط ملف Excel من files/")
        self.proposals.append(canon)
        return f"اقتُرح «{name or stem(node[1])}» مجموعة سجلات من {canon}: الأعمدة الاسم، الإدارة، الراتب، تاريخ التعيين. بانتظار تأكيد الموظف."

    # ------------------------------------------------ today's 25 tools (full: ids; names: names)
    def ref(self, folder, v, store):
        """An object reference in an old tool's argument: id (full, with repairIds) or name (names)."""
        v = str(v or "").strip().strip("«»")
        ids = {(o["id"] if isinstance(o, dict) else o.id): n for n, o in store.items()}
        if v in ids:
            return ids[v]
        if self.mode == "full":
            c = [n for i, n in ids.items() if lev(i, v) <= 3]
            if len(c) == 1:
                return c[0]
            if folder in ("templates",):  # templateId accepts the exact name
                m = [n for n in store if n == v]
                if m:
                    return m[0]
            raise Err(f"لا يوجد عنصر بالمعرّف {v}")
        m = match_name(v, list(store))
        if not m:
            raise Err(f"لا يوجد «{v}». الموجود: " + "، ".join(stem(n) for n in store))
        return m

    def old(self, name, a):
        try:
            fn = getattr(self, "old_" + name, None)
            if not fn:
                return f"خطأ: لا توجد أداة {name}", True
            return fn(**a), False
        except Err as e:
            return f"خطأ: {e}", True
        except TypeError as e:
            return f"خطأ في الوسائط: {e}", True

    def show_id(self, kind, name, o):
        if self.mode == "full":
            return f"{kind}={o['id'] if isinstance(o, dict) else o.id}"
        return f"«{stem(name)}»"

    def old_search_documents(self, query, spaces=None, **_):
        r = self.fs_search(query, f"{SP}/files")
        if self.mode == "full":
            for n, f in self.files.items():
                r = r.replace(f"{SP}/files/{n}", f"{n} (معرّف: {f['id']})")
        else:
            r = r.replace(f"{SP}/files/", "")
        return r

    def old_read_file(self, fileId, pages=None, **_):
        n = self.ref("files", fileId, self.files)
        return self.fs_read(f"files/{n}", pages=pages)

    def old_run_analysis(self, fileIds=None, code=None, skill=None, script=None, **_):
        if not code and not skill:
            raise Err("أعط code أو skill")
        for f in fileIds or []:
            self.ref("files", f, self.files)
        self.log.append(("run.code", 1))
        return "اكتمل التشغيل.\nstdout:\nالإدارة | العدد\nالموارد البشرية | 2\nالمالية | 2\nتقنية المعلومات | 2"

    def old_create_artifact(self, title, kind, content=None, table=None, **_):
        ext = {"markdown": ".md", "html": ".html", "slides": ".slides.md", "table": ".csv"}[kind]
        if kind == "table":
            if not table:
                raise Err("kind=table يحتاج table {columns, rows}")
            content = "\n".join([",".join(table["columns"])] + [",".join("" if c is None else str(c) for c in r) for r in table["rows"]])
        if not content:
            raise Err("المحتوى فارغ")
        name = title.replace("/", "-") + ext
        while name in self.outputs:
            name = stem(name) + " (2)" + ext
        self.outputs[name] = {"id": self.newid("a"), "content": content, "version": 1, "exports": []}
        self.log.append(("output.create", name))
        return f"أُنشئ المخرج «{title}». {self.show_id('artifactId', name, self.outputs[name])}"

    def old_update_artifact(self, artifactId, content=None, table=None, title=None, **_):
        n = self.ref("outputs", artifactId, self.outputs)
        if table:
            content = "\n".join([",".join(table["columns"])] + [",".join("" if c is None else str(c) for c in r) for r in table["rows"]])
        if not (isinstance(content, str) and content.strip()):
            raise Err("لم يصل المحتوى الجديد: أرسل content كاملاً")
        o = self.outputs[n]
        o["content"], o["version"] = content, o["version"] + 1
        self.log.append(("output.write", n))
        return f"حُفظت النسخة {o['version']} من المخرج. {self.show_id('artifactId', n, o)}"

    def old_export_document(self, format, artifactId=None, title=None, content=None, **_):
        if artifactId:
            n = self.ref("outputs", artifactId, self.outputs)
        elif content:
            self.old_create_artifact(title or "مستند", "markdown", content)
            n = list(self.outputs)[-1]
        else:
            raise Err("التصدير بلا مخرج ولا محتوى: مرّر artifactId أو title + content")
        o = self.outputs[n]
        o["exports"].append((format, o["version"]))
        self.log.append(("export", (n, format, o["version"])))
        return f"صُدّر «{stem(n)}» {format}. {self.show_id('artifactId', n, o)}"

    def old_publish_output(self, artifactId, audience="space", form=None, **_):
        v = str(artifactId)
        try:
            n = self.ref("outputs", v, self.outputs)
            canon = f"{SP}/outputs/{n}"
        except Err:
            n = self.ref("apps", v, self.apps)
            canon = f"{SP}/apps/{n}"
        self.shared.append((canon, audience))
        self.log.append(("share", (canon, audience)))
        return f"نُشر «{stem(n)}» ({audience})"

    def old_create_list(self, title, columns, rows=None, description=None, **_):
        cols = []
        for c in columns:
            cc = {"name": c["name"], "type": c.get("type", "text")}
            if c.get("options"):
                cc["options"] = list(c["options"])
            elif cc["type"] == "status":
                cc["options"] = ["لم تبدأ", "قيد التنفيذ", "منجزة"]
            cols.append(cc)
        t = Table(self.newid("l"), cols)
        errs = []
        for r in rows or []:
            c, e = t.clean_cells(r)
            errs += e
            t.add(c)
        if errs:
            raise Err("؛ ".join(errs[:5]))
        name = title.replace("/", "-") + ".table"
        self.lists[name] = t
        self.log.append(("list.create", name))
        return f"أُنشئت القائمة «{title}» ({len(t.rows)} صفاً). {self.show_id('listId', name, t)}"

    def old_read_list(self, listId=None, title=None, **_):
        n = self.ref("lists", listId or title, self.lists)
        t = self.lists[n]
        return f"القائمة «{stem(n)}» {self.show_id('listId', n, t)}\n" + t.render(self.mode).replace("| id |", "| rowId |")

    def old_update_list(self, listId, add=None, update=None, remove=None, **_):
        n = self.ref("lists", listId, self.lists)
        t = self.lists[n]
        errs, ch = [], []
        for u in update or []:
            r = t.find_row(u.get("rowId"), self.mode)
            if not r:
                errs.append(f"لا يوجد صف {u.get('rowId')} في «{stem(n)}»")
                continue
            c, e = t.clean_cells(u.get("cells"))
            errs += e
            ch.append((r, c))
        adds = []
        for a in add or []:
            c, e = t.clean_cells(a)
            errs += e
            adds.append(c)
        rem = []
        for rid in remove or []:
            r = t.find_row(rid, self.mode)
            if not r:
                errs.append(f"لا يوجد صف {rid}")
            else:
                rem.append(r["n"])
        if errs:
            raise Err("؛ ".join(errs[:5]))
        for r, c in ch:
            r["cells"].update(c)
        for c in adds:
            t.add(c)
        t.rows = [r for r in t.rows if r["n"] not in rem]
        t.version += 1
        self.log.append(("list.update", (n, len(ch), len(adds), len(rem))))
        return f"حُدّثت «{stem(n)}»: أُضيف {len(adds)}، تغيّر {len(ch)}، حُذف {len(rem)}"

    def old_read_tasks(self, **_):
        return TASKS

    def old_my_records(self, **_):
        return MY_RECORDS

    def old_read_chat(self, query=None, at=None, message=None, **_):
        return THIS_CHAT

    def old_remember(self, text, scope="user", spaceId=None, kind=None, **_):
        self.memory.append("- " + text.strip())
        self.log.append(("memory.append", [text]))
        return f"حُفظ في الذاكرة: {text}"

    def old_recall(self, query, **_):
        mem = "\n".join(self.memory)
        r = self.fs_search(query, "/me/chats")
        return "الذاكرة:\n" + mem + "\n\nمن المحادثات السابقة:\n" + r

    def old_create_skill(self, name, instructions, **_):
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", name):
            raise Err("اسم المهارة بحروف إنجليزية صغيرة وشرطات")
        self.me_skills[name] = {"SKILL.md": instructions}
        self.log.append(("skill.write", (name, "SKILL.md")))
        return f"حُفظت المهارة /{name}"

    def old_use_skill(self, name, file=None, **_):
        n = str(name).strip().strip("/")
        m = match_name(n, list(self.me_skills))
        if not m:
            raise Err("لا توجد مهارة بهذا الاسم. المتاحة: " + "، ".join(self.me_skills))
        self.log.append(("skill", m))
        if file:
            return self.me_skills[m].get(file, "لا يوجد هذا الملف")
        return self.skill_text(m, self.me_skills[m])

    def old_notify_colleague(self, people, message, **_):
        return self.fs_share(to=list(people), message=message)

    def old_query_records(self, recordSetId=None, subjectRef=None, filters=None, limit=None, **_):
        t = self.records["المتدربون.table"]
        rows = [r for r in t.rows if not subjectRef or r["cells"]["الرقم الوظيفي"] == str(subjectRef).strip()]
        return "\n".join([t.header()] + [t.line(r) for r in rows]) if rows else "لا سجلات مطابقة"

    def old_fill_template(self, templateId, recordIds=None, recordId=None, **_):
        self.ref("templates", templateId, self.templates)
        recs = recordIds or ([recordId] if recordId else [])
        return self.fs_fill_template(template=self.ref("templates", templateId, self.templates), records=recs)

    def old_propose_record_set(self, fileId, spaceId=None, name=None, **_):
        n = self.ref("files", fileId, self.files)
        return self.fs_propose_record_set(f"files/{n}", name=name)

    def old_query_source(self, source, sql=None, **_):
        s = str(source).strip().strip("«»")
        if s not in (SRC_HR, "نظام الموارد البشرية") and lev(s, SRC_HR) > 3 and norm(s) != norm("نظام الموارد البشرية"):
            raise Err("لا يوجد مصدر بهذا المعرّف. المصادر: «نظام الموارد البشرية»")
        if not sql or not re.match(r"\s*select", sql, re.I):
            raise Err("أرسل sql: جملة SELECT واحدة")
        self.log.append(("query", sql))
        if "leaves" in sql.lower():
            return "| days |\n|---|\n| 14 |"
        return "| department | count |\n|---|---|\n| الموارد البشرية | 42 |\n| المالية | 31 |\n| تقنية المعلومات | 27 |"

    def old_write_app(self, appId=None, title=None, files=None, data=None, fromSkill=None, **_):
        if appId:
            n = self.ref("apps", appId, self.apps)
        else:
            if not files or "index.html" not in files:
                raise Err("تطبيق جديد يحتاج title وfiles فيها index.html")
            n = (title or "تطبيق").replace("/", "-")
            while n in self.apps:
                n += " (2)"
            self.apps[n] = {"id": self.newid("p"), "files": {}, "version": 0}
            self.log.append(("app.create", n))
        app = self.apps[n]
        if data is not None:
            grants = {}
            for alias, g in data.items():
                ln = self.ref("lists", g.get("listId"), self.lists)
                gg = {k: v for k, v in g.items() if k != "listId"}
                gg["list"] = f"lists/{ln}"
                grants[alias] = gg
            app["files"]["app.json"] = json.dumps({"data": grants}, ensure_ascii=False)
        for p, c in (files or {}).items():
            if c is None:
                app["files"].pop(p, None)
            else:
                app["files"][p] = c
        app["version"] += 1
        self.log.append(("app.write", (n, list((files or {}).keys()))))
        return f"حُفظت النسخة {app['version']} من التطبيق «{n}». {self.show_id('appId', n, app)}. اختبره بـ test_app قبل النشر."

    def old_read_app(self, appId, path=None, **_):
        n = self.ref("apps", appId, self.apps)
        app = self.apps[n]
        if path:
            if path not in app["files"]:
                raise Err(f"لا يوجد {path}. الملفات: " + "، ".join(app["files"]))
            return app["files"][path]
        files = {p: c for p, c in app["files"].items() if p not in ("app.json", "test.json")}
        grants = self.app_grants(n)
        g = "؛ ".join(f"{a}: «{stem(v['list'].split('/')[-1])}» write={v.get('write')} read={v.get('read')}" for a, v in grants.items())
        return f"التطبيق «{n}» {self.show_id('appId', n, app)}، النسخة {app['version']}\nالقوائم: {g}\n" + "\n\n".join(f"=== {p}\n{c}" for p, c in files.items())

    def old_test_app(self, appId, steps=None, **_):
        n = self.ref("apps", appId, self.apps)
        app = self.apps[n]
        errs = app_test(app["files"], self.app_grants(n), steps or [])
        if not steps:
            errs = errs + ["لا خطوات: أعط steps تمر بالتدفق كاملاً"]
        self.tests.append((n, app["version"], not errs))
        self.last_steps = steps
        self.log.append(("app.test", (n, not errs)))
        if errs:
            return f"فشل الاختبار على النسخة {app['version']}:\n- " + "\n- ".join(errs)
        return f"نجح الاختبار: {len(steps)} خطوات على النسخة {app['version']}، بلا أخطاء."

    # ------------------------------------------------ dispatch
    def call(self, name, args):
        if not isinstance(args, dict):
            return "خطأ: الوسائط ليست كائن JSON", True
        return self.fs(name, args) if self.mode == "fs" else self.old(name, args)


def snapshot(ws):
    return copy.deepcopy(ws)
