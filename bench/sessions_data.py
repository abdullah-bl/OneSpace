"""Data for bench/sessions.py: three Arabic Excel files of a few thousand rows (employees, attendance,
purchases with a suppliers sheet), made from a fixed seed. The rows are made here in plain Python
(the answers are computed from them); the .xlsx files are written by the sandbox runner (it has
pandas + openpyxl, this host's python doesn't).

  python3 sessions_data.py        # writes data/sessions/*.xlsx (once; the files are committed)
"""
import base64, datetime as dt, json, os, random, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "data", "sessions")

DEPTS = ["المالية", "الموارد البشرية", "تقنية المعلومات", "المشتريات", "الشؤون القانونية", "خدمة العملاء", "التخطيط الاستراتيجي", "الخدمات المساندة"]
FIRST_M = ["أحمد", "محمد", "خالد", "فهد", "عبدالله", "سلطان", "ماجد", "تركي", "ناصر", "سعود", "بندر", "فيصل", "عمر", "يوسف", "إبراهيم", "علي", "حمد", "راشد", "منصور", "طلال"]
FIRST_F = ["نورة", "سارة", "لمى", "ريم", "هيفاء", "منى", "العنود", "دانة", "أمل", "هند", "جواهر", "مها", "شهد", "رهف", "غادة", "بشرى", "أسماء", "وعد", "لطيفة", "عبير"]
LAST = ["الشهري", "القحطاني", "العتيبي", "الحربي", "الدوسري", "الغامدي", "الزهراني", "المطيري", "السبيعي", "الشمري", "العنزي", "المالكي", "البقمي", "السهلي", "الرشيدي", "العمري", "الجهني", "الثبيتي", "اليامي", "الخالدي"]
NATS = ["سعودي"] * 7 + ["مصري", "أردني", "هندي", "باكستاني", "فلبيني", "سوداني"]
CATS = ["أجهزة", "برمجيات", "أثاث", "قرطاسية", "خدمات صيانة", "تدريب", "سفر"]
CITIES = ["الرياض", "جدة", "الدمام", "مكة المكرمة", "المدينة المنورة"]
SUPPLIERS = ["شركة التقنية المتقدمة", "مؤسسة الأثاث الحديث", "شركة الحلول الذكية", "مؤسسة النخبة للقرطاسية", "شركة الخليج للتوريدات", "مؤسسة الإتقان للصيانة",
             "شركة المدار للبرمجيات", "شركة رواد التدريب", "مؤسسة السفر الذهبي", "شركة البيان للتجهيزات", "شركة أفق الأعمال", "مؤسسة الواحة التجارية",
             "شركة الريادة للأنظمة", "مؤسسة الجزيرة للتجارة", "شركة مسار للخدمات", "شركة النور للأجهزة", "مؤسسة الصفوة", "شركة المستقبل الرقمي",
             "مؤسسة التميز للأثاث", "شركة البحر الأحمر للتوريد", "شركة الشرقية للحلول", "مؤسسة الإبداع للتدريب"]
STATUS = ["معتمد"] * 7 + ["مرفوض", "قيد المراجعة"]


def employees():
    r = random.Random(2301)
    rows = []
    for i in range(1500):
        f = r.random() < 0.38
        grade = r.randint(5, 15)
        rows.append({
            "رقم_الموظف": f"E{2000 + i}",
            "الاسم": f"{r.choice(FIRST_F if f else FIRST_M)} {r.choice(LAST)}",
            "الجنس": "أنثى" if f else "ذكر",
            "الجنسية": r.choice(NATS),
            "الإدارة": r.choices(DEPTS, weights=[14, 9, 18, 8, 5, 22, 6, 18])[0],
            "المرتبة": grade,
            "تاريخ_التعيين": dt.date(r.randint(2008, 2026), r.randint(1, 12), r.randint(1, 28)).isoformat(),
            "الراتب_الأساسي": int(round((3000 + grade * 1100 + r.randint(-800, 1500)) / 50) * 50),
            "البدلات": int(round(r.uniform(0.15, 0.35) * (3000 + grade * 1100) / 10) * 10),
        })
    return rows


def workdays():
    d, out = dt.date(2026, 9, 1), []
    while d <= dt.date(2026, 10, 31):
        if d.weekday() not in (4, 5):  # Friday, Saturday
            out.append(d)
        d += dt.timedelta(days=1)
    return out


def attendance(emps):
    r = random.Random(2302)
    people = r.sample(emps, 150)
    rows = []
    for p in people:
        lateness = r.choice([2, 5, 8, 12, 20, 35])  # each person's habit
        absent = r.choice([0.01, 0.02, 0.04, 0.07])
        for d in workdays():
            x = r.random()
            if x < absent:
                status, cin, cout, late = "غائب", None, None, 0
            elif x < absent + 0.03:
                status, cin, cout, late = "إجازة", None, None, 0
            else:
                late = max(0, int(r.expovariate(1 / lateness)) - 3) if r.random() < 0.6 else 0
                start = dt.datetime(2026, 1, 1, 7, 30) + dt.timedelta(minutes=late - (r.randint(0, 15) if late == 0 else 0))
                end = start + dt.timedelta(hours=8, minutes=r.randint(-20, 40))
                status, cin, cout = "حاضر", start.strftime("%H:%M"), end.strftime("%H:%M")
            rows.append({"رقم_الموظف": p["رقم_الموظف"], "الاسم": p["الاسم"], "الإدارة": p["الإدارة"], "التاريخ": d.isoformat(),
                         "الحالة": status, "وقت_الدخول": cin, "وقت_الخروج": cout, "دقائق_التأخير": late})
    return rows


def purchases():
    r = random.Random(2303)
    sups = [{"المورد": s, "المدينة": r.choice(CITIES), "التصنيف": r.choice(["أ", "ب", "ج"])} for s in SUPPLIERS]
    price = {"أجهزة": (900, 9000), "برمجيات": (300, 12000), "أثاث": (250, 4000), "قرطاسية": (5, 120), "خدمات صيانة": (500, 15000), "تدريب": (1500, 25000), "سفر": (800, 9000)}
    rows = []
    for i in range(4000):
        cat = r.choice(CATS)
        lo, hi = price[cat]
        q = r.randint(1, 40) if cat not in ("تدريب", "خدمات صيانة") else r.randint(1, 5)
        u = round(r.uniform(lo, hi), 2)
        d = dt.date(2026, 1, 1) + dt.timedelta(days=r.randint(0, 303))
        rows.append({"رقم_الطلب": f"PO-{26000 + i}", "التاريخ": d.isoformat(), "الإدارة": r.choice(DEPTS), "الفئة": cat,
                     "المورد": r.choice(SUPPLIERS), "الكمية": q, "سعر_الوحدة": u, "الإجمالي": round(q * u, 2), "الحالة": r.choice(STATUS)})
    return rows, sups


FILES = {
    "الموظفون 2026.xlsx": lambda: {"الموظفون": employees()},
    "الحضور سبتمبر-أكتوبر.xlsx": lambda: {"الحضور": attendance(employees())},
    "المشتريات 2026.xlsx": lambda: dict(zip(["الطلبات", "الموردون"], purchases())),
}

WRITE = """
import json, pandas as pd
sheets = json.load(open('/input/rows.json'))
with pd.ExcelWriter('/output/out.xlsx', engine='openpyxl') as w:
    for name, rows in sheets.items():
        df = pd.DataFrame(rows)
        for c in df.columns:
            if c == 'التاريخ' or c.startswith('تاريخ'):
                df[c] = pd.to_datetime(df[c])
        df.to_excel(w, sheet_name=name, index=False)
print('ok')
"""


def write_xlsx(url, secret, name, sheets):
    body = {"code": WRITE, "files": [{"name": "rows.json", "b64": base64.b64encode(json.dumps(sheets, ensure_ascii=False).encode()).decode()}],
            "limits": {"timeoutMs": 120000, "memoryMb": 2048, "outputMb": 20}}
    req = urllib.request.Request(url + "/run", data=json.dumps(body).encode(), headers={"content-type": "application/json", "authorization": f"Bearer {secret}"})
    res = json.loads(urllib.request.urlopen(req, timeout=300).read())
    assert res.get("ok"), res.get("stderr") or res.get("error")
    f = next(f for f in res["files"] if f["name"].endswith("out.xlsx"))
    open(os.path.join(OUT, name), "wb").write(base64.b64decode(f["b64"]))
    print(name, f["size"], "bytes", {k: len(v) for k, v in sheets.items()})


if __name__ == "__main__":
    from appmodel import sandbox
    os.makedirs(OUT, exist_ok=True)
    url, secret = sandbox()
    for name, make in FILES.items():
        write_xlsx(url, secret, name, make())
