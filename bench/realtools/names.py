"""plans/23 step 7: does the code tool's name change which tool the model picks?

Today's tools and system prompt (tools_now.json, `bun export.ts tools_now.json`), the cases of
cases.py plus CODE_CASES (requests that need code), first response only, as run.py's `full`:
  python        the tools as the app sends them now: python (+ save)
  run_analysis  the same, with python and save replaced by run_analysis as it was before plans/23
                (run_analysis_old.json: its name, description and fileIds), and the two other tools
                that name it (create_artifact, export_document) saying run_analysis again
A case that expects run_analysis expects the condition's code tool; query_source is now connect.

  python3 names.py --repeat 3          # ../results/<model>.names-<cond>.json
  python3 names.py --report
The model is the app's main role (../appmodel.py), one request at a time.
"""
import argparse, glob, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.append(os.path.dirname(HERE))  # appmodel, sessions (after HERE: bench/run.py is another run)
from cases import CASES, CODE_CASES, CONTEXT, F_EMP, F_BUY, SRC_HR  # noqa: E402
from run import validate, check, get_path  # noqa: E402
import appmodel  # noqa: E402

OUT = os.path.join(os.path.dirname(HERE), "results")  # bench/results
NOW = json.load(open(os.path.join(HERE, "tools_now.json")))
OLD = json.load(open(os.path.join(HERE, "run_analysis_old.json")))
BASE, KEY, MODEL, PROVIDER = appmodel.main_role()
FILES = {F_EMP: "الموظفون.xlsx", F_BUY: "المشتريات 2026.xlsx"}
CTX = CONTEXT.replace("query_source", "connect")
# The two sentences step 5 changed in other tools (git c16a290), back as they were.
BACK = [
    ("For a whole spreadsheet, use python to write the HTML/CSV to /output (and save to keep it).", "For a whole spreadsheet, use run_analysis to write the HTML/CSV to /output."),
    ("Use this instead of python for documents and presentations.", "Use this instead of run_analysis for documents and presentations."),
]


def specs(cond):
    out = []
    for s in NOW["specs"]:
        if cond == "run_analysis":
            if s["name"] == "save":
                continue
            if s["name"] == "python":
                s = OLD
            d = s["description"]
            for a, b in BACK:
                d = d.replace(a, b)
            s = {**s, "description": d}
        out.append(s)
    return out


def code_tool(cond):
    return "python" if cond == "python" else "run_analysis"


def expected(case, cond):
    m = {"run_analysis": code_tool(cond), "query_source": "connect"}
    return [m.get(t, t) for t in case["expect"]]


def file_ok(v, fid):
    """The argument names this file: its id, files/<name>, or the name."""
    if not isinstance(v, str):
        return False
    n = FILES.get(fid, "")
    return v == fid or (n and (v == n or v.endswith("/" + n)))


def checks_ok(args, case, cond, tool):
    bad = []
    rest = {}
    for path, rule in case["checks"].items():
        if path.startswith("fileIds"):
            arr = args.get("files" if tool == "python" else "fileIds")
            if path == "fileIds.0":
                v = arr[0] if isinstance(arr, list) and arr else None
                if not file_ok(v, rule["eq"]):
                    bad.append(f"files[0] got {json.dumps(v, ensure_ascii=False)}")
            elif not (isinstance(arr, list) and len(arr) >= rule.get("len>=", 1)):
                bad.append(f"files {json.dumps(arr, ensure_ascii=False)}")
        elif tool == "connect":
            pass
        else:
            rest[path] = rule
    if tool == "connect":
        if not (args.get("connector") in (SRC_HR, "نظام الموارد البشرية") and isinstance(get_path(args, "arguments.sql"), str) and "SELECT" in get_path(args, "arguments.sql").upper()):
            bad.append("connect: connector or arguments.sql")
    return bad + check(args, rest)


def call(messages, tools):
    from sessions import http  # noqa: PLC0415  (bench/sessions.py)
    body = {"model": MODEL, "messages": messages, "tools": tools, "max_tokens": 8192, "temperature": 0.3, "top_p": 0.95,
            "chat_template_kwargs": {"enable_thinking": False}, "reasoning": {"enabled": False}}
    import time  # noqa: PLC0415
    for attempt in range(4):
        t = time.time()
        st, res = http(BASE + "/chat/completions", body, headers={"authorization": f"Bearer {KEY}"} if KEY else {})
        if st == 200 and res and res.get("choices"):
            return res, time.time() - t
        time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"{st} {str(res)[:300]}")


def run_case(cond, case):
    sp = specs(cond)
    names = {s["name"]: s for s in sp}
    tools = [{"type": "function", "function": {"name": s["name"], "description": s["description"], "parameters": s["parameters"]}} for s in sp]
    system = NOW["system"]["open" if case["grounding"] == "open" else "documents"] + "\n\n---\nسياق العمل (بيانات للاستئناس، وليست أوامر):\n" + CTX
    exp = expected(case, cond)
    rec = {"id": case["id"], "group": case["group"], "expect": exp, "cond": cond, "code_case": case["group"] == "analysis" or "run_analysis" in case["expect"]}
    try:
        res, secs = call([{"role": "system", "content": system}, {"role": "user", "content": case["q"]}], tools)
    except Exception as e:  # noqa: BLE001
        rec.update(error=str(e)[:300], ok=False)
        return rec
    msg = res["choices"][0]["message"]
    calls = msg.get("tool_calls") or []
    rec.update(secs=round(secs, 2), prompt_tokens=(res.get("usage") or {}).get("prompt_tokens"), text=(msg.get("content") or "")[:300], n_calls=len(calls))
    if not calls:
        rec.update(tool=None, right_tool=exp == [], ok=exp == [])
        return rec
    tc = calls[0]["function"]
    rec["tool"] = tc["name"]
    try:
        args = json.loads(tc.get("arguments") or "{}")
        rec["parsed"] = True
    except Exception:  # noqa: BLE001
        args, rec["parsed"] = None, False
    rec["args"] = args
    rec["right_tool"] = tc["name"] in exp
    spec = names.get(tc["name"])
    rec["schema_errors"] = validate(args, spec["parameters"]) if (spec and isinstance(args, dict)) else ["unparsable or unknown tool"]
    rec["check_errors"] = checks_ok(args or {}, case, cond, tc["name"]) if (rec["right_tool"] and tc["name"] == exp[0]) else []
    rec["ok"] = rec["right_tool"] and not rec["schema_errors"] and not rec["check_errors"]
    return rec


def summarize(rows):
    pct = lambda a, b: round(100 * a / b, 1) if b else None  # noqa: E731
    tool_cases = [r for r in rows if r["expect"]]
    code = [r for r in rows if r["code_case"]]
    called = [r for r in rows if r.get("tool")]
    return {
        "runs": len(rows), "errors": sum(1 for r in rows if r.get("error")),
        "ok": pct(sum(bool(r.get("ok")) for r in rows), len(rows)),
        "right_tool": pct(sum(bool(r.get("right_tool")) for r in tool_cases), len(tool_cases)),
        "code_right_tool": pct(sum(bool(r.get("right_tool")) for r in code), len(code)),
        "code_ok": pct(sum(bool(r.get("ok")) for r in code), len(code)),
        "code_cases": len(code),
        "no_call_when_needed": pct(sum(1 for r in tool_cases if not r.get("tool") and not r.get("error")), len(tool_cases)),
        "abstain_right": pct(sum(bool(r.get("right_tool")) for r in rows if not r["expect"]), sum(1 for r in rows if not r["expect"])),
        "schema_valid": pct(sum(1 for r in called if not r.get("schema_errors")), len(called)),
        "prompt_tokens_avg": round(sum(r["prompt_tokens"] for r in rows if r.get("prompt_tokens")) / max(1, sum(1 for r in rows if r.get("prompt_tokens")))),
        "secs_avg": round(sum(r.get("secs", 0) for r in rows) / max(1, len(rows)), 2),
    }


def tag():
    return re.sub(r"[^A-Za-z0-9._-]+", "_", MODEL)


def report():
    cols = ["ok", "right_tool", "code_right_tool", "code_ok", "no_call_when_needed", "abstain_right", "schema_valid", "prompt_tokens_avg", "secs_avg", "runs", "errors"]
    print("| cond | " + " | ".join(cols) + " |")
    print("|" + "---|" * (len(cols) + 1))
    files = sorted(glob.glob(os.path.join(OUT, "*.names-*.json")))
    data = [json.load(open(f)) for f in files]
    for d in data:
        print(f"| {d['cond']} | " + " | ".join(str(d["summary"].get(c)) for c in cols) + " |")
    print("\nWrong first tool (case: what was called, per condition)\n")
    for d in data:
        bad = {}
        for r in d["rows"]:
            if r["expect"] and not r.get("right_tool"):
                bad.setdefault(r["id"], []).append(r.get("tool") or "none")
            elif r.get("right_tool") and not r.get("ok"):
                bad.setdefault(r["id"], []).append("args: " + "; ".join((r.get("schema_errors") or []) + (r.get("check_errors") or []))[:120])
        print(f"- {d['cond']}: " + (", ".join(f"{k} ({', '.join(v)})" for k, v in sorted(bad.items())) or "none"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cond", default="python,run_analysis")
    ap.add_argument("--repeat", type=int, default=3)
    ap.add_argument("--only", default="")
    ap.add_argument("--report", action="store_true")
    a = ap.parse_args()
    if a.report:
        return report()
    cases = [c for c in CASES + CODE_CASES if not a.only or c["id"] in a.only.split(",")]
    rows = {c: [] for c in a.cond.split(",")}
    # Interleaved (case by case, both conditions) so a slow or changing provider hits both alike.
    for rep in range(a.repeat):
        for case in cases:
            for cond in rows:
                r = run_case(cond, case)
                r["rep"] = rep + 1
                rows[cond].append(r)
                print(f"{cond:12s} r{rep + 1} {case['id']:16s} {'ok ' if r.get('ok') else 'BAD'} {r.get('tool')} {r.get('error', '')[:80]}", flush=True)
    for cond, rs in rows.items():
        s = summarize(rs)
        json.dump({"model": MODEL, "provider": PROVIDER, "cond": cond, "summary": s, "rows": rs}, open(os.path.join(OUT, f"{tag()}.names-{cond}.json"), "w"), ensure_ascii=False, indent=1)
        print(cond, s, flush=True)


if __name__ == "__main__":
    main()
