"""plans/23 step 7: multi-step analysis, one-shot runs against sandbox sessions.

Each task loads a file and asks 2 more questions on it, as follow-up messages in one chat. The
answers are computed here from the same rows (sessions_data.py); a step is right when the model's
last message of that step holds every expected value (and a file of the asked kind, where asked).

Conditions (the same model, system prompt, context and questions):
  A oneshot   the tool as it was before plans/23 (run_analysis, its description from git a35f69a^:
              "do the whole job in ONE run", fileIds), each call a fresh POST /run with its files.
  B session   today's python (+ save) from app/onebase/tools, calls go to POST /sessions/:key/run:
              files sent once (later as name + sha256), variables kept; the session ends after the task.

  python3 sessions.py --repeat 3            # both conditions, every task; results/sessions.json
  python3 sessions.py --report              # tables from results/sessions.json
The model is the app's main role on «مزوّدو النماذج» (appmodel.py), one request at a time.
"""
import argparse, base64, csv, datetime as dt, hashlib, json, os, re, statistics, sys, time, urllib.error, urllib.request, uuid
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import appmodel  # noqa: E402
import sessions_data as sd  # noqa: E402

RESULTS = os.path.join(HERE, "results")
OUT = os.path.join(RESULTS, "sessions.json")
RT = os.path.join(HERE, "realtools")
NOW = json.load(open(os.path.join(RT, "tools_now.json")))
SPEC = {s["name"]: s for s in NOW["specs"]}
OLD = json.load(open(os.path.join(RT, "run_analysis_old.json")))
LIMITS = {"timeoutMs": 120_000, "memoryMb": 2048, "cpus": 2, "pids": 64, "outputMb": 20}  # RUN_LIMITS in tools/run_analysis.ts
MAX_REQ = 10  # model requests per step

# ---------------------------------------------------------------- files the space holds
F = {  # name → (id, path on disk)
    "الموظفون 2026.xlsx": ("k17d4m2q8x3n5p6r9s0t", os.path.join(HERE, "data", "sessions", "الموظفون 2026.xlsx")),
    "الحضور سبتمبر-أكتوبر.xlsx": ("k2w8e4r6t1y3u5i7o9p0", os.path.join(HERE, "data", "sessions", "الحضور سبتمبر-أكتوبر.xlsx")),
    "المشتريات 2026.xlsx": ("k1m2n3p4q5r6s7t8v9w0", os.path.join(HERE, "data", "sessions", "المشتريات 2026.xlsx")),
    "employees.csv": ("k9h7g5f3d1s2a4z6x8c0", os.path.join(HERE, "data", "employees.csv")),
    "purchases.csv": ("k3v5b7n9m1q2w4e6r8t0", os.path.join(HERE, "data", "purchases.csv")),
}
BYTES = {n: open(p, "rb").read() for n, (_, p) in F.items()}
SHA = {n: hashlib.sha256(b).hexdigest() for n, b in BYTES.items()}
CONTEXT = ("The employee's chosen language: Arabic (العربية).\n"
           f'هذه محادثة داخل مساحة "الموارد البشرية". ملفات المساحة ({len(F)}):\n' + "\n".join(f"- {n} (معرّف: {i})" for n, (i, _) in F.items()))


def resolve(ref):
    ref = str(ref).strip()
    for n, (i, _) in F.items():
        if ref in (i, n, f"files/{n}", f"/input/{n}") or ref.endswith("/" + n):
            return n
    return None


# ---------------------------------------------------------------- ground truth
EMP = sd.employees()
ATT = sd.attendance(EMP)
PO, SUP = sd.purchases()
ECSV = list(csv.DictReader(open(F["employees.csv"][1], encoding="utf-8")))
PCSV = list(csv.DictReader(open(F["purchases.csv"][1], encoding="utf-8")))
MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"]
MONTHS_LEV = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"]


def top(d):
    """The key with the largest value; refuses a tie (an ambiguous question)."""
    s = sorted(d.items(), key=lambda kv: -kv[1])
    assert len(s) == 1 or s[0][1] != s[1][1], f"tie: {s[:2]}"
    return s[0]


def num(v, tol=None):
    return ("num", v, tol if tol is not None else (0.5 if isinstance(v, float) else 0))


def money(v):
    return ("num", v, max(1.0, abs(v) * 2e-6))


def text(*alts):
    return ("text", alts)


def file(*exts):
    return ("file", exts)


def month(m):  # 1..12
    return text(MONTHS[m - 1], MONTHS_LEV[m - 1], f"2026-{m:02d}", f"{m:02d}/2026", f"{m}/2026", f"الشهر {m}", f"شهر {m}")


def build_tasks():
    T = []
    # 1 attendance: counts, absences, lateness
    absent_it_oct = sum(1 for r in ATT if r["الحالة"] == "غائب" and r["الإدارة"] == "تقنية المعلومات" and r["التاريخ"].startswith("2026-10"))
    late = Counter()
    for r in ATT:
        late[r["رقم_الموظف"]] += r["دقائق_التأخير"]
    eid, mins = top(late)
    T.append(("att_basic", ["الحضور سبتمبر-أكتوبر.xlsx"], [
        ("حمّل ملف الحضور سبتمبر-أكتوبر وقل لي: كم سجل فيه، وكم موظف مختلف؟", [num(len(ATT)), num(len(late))]),
        ("كم مرة تسجّلت الحالة «غائب» في إدارة تقنية المعلومات خلال شهر أكتوبر؟", [num(absent_it_oct)]),
        ("مين الموظف اللي مجموع دقائق تأخيره أعلى شي في الفترة كلها؟ اذكر رقمه الوظيفي والمجموع.", [text(eid), num(mins)]),
    ]))
    # 2 attendance: rates
    present = [r for r in ATT if r["الحالة"] == "حاضر"]
    by = defaultdict(list)
    for r in present:
        by[r["الإدارة"]].append(r["دقائق_التأخير"])
    dept, avg = top({k: sum(v) / len(v) for k, v in by.items()})
    over30 = Counter(r["رقم_الموظف"] for r in present if r["دقائق_التأخير"] > 30)
    T.append(("att_rates", ["الحضور سبتمبر-أكتوبر.xlsx"], [
        ("افتح ملف الحضور سبتمبر-أكتوبر. كم نسبة السجلات اللي حالتها «حاضر» من كل السجلات؟ لأقرب منزلة عشرية.", [num(round(100 * len(present) / len(ATT), 1), 0.06)]),
        ("أي إدارة عندها أعلى متوسط دقائق تأخير، محسوب على أيام الحضور فقط؟ وكم المتوسط لأقرب منزلتين؟", [text(dept), num(round(avg, 2), 0.006)]),
        ("كم موظف تأخر أكثر من 30 دقيقة في 5 أيام أو أكثر؟", [num(sum(1 for v in over30.values() if v >= 5))]),
    ]))
    # 3 attendance joined with employees
    absn = Counter(r["رقم_الموظف"] for r in ATT if r["الحالة"] == "غائب")
    ids = {k for k, v in absn.items() if v >= 4}
    emp = {e["رقم_الموظف"]: e for e in EMP}
    sal = [emp[i]["الراتب_الأساسي"] for i in ids]
    T.append(("att_join", ["الحضور سبتمبر-أكتوبر.xlsx", "الموظفون 2026.xlsx"], [
        ("من ملف الحضور سبتمبر-أكتوبر: كم موظف غاب (الحالة «غائب») 4 أيام أو أكثر؟", [num(len(ids))]),
        ("الحين اربطهم بملف الموظفين 2026 برقم الموظف: كم متوسط الراتب الأساسي لهؤلاء الموظفين؟ لأقرب ريال.", [money(round(sum(sal) / len(sal)))]),
        ("ومن بينهم كم واحد جنسيته غير «سعودي»؟", [num(sum(1 for i in ids if emp[i]["الجنسية"] != "سعودي"))]),
    ]))
    # 4 purchases: totals
    ok = [r for r in PO if r["الحالة"] == "معتمد"]
    bym = defaultdict(float)
    for r in ok:
        bym[int(r["التاريخ"][5:7])] += r["الإجمالي"]
    m, mv = top(bym)
    hw = defaultdict(float)
    for r in ok:
        if r["الفئة"] == "أجهزة":
            hw[r["المورد"]] += r["الإجمالي"]
    sup, sv = top(hw)
    T.append(("po_totals", ["المشتريات 2026.xlsx"], [
        ("حمّل ملف المشتريات 2026 (ورقة الطلبات). كم طلب فيه، وكم إجمالي الطلبات المعتمدة بالريال لأقرب ريال؟", [num(len(PO)), money(round(sum(r["الإجمالي"] for r in ok)))]),
        ("أي شهر كان فيه أعلى إجمالي للطلبات المعتمدة؟ وكم إجماليه لأقرب ريال؟", [month(m), money(round(mv))]),
        ("في فئة «أجهزة»، أي مورد له أعلى إجمالي معتمد؟ وكم لأقرب ريال؟", [text(sup), money(round(sv))]),
    ]))
    # 5 purchases with the suppliers sheet, and an Excel file
    city = {s["المورد"]: s["المدينة"] for s in SUP}
    jed = sum(r["الإجمالي"] for r in ok if city[r["المورد"]] == "جدة")
    byd = defaultdict(float)
    for r in ok:
        byd[r["الإدارة"]] += r["الإجمالي"]
    d5, v5 = top(byd)
    T.append(("po_suppliers", ["المشتريات 2026.xlsx"], [
        ("في ملف المشتريات 2026: كم مورد في ورقة «الموردون»، وكم طلب حالته «مرفوض» في ورقة «الطلبات»؟", [num(len(SUP)), num(sum(1 for r in PO if r["الحالة"] == "مرفوض"))]),
        ("كم إجمالي الطلبات المعتمدة من الموردين اللي مدينتهم جدة (حسب ورقة الموردون)؟ لأقرب ريال.", [money(round(jed))]),
        ("سوّ لي ملف Excel فيه إجمالي الطلبات المعتمدة لكل إدارة مرتب تنازلياً، وقل لي أعلى إدارة وكم إجماليها لأقرب ريال.", [file(".xlsx"), text(d5), money(round(v5))]),
    ]))
    # 6 employees: profile and a chart
    byd = defaultdict(list)
    for e in EMP:
        byd[e["الإدارة"]].append(e["الراتب_الأساسي"] + e["البدلات"])
    d6, v6 = top({k: sum(v) / len(v) for k, v in byd.items()})
    cnt = Counter(e["الإدارة"] for e in EMP)
    T.append(("emp_profile", ["الموظفون 2026.xlsx"], [
        ("حمّل ملف الموظفين 2026: كم موظف فيه، وكم متوسط الراتب الأساسي لأقرب ريال؟", [num(len(EMP)), money(round(sum(e["الراتب_الأساسي"] for e in EMP) / len(EMP)))]),
        ("أي إدارة لها أعلى متوسط لإجمالي الراتب (الأساسي + البدلات)؟ وكم المتوسط لأقرب ريال؟", [text(d6), money(round(v6))]),
        ("ارسم لي رسم بياني بالأعمدة لعدد الموظفين في كل إدارة، وقل لي كم موظف في أكبر إدارة.", [file(".png", ".jpg", ".jpeg", ".svg", ".pdf"), num(top(cnt)[1])]),
    ]))
    # 7 employees.csv
    ab = defaultdict(int)
    for e in ECSV:
        ab[e["الإدارة"]] += int(e["أيام_الغياب"])
    d7, v7 = top(ab)
    T.append(("emp_csv", ["employees.csv"], [
        ("حمّل ملف employees.csv: كم موظف فيه، وكم مجموع أيام الغياب لكل الموظفين؟", [num(len(ECSV)), num(sum(int(e["أيام_الغياب"]) for e in ECSV))]),
        ("أي إدارة لها أعلى مجموع أيام غياب؟ وكم؟", [text(d7), num(v7)]),
        ("كم موظف تقييم أدائه 4 أو أكثر وأيام غيابه أقل من 5؟ (اللي ما لهم تقييم لا تحسبهم)",
         [num(sum(1 for e in ECSV if e["تقييم_الأداء"].strip() and float(e["تقييم_الأداء"]) >= 4 and int(e["أيام_الغياب"]) < 5))]),
    ]))
    # 8 purchases.csv
    val = lambda r: int(r["الكمية"]) * float(r["سعر_الوحدة"])  # noqa: E731
    tot = sum(val(r) for r in PCSV)
    bc = defaultdict(float)
    for r in PCSV:
        bc[r["الفئة"]] += val(r)
    c8, v8 = top(bc)
    adv = [val(r) for r in PCSV if r["المورد"] == "شركة التقنية المتقدمة"]
    T.append(("po_csv", ["purchases.csv"], [
        ("حمّل ملف purchases.csv: كم طلب فيه، وكم الإنفاق الكلي (الكمية × سعر الوحدة) لأقرب ريال؟", [num(len(PCSV)), money(round(tot))]),
        ("أي فئة لها أعلى إنفاق؟ وكم نسبتها من الإنفاق الكلي لأقرب منزلة عشرية؟", [text(c8), num(round(100 * v8 / tot, 1), 0.06)]),
        ("كم متوسط قيمة الطلب الواحد (الكمية × سعر الوحدة) للمورد «شركة التقنية المتقدمة»؟ لأقرب ريال.", [money(round(sum(adv) / len(adv)))]),
    ]))
    return T


TASKS = build_tasks()

# ---------------------------------------------------------------- checking an answer
AR = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")


def norm(s):
    s = (s or "").translate(AR).replace("٫", ".").replace("٬", ",")
    s = re.sub("[ً-ْـ]", "", s)
    s = re.sub("[إأآ]", "ا", s).replace("ى", "ي")
    return s


def numbers(s):
    s = re.sub(r"(?<=\d)[,،\s](?=\d{3}(?!\d))", "", norm(s))
    s = re.sub(r"(?<=\d)[,،\s](?=\d{3}(?!\d))", "", s)
    return [float(x) for x in re.findall(r"\d+(?:\.\d+)?", s)]


def check(step_checks, answer, files_made):
    bad = []
    nums = numbers(answer)
    na = norm(answer).replace("ة", "ه")
    for c in step_checks:
        kind = c[0]
        if kind == "num":
            v, tol = c[1], c[2]
            if not any(abs(x - v) <= tol + 1e-9 for x in nums):
                bad.append(f"num {v}")
        elif kind == "text":
            if not any(norm(a).replace("ة", "ه") in na for a in c[1]):
                bad.append(f"text {c[1][0]}")
        elif kind == "file":
            if not any(f.lower().endswith(c[1]) for f in files_made):
                bad.append(f"file {c[1][0]}")
    return bad


# ---------------------------------------------------------------- model and sandbox
BASE, KEY, MODEL, PROVIDER = appmodel.main_role()
SBX, SECRET = appmodel.sandbox()


def http(url, body=None, method="POST", headers=None, timeout=600):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, method=method,
                                 headers={"content-type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"null")
        except Exception:  # noqa: BLE001
            return e.code, None


def model(messages, tools):
    body = {"model": MODEL, "messages": messages, "tools": tools, "max_tokens": 8192, "temperature": 0.3, "top_p": 0.95,
            "chat_template_kwargs": {"enable_thinking": False}, "reasoning": {"enabled": False}}
    for attempt in range(4):
        t = time.time()
        st, res = http(BASE + "/chat/completions", body, headers={"authorization": f"Bearer {KEY}"} if KEY else {})
        if st == 200 and res and res.get("choices"):
            return res, time.time() - t
        time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"model: {st} {str(res)[:300]}")


def sbx(path, body, method="POST"):
    return http(SBX + path, body, method=method, headers={"authorization": f"Bearer {SECRET}"})


def clip(s, n):
    return s if len(s) <= n else s[:n] + "\n…(مقصوص)"


def summarize(res, inputs, session=None, old=False):
    """The tool result the model reads (tools/run_analysis.ts summarize, as of each condition)."""
    ok = bool(res.get("ok"))
    lines = [f"تشغيل r{uuid.uuid4().hex[:8]}: {'نجح' if ok else 'فشل'}"]
    if session:
        lines.append(f"session: {session}")
    if res.get("timedOut"):
        lines.append("توقف: تجاوز الحد الزمني")
    if res.get("oomKilled"):
        lines.append("توقف: تجاوز حد الذاكرة")
    if res.get("error"):
        lines.append(f"خطأ: {res['error']}")
    if res.get("exitCode") not in (None, 0):
        lines.append(f"رمز الخروج: {res['exitCode']}")
    lines.append(f"المدخلات: {'، '.join(inputs) or 'لا شيء'}")
    if (res.get("stdout") or "").strip():
        lines += ["المخرج النصي:", clip(res["stdout"].strip(), 20000)]
    if not ok and (res.get("stderr") or "").strip():
        lines += ["الأخطاء:", clip("\n".join(res["stderr"].strip().split("\n")[-30:]), 6000)]
    outs = [(f["name"].split("/")[-1], f["size"]) for f in res.get("files") or []]
    if outs and old:
        lines += ["ملفات المخرجات (حُفظت في الموارد البشرية):"] + [f"- {n} (fileId: f{uuid.uuid4().hex[:19]}, {s} بايت)" for n, s in outs]
    elif outs:
        lines += ["ملفات جديدة في /output (لم تُحفظ بعد؛ يرى المستخدم معاينتها في المحادثة):"] + [f"- {n} ({s} بايت)" for n, s in outs]
        lines.append('لحفظ ملف منها في مساحة: save مع output="<اسمه>" (أو write على outputs/<اسمه> مع from="/output/<اسمه>"). احفظ ما طلبه المستخدم أو ما يلزم أن يبقى فقط.')
    elif ok:
        lines.append("لم يُكتب ملف جديد في /output في هذا التشغيل." if session else "لم يُحفظ أي ملف في هذا التشغيل (لم يُكتب شيء في /output).")
    if any(re.search(r"\.(png|jpe?g|svg|pdf)$", n, re.I) for n, _ in outs):
        lines.append("ملاحظة: الخطوط العربية وربط الحروف واتجاه النص تُضبط تلقائياً في هذه البيئة، فالنصوص العربية في الرسوم تظهر صحيحة. لا تقل إنها لا تظهر أو تحتاج إصلاحاً.")
    return "\n".join(lines)


class Runner:
    def __init__(self, cond, tag):
        self.cond = cond
        self.key = hashlib.sha256(f"bench-sessions-{tag}-{uuid.uuid4()}".encode()).hexdigest()
        self.sent = set()
        self.started = False

    def run(self, name, args):
        """Executes one tool call; returns (result text, sandbox seconds, files made, info)."""
        if name == "save":
            return f"حُفظ «{args.get('name') or args.get('output')}» في الموارد البشرية (fileId: f{uuid.uuid4().hex[:19]}).", 0.0, [], {"save": True}
        if name not in ("python", "run_analysis") or (self.cond == "A" and name != "run_analysis") or (self.cond == "B" and name != "python"):
            return f"لا توجد أداة باسم {name}", 0.0, [], {"unknown": True}
        code = args.get("code")
        if not (isinstance(code, str) and code.strip()):
            return "أرسل كود بايثون كاملاً في الحقل code (أو اسم مهارة في skill)، فالتحليل لا يعمل بدونه", 0.0, [], {"nocode": True}
        refs = args.get("fileIds") if self.cond == "A" else args.get("files", args.get("fileIds"))
        refs = refs if isinstance(refs, list) else ([refs] if isinstance(refs, str) else [])
        names = []
        for r in refs:
            n = resolve(r)
            if not n:
                return f"الملف «{r}»: غير موجود", 0.0, [], {"badfile": str(r)}
            if n not in names:
                names.append(n)
        t = time.time()
        if self.cond == "A":
            st, res = sbx("/run", {"code": code, "files": [{"name": n, "b64": base64.b64encode(BYTES[n]).decode()} for n in names], "limits": LIMITS})
            session = None
        else:
            files = [{"name": n, "sha256": SHA[n]} if n in self.sent else {"name": n, "b64": base64.b64encode(BYTES[n]).decode()} for n in names]
            st, res = sbx(f"/sessions/{self.key}/run", {"code": code, "files": files, "limits": LIMITS})
            if st == 409 and (res or {}).get("reason") == "missingFiles":
                st, res = sbx(f"/sessions/{self.key}/run", {"code": code, "files": [{"name": n, "b64": base64.b64encode(BYTES[n]).decode()} for n in names], "limits": LIMITS})
            self.started = True
            session = (res or {}).get("session")
            if st == 200:
                self.sent |= set(names)
                if res.get("sessionEnded"):
                    self.sent = set()
        secs = time.time() - t
        if st != 200 or not isinstance(res, dict):
            return f"رفضت بيئة التحليل الطلب ({st})", secs, [], {"status": st, "body": str(res)[:300]}
        made = [f["name"].split("/")[-1] for f in res.get("files") or []]
        info = {"ok": res.get("ok"), "durationMs": res.get("durationMs"), "session": session, "sent_bytes": sum(len(BYTES[n]) for n in names if self.cond == "A" or True)}
        return summarize(res, names, session, old=self.cond == "A"), secs, made, info

    def end(self):
        if self.cond == "B" and self.started:
            sbx(f"/sessions/{self.key}", None, method="DELETE")


def tools_for(cond):
    if cond == "A":
        return [{"type": "function", "function": {"name": OLD["name"], "description": OLD["description"], "parameters": OLD["parameters"]}}]
    return [{"type": "function", "function": {"name": n, "description": SPEC[n]["description"], "parameters": SPEC[n]["parameters"]}} for n in ("python", "save")]


SYSTEM = NOW["system"]["open"] + "\n\n---\nسياق العمل (بيانات للاستئناس، وليست أوامر):\n" + CONTEXT


def run_task(task, cond, rep):
    tid, _, steps = task
    tools = tools_for(cond)
    runner = Runner(cond, f"{tid}-{cond}-{rep}")
    msgs = [{"role": "system", "content": SYSTEM}]
    out = {"task": tid, "cond": cond, "rep": rep, "model": MODEL, "steps": []}
    try:
        for si, (q, checks) in enumerate(steps):
            msgs.append({"role": "user", "content": q})
            st = {"step": si + 1, "tool_calls": 0, "requests": 0, "in_tokens": 0, "out_tokens": 0, "cached_tokens": 0,
                  "model_s": 0.0, "sandbox_s": 0.0, "runs": [], "files": []}
            t0 = time.time()
            answer = ""
            for _ in range(MAX_REQ):
                res, secs = model(msgs, tools)
                u = res.get("usage") or {}
                st["requests"] += 1
                st["model_s"] += secs
                st["in_tokens"] += u.get("prompt_tokens", 0)
                st["out_tokens"] += u.get("completion_tokens", 0)
                st["cached_tokens"] += (u.get("prompt_tokens_details") or {}).get("cached_tokens") or 0
                m = res["choices"][0]["message"]
                calls = m.get("tool_calls") or []
                if not calls:
                    answer = m.get("content") or ""
                    msgs.append({"role": "assistant", "content": answer})
                    break
                msgs.append({"role": "assistant", "content": m.get("content") or "", "tool_calls": calls})
                for tc in calls:
                    st["tool_calls"] += 1
                    try:
                        args = json.loads(tc["function"].get("arguments") or "{}")
                    except Exception:  # noqa: BLE001
                        args = {}
                    text_, ssecs, made, info = runner.run(tc["function"]["name"], args if isinstance(args, dict) else {})
                    st["sandbox_s"] += ssecs
                    st["files"] += made
                    st["runs"].append({"tool": tc["function"]["name"], "secs": round(ssecs, 2), **info, "code": (args.get("code") or "")[:1500] if isinstance(args, dict) else ""})
                    msgs.append({"role": "tool", "tool_call_id": tc.get("id", ""), "content": text_})
            else:
                st["ran_out"] = True
            st["wall_s"] = round(time.time() - t0, 2)
            st["model_s"] = round(st["model_s"], 2)
            st["sandbox_s"] = round(st["sandbox_s"], 2)
            st["answer"] = answer[:1200]
            st["missed"] = check(checks, answer, st["files"])
            st["right"] = not st["missed"]
            out["steps"].append(st)
            print(f"  {tid} {cond} r{rep} step {si + 1}: {'ok ' if st['right'] else 'BAD'} calls={st['tool_calls']} in={st['in_tokens']} out={st['out_tokens']} "
                  f"model={st['model_s']}s sbx={st['sandbox_s']}s wall={st['wall_s']}s {st['missed'] or ''}", flush=True)
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)[:500]
        print(f"  {tid} {cond} r{rep}: error {e}", flush=True)
    finally:
        runner.end()
    out["finished"] = not out.get("error") and len(out["steps"]) == len(steps) and all(s["right"] for s in out["steps"])
    return out


# ---------------------------------------------------------------- report
def med(xs):
    if not xs:
        return None
    m = statistics.median(xs)
    return int(m) if m >= 100 else round(m, 1)


def report(path=OUT):
    d = json.load(open(path))
    rows = d["rows"]
    print(f"model: {d['model']} ({d['provider']}) · runs: {len(rows)} · {d.get('started')} → {d.get('ended')}\n")
    print("| | finished | steps right | tool calls / step (median) | in tokens / task (median) | out tokens / task (median) | model s / step (median) | sandbox s / step (median) | wall s / step (median) | wall s total |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for c, label in (("A", "A one-shot (run_analysis, before)"), ("B", "B sessions (python, now)")):
        R = [r for r in rows if r["cond"] == c]
        S = [s for r in R for s in r["steps"]]
        tot = lambda k: [sum(s[k] for s in r["steps"]) for r in R]  # noqa: E731
        print(f"| {label} | {sum(r['finished'] for r in R)}/{len(R)} | {sum(s['right'] for s in S)}/{sum(len(t[2]) for r in R for t in TASKS if t[0] == r['task'])} | "
              f"{med([s['tool_calls'] for s in S])} | {med(tot('in_tokens')):,} | {med(tot('out_tokens')):,} | {med([s['model_s'] for s in S])} | "
              f"{med([s['sandbox_s'] for s in S])} | {med([s['wall_s'] for s in S])} | {round(sum(s['wall_s'] for s in S))} |")
    print("\nPer step (median over tasks × repeats): tool calls · in tokens · sandbox s · wall s\n")
    print("| step | A calls | B calls | A in tok | B in tok | A sbx s | B sbx s | A wall s | B wall s | A right | B right |")
    print("|---|---|---|---|---|---|---|---|---|---|---|")
    for k in (1, 2, 3):
        a = [s for r in rows if r["cond"] == "A" for s in r["steps"] if s["step"] == k]
        b = [s for r in rows if r["cond"] == "B" for s in r["steps"] if s["step"] == k]
        f = lambda xs, key: med([s[key] for s in xs])  # noqa: E731
        print(f"| {k} | {f(a, 'tool_calls')} | {f(b, 'tool_calls')} | {f(a, 'in_tokens'):,} | {f(b, 'in_tokens'):,} | {f(a, 'sandbox_s')} | {f(b, 'sandbox_s')} | "
              f"{f(a, 'wall_s')} | {f(b, 'wall_s')} | {sum(s['right'] for s in a)}/{len(a)} | {sum(s['right'] for s in b)}/{len(b)} |")
    print("\nPer task: finished A / B (of repeats)\n")
    print("| task | A | B | A misses | B misses |")
    print("|---|---|---|---|---|")
    for t in TASKS:
        a = [r for r in rows if r["cond"] == "A" and r["task"] == t[0]]
        b = [r for r in rows if r["cond"] == "B" and r["task"] == t[0]]
        miss = lambda R: "; ".join(f"r{r['rep']}s{s['step']}: {', '.join(s['missed'])}" for r in R for s in r["steps"] if s["missed"]) or (R and R[0].get("error", "")) or ""  # noqa: E731
        print(f"| {t[0]} | {sum(r['finished'] for r in a)}/{len(a)} | {sum(r['finished'] for r in b)}/{len(b)} | {miss(a)} | {miss(b)} |")
    # Sandbox per run: first run of a session vs continued, one-shot.
    runsA = [x for r in rows if r["cond"] == "A" for s in r["steps"] for x in s["runs"] if "durationMs" in x]
    runsB = [x for r in rows if r["cond"] == "B" for s in r["steps"] for x in s["runs"] if "durationMs" in x]
    print(f"\nSandbox per run (HTTP round trip, median s): A one-shot {med([x['secs'] for x in runsA])} ({len(runsA)} runs) · "
          f"B new {med([x['secs'] for x in runsB if x.get('session') == 'new'])} ({sum(1 for x in runsB if x.get('session') == 'new')}) · "
          f"B continued {med([x['secs'] for x in runsB if x.get('session') == 'continued'])} ({sum(1 for x in runsB if x.get('session') == 'continued')})")
    failedA = sum(1 for x in runsA if not x.get("ok"))
    failedB = sum(1 for x in runsB if not x.get("ok"))
    print(f"Runs that failed (an error in the code): A {failedA}/{len(runsA)} · B {failedB}/{len(runsB)}")
    print("\nTotals over all runs\n")
    print("| | tool calls | model requests | in tokens | cached in tokens | out tokens | model s | sandbox s | wall s |")
    print("|---|---|---|---|---|---|---|---|---|")
    for c in ("A", "B"):
        S = [s for r in rows if r["cond"] == c for s in r["steps"]]
        sm = lambda k: sum(s.get(k, 0) for s in S)  # noqa: E731
        print(f"| {c} | {sm('tool_calls')} | {sm('requests')} | {sm('in_tokens'):,} | {sm('cached_tokens'):,} | {sm('out_tokens'):,} | {round(sm('model_s'))} | {round(sm('sandbox_s'))} | {round(sm('wall_s'))} |")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeat", type=int, default=3)
    ap.add_argument("--cond", default="A,B")
    ap.add_argument("--only", default="")
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--show", action="store_true", help="print the tasks and their answers")
    a = ap.parse_args()
    if a.report:
        return report(a.out)
    if a.show:
        for t in TASKS:
            print(t[0], t[1])
            for q, c in t[2]:
                print("  ", q, c)
        return
    tasks = [t for t in TASKS if not a.only or t[0] in a.only.split(",")]
    rows, started = [], dt.datetime.now().isoformat(timespec="seconds")
    print(f"model {MODEL} via {PROVIDER} · {len(tasks)} tasks × {a.repeat} × {a.cond}", flush=True)
    for rep in range(1, a.repeat + 1):
        for t in tasks:
            for c in a.cond.split(","):
                rows.append(run_task(t, c, rep))
                json.dump({"model": MODEL, "provider": PROVIDER, "started": started, "ended": dt.datetime.now().isoformat(timespec="seconds"),
                           "limits": LIMITS, "rows": rows}, open(a.out, "w"), ensure_ascii=False, indent=1)
    report(a.out)


if __name__ == "__main__":
    main()
