"""Writes the "where OneSpace sits" diagram into both pages, between <!-- diagram:start --> and
<!-- diagram:end -->: a wide drawing and a narrow (mobile) one, in Arabic (mirrored) and English.
Not needed to serve the site. Edit the labels or layout here, then run:  python3 diagram.py
No xmlns: inline SVG in HTML doesn't need it, and the pages carry no outside URLs."""
import os, re, sys
from html import escape

L = {
    "en": dict(
        aria="Diagram: OneSpace in the centre. People (employees, space managers, the administrator) sign in through your single sign-on. OneSpace reads from and writes to your databases, internal systems with an API, and MCP servers, as far as the administrator allows; it reads files uploaded to spaces; email is coming soon. Below it, models run on your own GPU server or at a hosted provider.",
        people="People", rows=["Employees", "Space managers", "Administrator"], sso=["Sign in with your", "single sign-on"], sso1="Sign in with your single sign-on",
        center="OneSpace", lines=["Spaces, files, assistant", "Permissions checked in code", "Audit log of every action"],
        systems_t="Your systems",
        systems=[("Databases", "PostgreSQL, MySQL, SQLite"), ("Internal systems", "through their API (REST)"), ("MCP servers", "tools the admin allows"), ("Files and documents", "uploaded to spaces"), ("Email", "coming soon")],
        models_t="Models", models=[("Your own GPU server", "llama.cpp, vLLM, Ollama"), ("A hosted provider", "any OpenAI-compatible API")],
        reads="reads", writes="writes, as the admin allows", on="works today", soon="coming soon", compat="OpenAI-compatible",
    ),
    "ar": dict(
        aria="رسم: «مساحة» في الوسط. الأشخاص (الموظفون ومديرو المساحات والمسؤول) يدخلون بحساب الدخول الموحّد. تقرأ «مساحة» وتكتب في قواعد البيانات، والأنظمة الداخلية عبر واجهتها، وخوادم MCP، في حدود اللي يسمح فيه المسؤول؛ وتقرأ الملفات المرفوعة للمساحات؛ والبريد الإلكتروني قريباً. وتحتها النماذج: على خادمك بمعالج رسومي، أو لدى مزوّد مستضاف.",
        people="الأشخاص", rows=["الموظفون", "مديرو المساحات", "المسؤول"], sso=["الدخول بحساب", "الجهة الموحّد"], sso1="الدخول بالحساب الموحّد",
        center="مساحة", lines=["مساحات وملفات ومساعد", "الصلاحيات تُفحص في الكود", "سجل تدقيق لكل إجراء"],
        systems_t="أنظمتك",
        systems=[("قواعد البيانات", "PostgreSQL وMySQL وSQLite"), ("الأنظمة الداخلية", "عبر واجهتها (REST)"), ("خوادم MCP", "أدوات يسمح بها المسؤول"), ("الملفات والمستندات", "تُرفع إلى المساحات"), ("البريد الإلكتروني", "قريباً")],
        models_t="النماذج", models=[("خادمك بمعالج رسومي", "llama.cpp وvLLM وOllama"), ("مزوّد مستضاف", "أي واجهة متوافقة مع OpenAI")],
        reads="يقرأ", writes="يكتب بإذن المسؤول", on="يشتغل اليوم", soon="قريباً", compat="متوافق مع OpenAI",
    ),
}

MARK = '<g transform="translate({x},{y}) scale({s})"><path d="M3 3h12l6 6v12H3z" fill="#fff"/><path d="M15 3v6h6" fill="#8a8a8a"/><path d="M7 12h8M7 16h5" stroke="#141414" stroke-width="1.8" stroke-linecap="round"/></g>'


class Svg:
    def __init__(self, w, h, rtl, pid):
        self.w, self.h, self.rtl, self.pid, self.out = w, h, rtl, pid, []

    def X(self, x):
        return self.w - x if self.rtl else x

    def rect(self, x, y, w, h, cls, rx=10):
        xx = self.w - x - w if self.rtl else x
        self.out.append(f'<rect class="{cls}" x="{xx}" y="{y}" width="{w}" height="{h}" rx="{rx}"/>')

    def text(self, x, y, s, cls, anchor="middle"):
        self.out.append(f'<text class="{cls}" x="{self.X(x)}" y="{y}" text-anchor="{anchor}">{escape(s)}</text>')

    def path(self, pts, cls, start=False, end=True, color="b"):
        d = "M" + " L".join(f"{self.X(x)} {y}" for x, y in pts)
        m = f"{self.pid}-{color}"
        a = (f' marker-start="url(#{m})"' if start else "") + (f' marker-end="url(#{m})"' if end else "")
        self.out.append(f'<path class="{cls}" d="{d}"{a}/>')

    def mark(self, cx, y, s):
        self.out.append(MARK.format(x=self.X(cx) - 12 * s, y=y, s=s))

    def render(self, title, cls):
        tid = f"{self.pid}-title"
        defs = (
            "<defs>"
            f'<marker id="{self.pid}-b" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="dg-head" d="M0 0L10 5L0 10z"/></marker>'
            f'<marker id="{self.pid}-g" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="dg-head-soon" d="M0 0L10 5L0 10z"/></marker>'
            "</defs>"
        )
        return (f'<svg class="{cls}" viewBox="0 0 {self.w} {self.h}" role="img" aria-labelledby="{tid}">'
                f'<title id="{tid}">{escape(title)}</title>{defs}' + "".join(self.out) + "</svg>")


def legend(s, t, cx, y):
    s.path([(cx - 150, y), (cx - 110, y)], "dg-line")
    s.text(cx - 100, y + 4, t["on"], "dg-s", "start")
    s.path([(cx + 20, y), (cx + 60, y)], "dg-line dg-soon-line", color="g")
    s.text(cx + 70, y + 4, t["soon"], "dg-s", "start")


def wide(t, rtl, pid):
    s = Svg(1000, 560, rtl, pid)
    legend(s, t, 500, 28)
    # people
    s.rect(30, 150, 210, 230, "dg-box", 12)
    s.text(135, 178, t["people"], "dg-h")
    for i, r in enumerate(t["rows"]):
        s.rect(46, 194 + i * 36, 178, 28, "dg-pill", 6)
        s.text(135, 213 + i * 36, r, "dg-t")
    s.rect(46, 306, 178, 56, "dg-sso", 8)
    s.text(135, 330, t["sso"][0], "dg-t dg-on-primary")
    s.text(135, 349, t["sso"][1], "dg-t dg-on-primary")
    s.path([(240, 265), (378, 265)], "dg-line", start=True)
    # centre
    s.rect(380, 180, 240, 170, "dg-center", 16)
    s.mark(500, 196, 1.2)
    s.text(500, 250, t["center"], "dg-h dg-on-dark dg-big")
    for i, ln in enumerate(t["lines"]):
        s.text(500, 280 + i * 22, ln, "dg-s dg-on-dark")
    # systems
    s.text(870, 58, t["systems_t"], "dg-h")
    attach = [205, 235, 265, 295, 325]
    for i, (name, sub) in enumerate(t["systems"]):
        y = 72 + i * 80
        cy = y + 29
        soon = i == 4
        s.rect(770, y, 200, 58, "dg-box dg-box-soon" if soon else "dg-box", 10)
        s.text(870, y + 25, name, "dg-t")
        s.text(870, y + 44, sub, "dg-s dg-warn" if soon else "dg-s")
        sy = attach[i]
        if soon:
            s.path([(620, sy + 5), (768, cy + 5)], "dg-line dg-soon-line", color="g")
            continue
        s.path([(770, cy - 5), (622, sy - 5)], "dg-line")
        if i != 3:
            s.path([(620, sy + 5), (768, cy + 5)], "dg-line")
    # models
    s.path([(470, 350), (392, 468)], "dg-line", start=True)
    s.path([(530, 350), (608, 468)], "dg-line", start=True)
    s.text(500, 412, t["compat"], "dg-s")
    s.text(500, 456, t["models_t"], "dg-h")
    for i, (name, sub) in enumerate(t["models"]):
        x = 290 + i * 220
        s.rect(x, 470, 200, 64, "dg-box", 10)
        s.text(x + 100, 497, name, "dg-t")
        s.text(x + 100, 518, sub, "dg-s")
    return s.render(t["aria"], "dg-wide")


def split2(t):
    if len(t) <= 20:
        return [t]
    mid = len(t) // 2
    cands = [i for i, c in enumerate(t) if c == " "]
    i = min(cands, key=lambda i: abs(i - mid))
    return [t[:i].rstrip(","), t[i + 1:]] if t[:i].endswith(",") else [t[:i], t[i + 1:]]


def nbox(s, x, y, name, sub, cls, subcls="dg-s"):
    s.rect(x, y, 150, 66, cls, 8)
    lines = split2(sub)
    if len(lines) == 1:
        s.text(x + 75, y + 27, name, "dg-t")
        s.text(x + 75, y + 46, sub, subcls)
    else:
        s.text(x + 75, y + 22, name, "dg-t")
        s.text(x + 75, y + 40, lines[0], subcls)
        s.text(x + 75, y + 55, lines[1], subcls)


def narrow(t, rtl, pid):
    s = Svg(360, 790, rtl, pid)
    s.path([(30, 20), (62, 20)], "dg-line")
    s.text(70, 24, t["on"], "dg-s", "start")
    s.path([(180, 20), (212, 20)], "dg-line dg-soon-line", color="g")
    s.text(220, 24, t["soon"], "dg-s", "start")
    # people
    s.rect(16, 44, 328, 122, "dg-box", 12)
    s.text(180, 70, t["people"], "dg-h")
    for i, r in enumerate(t["rows"]):
        s.rect(26 + i * 104, 84, 100, 28, "dg-pill", 6)
        s.text(76 + i * 104, 103, r, "dg-s dg-ink")
    s.rect(26, 122, 308, 32, "dg-sso", 8)
    s.text(180, 143, t["sso1"], "dg-t dg-on-primary")
    s.path([(180, 166), (180, 198)], "dg-line", start=True)
    # centre
    s.rect(50, 200, 260, 128, "dg-center", 14)
    s.mark(180, 212, 1)
    s.text(180, 256, t["center"], "dg-h dg-on-dark")
    for i, ln in enumerate(t["lines"]):
        s.text(180, 278 + i * 18, ln, "dg-s dg-on-dark")
    # to systems
    s.path([(166, 368), (166, 330)], "dg-line")
    s.text(156, 354, t["reads"], "dg-s", "end")
    s.path([(194, 330), (194, 368)], "dg-line")
    s.text(204, 354, t["writes"], "dg-s", "start")
    s.rect(16, 370, 328, 262, "dg-box", 12)
    s.text(180, 396, t["systems_t"], "dg-h")
    for i, (name, sub) in enumerate(t["systems"]):
        col, row = i % 2, i // 2
        soon = i == 4
        nbox(s, 26 + col * 158, 410 + row * 72, name, sub, "dg-pill dg-box-soon" if soon else "dg-pill", "dg-s dg-warn" if soon else "dg-s")
    # models, joined to the centre along the edge
    s.path([(310, 264), (352, 264), (352, 721), (346, 721)], "dg-line", start=True)
    s.rect(16, 650, 328, 124, "dg-box", 12)
    s.text(180, 676, t["models_t"], "dg-h")
    for i, (name, sub) in enumerate(t["models"]):
        nbox(s, 26 + i * 158, 690, name, sub, "dg-pill")
    return s.render(t["aria"], "dg-narrow")


here = os.path.dirname(os.path.abspath(__file__))
for lang, path in (("ar", os.path.join(here, "index.html")), ("en", os.path.join(here, "en", "index.html"))):
    t, rtl = L[lang], lang == "ar"
    block = "<!-- diagram:start (generated) -->\n" + wide(t, rtl, f"dg-{lang}-w") + "\n" + narrow(t, rtl, f"dg-{lang}-n") + "\n<!-- diagram:end -->"
    src = open(path, encoding="utf-8").read()
    new, n = re.subn(r"<!-- diagram:start.*?<!-- diagram:end -->", lambda m: block, src, flags=re.S)
    assert n == 1, (path, n)
    open(path, "w", encoding="utf-8").write(new)
    print("wrote", path)
