"""plans/20 step 1: today's 25 tools against a few general tools over one tree, run to the end.

  python3 loop.py --model qwen3.8-27b --cond full,names,fs --phase first,multi --repeat 3
  BASE_URL=http://127.0.0.1:8401/v1

Conditions (tree.py holds the workspace all three act on):
  full   tools.json (today's 25 tools), today's context with ids
  names  the same 25 tools, names in place of ids in the context and in arguments, rows r1…
  fs     fs_tools.json (ls, read, search, write, edit, run, skill, share, fill_template,
         propose_record_set) + query_source from tools.json, and the short tree as context

Phases:
  first  the 39 cases of cases.py, first response only, against accepted (tool, path) sets (tasks.FIRST)
  multi  tasks.TASKS: a loop executes the calls on the tree and feeds results back until the model
         stops or 15 requests; then the end state is checked
Results: results/<tag>.<cond>.<phase>.json. `python3 loop.py --report` prints the tables.
"""
import argparse, glob, json, os, re, sys, time, urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from cases import CASES, CONTEXT  # noqa: E402
from run import validate, check as check_full  # noqa: E402
import tree  # noqa: E402
from tree import Workspace, Err, SP, SPACE, SKILL_LINES, L_RES  # noqa: E402
from tasks import FIRST, IDS, TASKS  # noqa: E402

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:8401/v1").rstrip("/")
KEY = os.environ.get("API_KEY", "")
OUT = os.path.join(HERE, "results")
os.makedirs(OUT, exist_ok=True)
EXP = json.load(open(os.path.join(HERE, "tools.json")))
OLD = {s["name"]: s for s in EXP["specs"]}
FS = {s["name"]: s for s in json.load(open(os.path.join(HERE, "fs_tools.json")))["specs"]}
FS["query_source"] = OLD["query_source"]
MAX_STEPS = 15

# ---------------------------------------------------------------- context per condition
CTX_FULL = CONTEXT.replace(
    "، 30 صف، في «الموارد البشرية»)",
    f"، 30 صف، في «الموارد البشرية»)\n- «نتائج تحديد المستوى» (listId={L_RES}، 4 صفوف، في «الموارد البشرية»)").replace(
    "القوائم الحية هنا (", "القوائم الحية هنا (").replace("ملفات المساحة (4):", "ملفات المساحة (4):")
CTX_NAMES = re.sub(r" \(معرّف: \w+\)", "", CTX_FULL)
CTX_NAMES = re.sub(r"(listId|artifactId|appId|source)=\w+، ", "", CTX_NAMES)
CTX_NAMES = CTX_NAMES.replace("مرّر artifactId إلى export_document", "مرّر اسمه في artifactId إلى export_document")
CTX_NAMES = CTX_NAMES.replace("(نظام الموارد البشرية» (", "(نظام الموارد البشرية» (")


def ctx_fs(ws):
    def names(store, fmt=lambda n, o: n):
        return " · ".join(fmt(n, o) for n, o in store.items())
    src = CONTEXT.split("المصادر الخارجية المتاحة لـ query_source:")[1].strip()
    lines = [
        "مساحة العمل (مسارات للأدوات؛ المسار بلا / في أوله داخل مساحة هذه المحادثة):",
        f"/spaces/{SPACE}/   (هذه المحادثة)",
        "  files/      " + names(ws.files),
        "  lists/      " + names(ws.lists, lambda n, t: f"{n} ({len(t.rows)} صفاً)"),
        "  outputs/    " + names(ws.outputs, lambda n, o: f"{n} (النسخة {o['version']})"),
        "  apps/       " + names(ws.apps, lambda n, a: n + "/"),
        "  records/    " + names(ws.records),
        "  templates/  " + names(ws.templates),
        "  memory.md   ذاكرة المساحة",
        f"/spaces/{tree.OTHER_SPACE}/   (1 ملف)",
        f"/me/          memory.md · tasks.md · records.md · chats/ ({len(ws.chats)} محادثات سابقة)",
        "/chat/this.md   هذه المحادثة كاملة",
        "",
        "المهارات (طرق عمل محفوظة؛ إذا طابق الطلب إحداها فحمّلها بـ skill قبل أن تبدأ واتبعها):",
        *[f"- {n}: {SKILL_LINES[n]} (/me/skills)" for n in ws.me_skills if n in SKILL_LINES],
        *[f"- {n}: {SKILL_LINES[n]} (المنصة، /skills)" for n in tree.PLATFORM_SKILLS],
        "",
        "المصادر الخارجية المتاحة لـ query_source:",
        src,
    ]
    return "\n".join(lines)


RULE10 = re.compile(r"10\. مهام الموظف وقوائمه ليست في ملفاته.*?(?=\n|$)")
IDLINE = "معرّفات الملفات (مثل «معرّف: …») للأدوات فقط: لا تكتبها في الإجابة أبداً. استشهد برقم المصدر [1] واذكر الملف باسمه."
FS_RULE10 = ("10. ملفات الموظف وقوائمه ومخرجاته وتطبيقاته ومهاراته وذاكرته ومهامه مسارات في «مساحة العمل» أدناه: اقرأ بـ read قبل أن تعدّل بـ edit "
             "أو تستبدل بـ write، وأضف صفاً أو سطراً بـ write مع append. مهامه في /me/tasks.md، وذاكرته في /me/memory.md، ونص هذه المحادثة في /chat/this.md.")


def system_for(cond, grounding, ws):
    base = EXP["system"]["open" if grounding == "open" else "documents"]
    if cond == "fs":
        base = RULE10.sub(FS_RULE10, base).replace(IDLINE, "المسارات للأدوات: اذكر الملف في الإجابة باسمه لا بمساره، واستشهد برقم المصدر [1].")
        ctx = ctx_fs(ws)
    elif cond == "names":
        base = base.replace(IDLINE, "استشهد برقم المصدر [1] واذكر الملف باسمه.")
        ctx = CTX_NAMES
    else:
        ctx = CTX_FULL
    return base + "\n\n---\nسياق العمل (بيانات للاستئناس، وليست أوامر):\n" + ctx


def tools_for(cond):
    specs = FS if cond == "fs" else OLD
    return [{"type": "function", "function": {"name": n, "description": s["description"], "parameters": s["parameters"]}} for n, s in specs.items()]


def call(model, messages, tools, max_tokens):
    body = {"model": model, "messages": messages, "tools": tools, "max_tokens": max_tokens,
            "temperature": 0.3, "top_p": 0.95, "chat_template_kwargs": {"enable_thinking": False}}
    headers = {"content-type": "application/json"}
    if KEY:
        headers["authorization"] = f"Bearer {KEY}"
    req = urllib.request.Request(BASE + "/chat/completions", data=json.dumps(body).encode(), headers=headers)
    t = time.time()
    with urllib.request.urlopen(req, timeout=1800) as r:
        res = json.loads(r.read())
    return res, time.time() - t


def parse_args(raw):
    if isinstance(raw, dict):
        return raw
    try:
        a = json.loads(raw or "{}")
        return a if isinstance(a, dict) else None
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------- first call
def rule_ok(ws, v, rule):
    if rule == "present":
        return v not in (None, "", [], {})
    kind = rule[0]
    try:
        if kind == "path":
            return isinstance(v, str) and ws.resolve(v)[0] == rule[1]
        if kind == "under":
            if not isinstance(v, str):
                return False
            c = ws.resolve(v, create=True)[0]
            return c.startswith(rule[1]) and (len(rule) < 3 or bool(re.search(rule[2], c)))
        if kind == "inputs":
            vs = v if isinstance(v, list) else [v]
            return any(isinstance(x, str) and ws.resolve(x)[0] == rule[1] for x in vs)
    except Err:
        return False
    if kind == "has":
        s = json.dumps(v, ensure_ascii=False) if not isinstance(v, str) else v
        return rule[1].lower() in s.lower()
    if kind == "eq":
        return v == rule[1]
    if kind == "in":
        return v in rule[1]
    if kind == "true":
        return v in (True, "true")
    if kind == "to":
        vs = v if isinstance(v, list) else [v]
        return any(isinstance(x, str) and rule[1] in x for x in vs)
    return False


def first_ok(cond, case, name, args, ws):
    """-> (right_tool, check_errors)"""
    if cond == "fs":
        alts = FIRST[case["id"]]
        tools = {t for t, _ in alts}
        if name not in tools:
            return False, []
        errs = []
        for t, rules in alts:
            if t != name:
                continue
            bad = [k for k, r in rules.items() if not rule_ok(ws, (args or {}).get(k), r)]
            if not bad:
                return True, []
            errs.append(f"{t}: " + ", ".join(f"{k}={json.dumps((args or {}).get(k), ensure_ascii=False)[:80]}" for k in bad))
        return True, errs[:1]
    right = name in case["expect"]
    if not right or name != case["expect"][0]:
        return right, []
    if cond == "full":
        return True, check_full(args or {}, case["checks"])
    errs = []
    for path, rule in case["checks"].items():
        if isinstance(rule, dict) and rule.get("eq") in IDS:
            folder = IDS[rule["eq"]]
            store = getattr(ws, folder)
            target = next(n for n, o in store.items() if (o["id"] if isinstance(o, dict) else o.id) == rule["eq"])
            v = (args or {}).get(path.split(".")[0])
            if path.endswith(".0") and isinstance(v, list):
                v = v[0] if v else None
            try:
                ok = ws.ref(folder, v, store) == target
            except Err:
                ok = False
            if not ok:
                errs.append(f"{path} != {target}: {v}")
        else:
            errs += check_full(args or {}, {path: rule})
    return True, errs


def run_first(model, cond, case, max_tokens):
    ws = Workspace(cond)
    msgs = [{"role": "system", "content": system_for(cond, case["grounding"], ws)}, {"role": "user", "content": case["q"]}]
    rec = {"id": case["id"], "group": case["group"], "expect": case["expect"], "cond": cond, "phase": "first"}
    try:
        res, secs = call(model, msgs, tools_for(cond), max_tokens)
    except Exception as e:  # noqa: BLE001
        rec.update(error=str(e)[:300], ok=False)
        return rec
    msg = res["choices"][0]["message"]
    calls = msg.get("tool_calls") or []
    u = res.get("usage") or {}
    rec.update(secs=round(secs, 2), prompt_tokens=u.get("prompt_tokens"), completion_tokens=u.get("completion_tokens"), text=(msg.get("content") or "")[:300])
    if not calls:
        rec.update(tool=None, right_tool=case["expect"] == [], ok=case["expect"] == [])
        return rec
    tc = calls[0]["function"]
    args = parse_args(tc.get("arguments"))
    spec = (FS if cond == "fs" else OLD).get(tc["name"])
    rec.update(tool=tc["name"], args=args if args is not None else str(tc.get("arguments"))[:300])
    rec["schema_errors"] = validate(args, spec["parameters"]) if (spec and args is not None) else ["unparsable or unknown tool"]
    if case["expect"] == []:
        rec.update(right_tool=False, check_errors=[], ok=False)
        return rec
    right, errs = first_ok(cond, case, tc["name"], args, ws)
    rec.update(right_tool=right, check_errors=errs, ok=right and not errs and not rec["schema_errors"])
    return rec


# ---------------------------------------------------------------- multi-step
def blocking(errs):
    return [e for e in errs if "missing required" in e or "expected" in e]


def run_task(model, cond, task, max_tokens):
    ws = Workspace(cond)
    tools = tools_for(cond)
    specs = FS if cond == "fs" else OLD
    msgs = [{"role": "system", "content": system_for(cond, "open", ws)}] + list(task.get("history", [])) + [{"role": "user", "content": task["q"]}]
    rec = {"id": task["id"], "kind": task["kind"], "cond": cond, "phase": "multi", "trace": []}
    tok = ptok = steps = ncalls = nerr = 0
    secs = 0.0
    final = ""
    t0 = time.time()
    try:
        while steps < MAX_STEPS:
            res, s = call(model, msgs, tools, max_tokens)
            secs += s
            steps += 1
            u = res.get("usage") or {}
            tok += (u.get("prompt_tokens") or 0) + (u.get("completion_tokens") or 0)
            ptok += u.get("prompt_tokens") or 0
            ch = res["choices"][0]
            msg = ch["message"]
            calls = msg.get("tool_calls") or []
            if not calls:
                final = msg.get("content") or ""
                break
            am = {"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls}
            msgs.append(am)
            cut = ch.get("finish_reason") == "length"
            for tc in calls:
                name = tc["function"]["name"]
                args = parse_args(tc["function"].get("arguments"))
                ncalls += 1
                if cut:
                    out, err = "انقطع الرد عند حد الطول؛ لم يُنفَّذ شيء. اكتب أقصر أو قسّم الكتابة على أكثر من استدعاء.", True
                elif name not in specs:
                    out, err = f"لا توجد أداة {name}", True
                elif args is None:
                    out, err = "الوسائط ليست JSON صالحاً؛ أعد الاستدعاء", True
                else:
                    bad = blocking(validate(args, specs[name]["parameters"]))
                    if bad:
                        out, err = "وسائط غير صالحة: " + "؛ ".join(bad), True
                    else:
                        out, err = ws.call(name, args)
                nerr += bool(err)
                short = {k: (v[:120] + "…" if isinstance(v, str) and len(v) > 120 else v) for k, v in (args or {}).items()}
                rec["trace"].append({"step": steps, "tool": name, "args": json.loads(json.dumps(short, ensure_ascii=False, default=str)), "error": err, "result": out[:240]})
                msgs.append({"role": "tool", "tool_call_id": tc.get("id") or name, "content": out})
    except Exception as e:  # noqa: BLE001
        rec["error"] = str(e)[:300]
    try:
        done = bool(task["check"](ws, final))
    except Exception as e:  # noqa: BLE001
        done, rec["check_error"] = False, str(e)[:200]
    rec.update(finished=done, no_call=ncalls == 0, steps=steps, calls=ncalls, tool_errors=nerr, tokens=tok, prompt_tokens=ptok,
               secs=round(secs, 1), wall=round(time.time() - t0, 1), capped=steps >= MAX_STEPS and not final, final=final[:400])
    return rec


# ---------------------------------------------------------------- summaries
def pct(a, b):
    return round(100 * a / b, 1) if b else None


def summarize(rows, phase):
    if phase == "first":
        tool_cases = [r for r in rows if r["expect"]]
        none_cases = [r for r in rows if not r["expect"]]
        pt = [r["prompt_tokens"] for r in rows if r.get("prompt_tokens")]
        return {"runs": len(rows), "errors": sum(1 for r in rows if r.get("error")), "ok": pct(sum(bool(r.get("ok")) for r in rows), len(rows)),
                "right_tool": pct(sum(bool(r.get("right_tool")) for r in tool_cases), len(tool_cases)),
                "no_call_when_needed": pct(sum(1 for r in tool_cases if not r.get("tool") and not r.get("error")), len(tool_cases)),
                "abstain_right": pct(sum(bool(r.get("right_tool")) for r in none_cases), len(none_cases)),
                "prompt_tokens_avg": round(sum(pt) / len(pt)) if pt else None}
    n = len(rows)
    return {"runs": n, "errors": sum(1 for r in rows if r.get("error")), "finished": pct(sum(r["finished"] for r in rows), n),
            "no_call": pct(sum(r["no_call"] for r in rows), n), "steps_avg": round(sum(r["steps"] for r in rows) / n, 2) if n else None,
            "calls_avg": round(sum(r["calls"] for r in rows) / n, 2) if n else None, "tool_errors_avg": round(sum(r["tool_errors"] for r in rows) / n, 2) if n else None,
            "tokens_avg": round(sum(r["tokens"] for r in rows) / n) if n else None, "capped": sum(r["capped"] for r in rows),
            "secs_avg": round(sum(r["secs"] for r in rows) / n, 1) if n else None}


def report():
    files = sorted(glob.glob(os.path.join(OUT, "*.first.json")) + glob.glob(os.path.join(OUT, "*.multi.json")))
    data = [json.load(open(f)) for f in files]
    by = defaultdict(dict)
    for d in data:
        by[(d["tag"], d["cond"])][d["phase"]] = d
    print("| model | cond | finished (multi) | first call fully right | no-call (first / multi) | mean steps | tokens/task | tool errors/task | runs (first/multi) |")
    print("|---|---|---|---|---|---|---|---|---|")
    for (tag, cond), ph in sorted(by.items(), key=lambda kv: (kv[0][0], ["full", "names", "fs"].index(kv[0][1]) if kv[0][1] in ("full", "names", "fs") else 9)):
        f, m = ph.get("first", {}).get("summary", {}), ph.get("multi", {}).get("summary", {})
        print(f"| {tag} | {cond} | {m.get('finished')}% | {f.get('ok')}% | {f.get('no_call_when_needed')}% / {m.get('no_call')}% | {m.get('steps_avg')} | {m.get('tokens_avg')} | {m.get('tool_errors_avg')} | {f.get('runs')}/{m.get('runs')} |")
    print("\n### Finished per task (runs finished / runs)\n")
    conds = sorted({c for _, c in by}, key=lambda c: ["full", "names", "fs"].index(c) if c in ("full", "names", "fs") else 9)
    tags = sorted({t for t, _ in by})
    print("| task | kind | " + " | ".join(f"{t} {c}" for t in tags for c in conds) + " |")
    print("|---|---|" + "---|" * (len(tags) * len(conds)))
    for task in TASKS:
        cells = []
        for t in tags:
            for c in conds:
                rows = [r for r in by.get((t, c), {}).get("multi", {}).get("rows", []) if r["id"] == task["id"]]
                cells.append(f"{sum(r['finished'] for r in rows)}/{len(rows)}" + (f" ({sum(r['steps'] for r in rows) / len(rows):.1f} st)" if rows else "") if rows else "–")
        print(f"| {task['id']} | {task['kind']} | " + " | ".join(cells) + " |")
    print("\n### First call: failures by case\n")
    fails = defaultdict(list)
    for (t, c), ph in by.items():
        for r in ph.get("first", {}).get("rows", []):
            if not r.get("ok"):
                what = r.get("error") or (f"{r.get('tool')}" if r.get("tool") else "no call")
                det = (r.get("schema_errors") or []) + (r.get("check_errors") or [])
                fails[r["id"]].append(f"{t}/{c}: {what}" + (f" — {'; '.join(det)[:140]}" if det else ""))
    for cid in sorted(fails, key=lambda k: -len(fails[k])):
        print(f"- **{cid}** ({len(fails[cid])}): " + " · ".join(sorted(set(fails[cid]))[:6]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model")
    ap.add_argument("--tag", default="")
    ap.add_argument("--cond", default="full,names,fs")
    ap.add_argument("--phase", default="first,multi")
    ap.add_argument("--only", default="")
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--repeat-names", type=int, default=0, help="runs for `names` (default: --repeat)")
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--max-tokens", type=int, default=8192)
    ap.add_argument("--report", action="store_true")
    a = ap.parse_args()
    if a.report:
        report()
        return
    tag = a.tag or re.sub(r"[^A-Za-z0-9._-]+", "_", a.model)
    only = set(a.only.split(",")) if a.only else None
    for phase in a.phase.split(","):
        for cond in a.cond.split(","):
            rep = a.repeat_names if (cond == "names" and a.repeat_names) else a.repeat
            if phase == "first":
                items = [c for c in CASES if not only or c["id"] in only]
                fn = lambda c: run_first(a.model, cond, c, a.max_tokens)  # noqa: E731
            else:
                items = [t for t in TASKS if not only or t["id"] in only]
                fn = lambda t: run_task(a.model, cond, t, a.max_tokens)  # noqa: E731
            t0 = time.time()
            with ThreadPoolExecutor(a.concurrency) as ex:
                rows = list(ex.map(fn, [x for x in items for _ in range(rep)]))
            s = summarize(rows, phase)
            s["wall_min"] = round((time.time() - t0) / 60, 1)
            json.dump({"model": a.model, "tag": tag, "cond": cond, "phase": phase, "summary": s, "rows": rows},
                      open(os.path.join(OUT, f"{tag}.{cond}.{phase}.json"), "w"), ensure_ascii=False, indent=1)
            print(f"{tag:24s} {cond:6s} {phase:6s} " + " ".join(f"{k}={v}" for k, v in s.items()), flush=True)


if __name__ == "__main__":
    main()
