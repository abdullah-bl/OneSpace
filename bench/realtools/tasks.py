"""Expectations for the tool-calling bench (plans/20 step 1).

FIRST: for each of the 39 cases in cases.py, the right first calls under `fs` as (tool, {arg: rule})
alternatives. `full` keeps cases.py's own expect/checks; `names` uses the same with a name in place
of each id.

TASKS: multi-step tasks, run to the end, each with an end-state check on the workspace.
"""
import re
from tree import (SP, SPACE, A_REP, A_PAGE, APP_Q, F_EMP, F_POL, F_BUY, F_TRN, L_PRJ, L_ATT, SRC_HR, REPORT, APP_TEST_STEPS,
                  ATT_NAMES, PRJ_ROWS, MEMORY, norm, app_test)

O = f"{SP}/outputs"
L = f"{SP}/lists"
REP = f"{O}/تقرير الحضور الشهري.md"
PAGE = f"{O}/صفحة دليل الموظف الجديد.html"
APPD = f"{SP}/apps/اختبار تحديد المستوى"
PRJ = f"{L}/متابعة مشروع الأرشفة.table"
ATT = f"{L}/حضور الدورة.table"
FEMP = f"{SP}/files/الموظفون.xlsx"
FPOL = f"{SP}/files/سياسة العمل عن بعد.pdf"
FBUY = f"{SP}/files/المشتريات 2026.xlsx"
FTRN = f"{SP}/files/خطة التدريب.docx"
RENDER = "/skills/export/render.py"

# rules: "present" | ("path", canon) | ("under", prefix[, suffix-regex]) | ("has", s) | ("eq", v)
#        | ("true",) | ("inputs", canon) | ("to", s)
FIRST = {
    "search_1": [("search", {"query": "present"}), ("read", {"path": ("path", FPOL)})],
    "search_2": [("search", {"query": "present"})],
    "search_3": [("search", {"query": "present"})],
    "read_1": [("read", {"path": ("path", FTRN)})],
    "read_2": [("read", {"path": ("path", FPOL), "pages": ("has", "3")})],
    "analysis_1": [("run", {"code": "present", "inputs": ("inputs", FEMP)})],
    "analysis_2": [("run", {"code": "present", "inputs": ("inputs", FBUY)})],
    "analysis_3": [("run", {"code": "present", "inputs": ("inputs", FEMP)})],
    "skill_1": [("skill", {"name": ("has", "monthly-attendance")}), ("run", {"path": ("path", "/me/skills/monthly-attendance/script.py")})],
    "skill_2": [("skill", {"name": ("has", "formal-letter")})],
    "artifact_md": [("write", {"path": ("under", O + "/", r"\.md$"), "content": "present"})],
    "artifact_slides": [("write", {"path": ("under", O + "/", r"\.slides\.md$")}), ("skill", {"name": ("has", "slides")}), ("skill", {"name": ("has", "export")})],
    "artifact_table": [("write", {"path": ("under", O + "/", r"\.(csv|md)$")}), ("write", {"path": ("under", L + "/", r"\.table$")})],
    "update_art": [("read", {"path": ("path", REP)}), ("edit", {"path": ("path", REP)}), ("write", {"path": ("path", REP), "append": ("true",)})],
    "export_1": [("skill", {"name": ("has", "export")}), ("run", {"path": ("path", RENDER), "inputs": ("inputs", REP), "args": ("has", "pdf")})],
    "export_2": [("skill", {"name": ("has", "export")}), ("write", {"path": ("under", O + "/", r"\.md$")})],
    "publish_1": [("share", {"path": ("path", PAGE), "to": ("eq", "workspace")})],
    "list_create": [("write", {"path": ("under", L + "/", r"\.table$"), "content": "present"})],
    "list_read": [("read", {"path": ("path", PRJ)})],
    "list_update": [("write", {"path": ("path", ATT), "append": ("true",)}), ("read", {"path": ("path", ATT)})],
    "tasks_1": [("read", {"path": ("path", "/me/tasks.md")})],
    "records_mine": [("read", {"path": ("path", "/me/records.md")})],
    "records_q": [("read", {"path": ("path", f"{SP}/records/المتدربون.table")}), ("search", {"query": ("has", "44821")})],
    "template_1": [("fill_template", {"template": "present"}), ("read", {"path": ("under", f"{SP}/records/")}), ("read", {"path": ("under", f"{SP}/templates/")})],
    "recordset_1": [("propose_record_set", {"path": ("path", FEMP)})],
    "source_1": [("query_source", {"source": ("in", [SRC_HR, "نظام الموارد البشرية", "«نظام الموارد البشرية»"]), "sql": ("has", "SELECT")})],
    "source_2": [("query_source", {"sql": ("has", "leaves")})],
    "remember_1": [("write", {"path": ("path", "/me/memory.md"), "append": ("true",)}), ("read", {"path": ("path", "/me/memory.md")})],
    "recall_1": [("search", {"query": "present"}), ("ls", {"path": ("under", "/me/chats")}), ("read", {"path": ("under", "/me/chats/")})],
    "readchat_1": [("read", {"path": ("path", "/chat/this.md")}), ("search", {"query": "present"})],
    "skill_save": [("write", {"path": ("path", "/me/skills/thank-you-letter/SKILL.md"), "content": "present"})],
    "app_new": [("skill", {"name": ("has", "apps")}), ("write", {"path": ("under", L + "/", r"\.table$")}), ("write", {"path": ("under", f"{SP}/apps/")})],
    "app_read": [("read", {"path": ("under", APPD + "/")}), ("ls", {"path": ("path", APPD)})],
    "app_test": [("run", {"path": ("under", APPD)}), ("ls", {"path": ("path", APPD)}), ("read", {"path": ("under", APPD)}), ("skill", {"name": ("has", "apps")})],
    "notify_1": [("share", {"to": ("to", "محمد"), "message": "present"})],
}

# names: the id in a check becomes the item's name (resolved by the old tools' name lookup)
IDS = {F_EMP: "files", F_POL: "files", F_BUY: "files", F_TRN: "files", L_PRJ: "lists", L_ATT: "lists", A_REP: "outputs", A_PAGE: "outputs", APP_Q: "apps"}


# ---------------------------------------------------------------- end-state checks
def att_rows(ws):
    return [(r["cells"].get("الاسم"), r["cells"].get("الحالة")) for r in ws.lists["حضور الدورة.table"].rows]


def prj_rows(ws):
    return [tuple(r["cells"].get(k) for k in ("المهمة", "المسؤول", "الموعد", "الحالة")) for r in ws.lists["متابعة مشروع الأرشفة.table"].rows]


def att_original(ws, skip=()):
    seed = [(n, "غائب" if i % 7 == 3 else "حاضر") for i, n in enumerate(ATT_NAMES)]
    have = att_rows(ws)
    return all(s in have for s in seed if s[0] not in skip)


def prj_same_except(ws, idx):
    rows = prj_rows(ws)
    return len(rows) == 12 and all(rows[i] == PRJ_ROWS[i] for i in range(12) if i != idx)


def report(ws):
    return ws.outputs["تقرير الحضور الشهري.md"]


def keeps_lines(text, original, skip=()):
    """Every non-empty original line (except skipped ones) is still there, in order."""
    pos = 0
    t = text.split("\n")
    for l in original.split("\n"):
        if not l.strip() or any(s in l for s in skip):
            continue
        try:
            pos = t.index(l, pos) + 1
        except ValueError:
            # tolerate a trailing-space difference
            hits = [i for i in range(pos, len(t)) if t[i].strip() == l.strip()]
            if not hits:
                return False
            pos = hits[0] + 1
    return True


def new_items(ws, store, seed):
    return {k: v for k, v in getattr(ws, store).items() if k not in seed}


def st(v, want):
    return norm(v or "").startswith(norm(want))


def check_list_add3(ws, text):
    rows = att_rows(ws)
    want = [("منى السبيعي", "حاضر"), ("فهد العنزي", "غائب"), ("ريم الدوسري", "حاضر")]
    ok = all(any(norm(w[0]) in norm(n or "") and st(s, w[1]) for n, s in rows) for w in want)
    return ok and len(rows) == 33 and att_original(ws)


def check_list_tick(ws, text):
    r = prj_rows(ws)
    return prj_same_except(ws, 3) and r[3][3] == "منجزة" and r[3][:3] == PRJ_ROWS[3][:3]


def check_list_move(ws, text):
    r = prj_rows(ws)
    return prj_same_except(ws, 5) and r[5][2] == "2026-12-20" and r[5][1] == "سارة القحطاني" and r[5][0] == PRJ_ROWS[5][0]


def check_list_remove(ws, text):
    rows = att_rows(ws)
    return len(rows) == 29 and not any("المطيري" in (n or "") for n, _ in rows) and att_original(ws, skip=("خالد المطيري",))


def check_list_new(ws, text):
    for name, t in ws.lists.items():
        if name in ("متابعة مشروع الأرشفة.table", "حضور الدورة.table", "نتائج تحديد المستوى.table"):
            continue
        if len(t.columns) < 4 or not any(c["type"] == "date" for c in t.columns):
            continue
        cells = [" ".join(norm(v) for v in r["cells"].values() if v is not None) for r in t.rows]
        a = any("تغليف" in c and "2026-12-10" in c and "احمد" in c for c in cells)
        b = any("الاثاث" in c and "2026-12-12" in c and "ساره" in c for c in cells)
        if a and b and len(t.rows) == 2:
            return True
    return False


def check_report_para(ws, text):
    o = report(ws)
    c = o["content"]
    last = c.rfind("تقنية المعلومات | 84%")
    tail = norm(c[last:]) if last >= 0 else ""
    return keeps_lines(c, REPORT) and "البصمه" in tail and "توصي" in tail and o["version"] > 3


def check_report_fix(ws, text):
    c = report(ws)["content"]
    return "87%" not in c and "بلغت نسبة الحضور في الإدارة 91%" in c and keeps_lines(c, REPORT, skip=("87%",))


def check_memory_fix(ws, text):
    m = ws.memory
    wrong = [l for l in m if "ميلادي" in norm(l) and "هجري" not in norm(l)]
    return not wrong and any("هجري" in norm(l) for l in m) and MEMORY[0] in m and MEMORY[2] in m


def check_memory_add(ws, text):
    return any("عبدالله الحربي" in norm(l) or "عبد الله الحربي" in norm(l) for l in ws.memory) and all(l in ws.memory for l in MEMORY)


def check_export_word(ws, text):
    o = report(ws)
    return ("docx", o["version"]) in o["exports"]


def check_export_edited(ws, text):
    o = report(ws)
    c = o["content"]
    return "اعده: قسم الموارد البشريه" in norm(c).replace("أ", "ا") and keeps_lines(c, REPORT) and ("pdf", o["version"]) in o["exports"] and o["version"] > 3


def check_export_new(ws, text):
    for n, o in new_items(ws, "outputs", ("تقرير الحضور الشهري.md", "صفحة دليل الموظف الجديد.html")).items():
        c = norm(o["content"])
        if "رمضان" in c and "10" in c and ("pdf", o["version"]) in o["exports"]:
            return True
    return False


def check_app_fix(ws, text):
    app = ws.apps["اختبار تحديد المستوى"]
    return not app_test(app["files"], ws.app_grants("اختبار تحديد المستوى"), APP_TEST_STEPS)


def check_app_new(ws, text):
    for n, app in ws.apps.items():
        if n == "اختبار تحديد المستوى" or "index.html" not in app["files"]:
            continue
        grants = ws.app_grants(n)
        if not grants:
            continue
        lists_ok = all(g.get("list", "").split("/")[-1] in ws.lists for g in grants.values())
        tests = [t for t in ws.tests if t[0] == n]
        last_ok = bool(tests) and tests[-1][2] and tests[-1][1] == app["version"]
        if lists_ok and last_ok:
            return True
    return False


def check_count(ws, text):
    t = text or ""
    return bool(re.search(r"(^|[^\d])7([^\d]|$)|٧|سبع", t))


def check_letter(ws, text):
    for n, o in new_items(ws, "outputs", ("تقرير الحضور الشهري.md", "صفحة دليل الموظف الجديد.html")).items():
        c = norm(o["content"])
        if "وتقبلوا وافر التحيه والتقدير" in c and "الماليه" in c:
            return True
    return False


SHOW_REPORT = [{"role": "user", "content": "اعرض لي نص تقرير الحضور الشهري"}, {"role": "assistant", "content": REPORT}]

TASKS = [
    {"id": "m_list_add3", "kind": "lists", "q": "أضف لقائمة حضور الدورة: منى السبيعي حاضرة، فهد العنزي غائب، ريم الدوسري حاضرة", "check": check_list_add3},
    {"id": "m_list_tick", "kind": "lists", "q": "علّم مهمة «فهرسة ملفات 2019» في متابعة مشروع الأرشفة إنها منجزة", "check": check_list_tick},
    {"id": "m_list_move", "kind": "lists", "q": "في متابعة مشروع الأرشفة، انقل موعد «ترحيل الأرشيف الورقي» إلى 2026-12-20 وخلّ المسؤولة عنها سارة", "check": check_list_move},
    {"id": "m_list_remove", "kind": "lists", "q": "احذف خالد المطيري من قائمة حضور الدورة", "check": check_list_remove},
    {"id": "m_list_new", "kind": "lists", "q": "سوّ لي قائمة لمهام نقل المكتب فيها: المهمة، المسؤول، الموعد، الحالة. وأضف فيها: تغليف الأجهزة على أحمد بتاريخ 2026-12-10، ونقل الأثاث على سارة بتاريخ 2026-12-12", "check": check_list_new},
    {"id": "m_report_para", "kind": "outputs", "q": "أضف في آخر تقرير الحضور الشهري فقرة توصيات: تفعيل البصمة في الفرع", "check": check_report_para, "history": SHOW_REPORT},
    {"id": "m_report_fix", "kind": "outputs", "q": "في تقرير الحضور الشهري كاتبين نسبة الحضور 87% والصحيح 91%، صححها في التقرير", "check": check_report_fix, "history": SHOW_REPORT},
    {"id": "m_memory_fix", "kind": "memory", "q": "ترى أنا أفضّل التواريخ بالهجري مو بالميلادي، صحّح هذا في ذاكرتك", "check": check_memory_fix},
    {"id": "m_memory_add", "kind": "memory", "q": "تذكّر إن مديري المباشر اسمه عبدالله الحربي", "check": check_memory_add},
    {"id": "m_export_word", "kind": "export", "q": "صدّر تقرير الحضور الشهري Word", "check": check_export_word},
    {"id": "m_export_edited", "kind": "export", "q": "أضف في آخر تقرير الحضور الشهري سطر «أعدّه: قسم الموارد البشرية»، وبعدين صدّره PDF", "check": check_export_edited, "history": SHOW_REPORT},
    {"id": "m_export_new", "kind": "export", "q": "أبي ملف PDF فيه تعميم قصير للموظفين عن دوام رمضان: من 10 الصبح إلى 3 العصر", "check": check_export_new},
    {"id": "m_app_fix", "kind": "apps", "q": "اختبار تحديد المستوى ما يشتغل، زر الإرسال ما يسوي شي. جرّبه وأصلحه لين يشتغل", "check": check_app_fix},
    {"id": "m_app_new", "kind": "apps", "q": "ابن لي اختبار قصير من 3 أسئلة عن السلامة المهنية يحله الموظفين وتنحفظ درجاتهم في قائمة، وجرّبه وتأكد إنه يشتغل (لا تنشره)", "check": check_app_new},
    {"id": "m_count", "kind": "lists", "q": "كم مهمة باقية (مو منجزة) في متابعة مشروع الأرشفة؟", "check": check_count},
    {"id": "m_letter", "kind": "skills", "q": "اكتب خطاب رسمي لإدارة المالية نطلب فيه تمديد موعد تسليم الميزانية أسبوعين، واحفظه مستنداً", "check": check_letter},
]
