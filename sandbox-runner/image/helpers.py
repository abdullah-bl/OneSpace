"""Small helpers available to analysis code as `import onespace`.

    import onespace
    onespace.arabic_plots()               # Arabic-capable font for matplotlib
    plt.title(onespace.ar("توزيع الدرجات"))  # shape + reorder Arabic text for matplotlib

A tool someone made (plans/21 §6) also talks to OneSpace from here, never to the network:

    a = onespace.args()                                   # the arguments the tool was called with
    rows = onespace.read("list", a["listId"])["rows"]     # a list it may read: [{"rowId": …, column: value}]
    text = onespace.read("file", file_id)                 # a file's text
    r = onespace.connect("hr", "query", {"sql": "select …"})  # a connector's tool: {"columns", "rows", "text"}
    onespace.write("list", list_id, add=[{"الاسم": "…"}], update=[{"rowId": "…", "cells": {…}}])
    onespace.write("output", title="التقرير", content="# …", kind="markdown")

Each call runs as whoever runs the tool, with the same checks as if they asked for it directly.
A call they may not make raises onespace.Refused. A change that needs someone's «نفّذ» does not
happen in the script: the call returns {"status": "needs_approval", …} and is shown after the run
for approval.

In the shell (plans/24 step 4, image 9) each command has its own bridge, so the same calls work from
`python script.py '<json arguments>'` (args() reads them), and from the `onespace` command:

    hits = onespace.search("مدة إجازة الأمومة", space="الموارد البشرية", limit=5)  # [{"path", "page", "text", …}]
    onespace.connectors()                                  # the connectors this person may use, with their tools
    onespace.get("spaces/التدريب/files/كبير.zip")          # a file the size cap left out, fetched into /workspace
"""

import base64
import hashlib
import json
import os
import socket
import sys

INPUT = "/input"
OUTPUT = "/output"
BRIDGE = "/bridge/bridge.sock"
ARGS_FILE = "arguments.json"


def ar(text):
    """Arabic text shaped and ordered for renderers without bidi support (matplotlib)."""
    import arabic_reshaper
    from bidi.algorithm import get_display

    return get_display(arabic_reshaper.reshape(str(text)))


def arabic_plots(font="Noto Sans Arabic"):
    """Kept for older code: Arabic in charts is now set up automatically (sitecustomize.py)."""
    import matplotlib

    matplotlib.rcParams["font.family"] = [font, "DejaVu Sans"]
    matplotlib.rcParams["axes.unicode_minus"] = False


def inputs():
    """Names of the files exported to /input."""
    return sorted(n for n in os.listdir(INPUT) if n != ARGS_FILE)


def output_path(name):
    """A path under /output for a result file."""
    name = os.path.basename(name)
    return os.path.join(OUTPUT, name)


# ---------------------------------------------------------------- the bridge to OneSpace


class Refused(Exception):
    """OneSpace refused the call: the person (or agent) running the tool may not do this."""


class BridgeError(Exception):
    """The call could not be made (no bridge in this run, too many calls, OneSpace did not answer)."""


def args():
    """The arguments this tool was called with (a dict): run_tool's /input/arguments.json, or in the
    shell the script's first argument as JSON (`python tool.py '{"listId": "…"}'`)."""
    path = os.path.join(INPUT, ARGS_FILE)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    if len(sys.argv) > 1:
        try:
            a = json.loads(sys.argv[1])
        except ValueError:
            raise ValueError("the first argument must be the tool's arguments as JSON, e.g. '{\"listId\": \"…\"}'")
        if not isinstance(a, dict):
            raise ValueError("the tool's arguments must be a JSON object")
        return a
    return {}


def _call(payload):
    if not os.path.exists(BRIDGE):
        raise BridgeError("this run has no connection to OneSpace (a shell command, or a saved tool run through run_tool, has one)")
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(90)
    try:
        s.connect(BRIDGE)
        s.sendall(json.dumps(payload, ensure_ascii=False).encode("utf-8") + b"\n")
        buf = bytearray()
        while True:
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
    finally:
        s.close()
    try:
        r = json.loads(buf.decode("utf-8"))
    except ValueError:
        raise BridgeError("no answer from OneSpace")
    status = r.get("status")
    if status == "refused":
        raise Refused(r.get("reason") or "refused")
    if status == "error":
        raise BridgeError(r.get("error") or "error")
    return r


def _result(r):
    if r.get("status") == "needs_approval":
        return {"status": "needs_approval", "label": r.get("label"), "message": r.get("message")}
    return r.get("data")


def connect(connector, tool, arguments=None):
    """Calls a tool of a connector the admin added (by its id or name)."""
    return _result(_call({"op": "connect", "connector": connector, "tool": tool, "arguments": arguments or {}}))


def _is_path(what, id):
    return id is None and isinstance(what, str) and ("/" in what or "." in what)


def read(what, id=None, /, **options):
    """read("lists/الحضور.table") → a path from the workspace tree (plans/20);
    read("list", list_id) → {"listId", "title", "columns", "rows"}; read("file", file_id) → its text."""
    if _is_path(what, id):
        return _result(_call({"op": "read", "path": what, "options": options}))
    return _result(_call({"op": "read", "kind": what, "id": id, "options": options}))


def write(what, id=None, /, **data):
    """write("outputs/تقرير.md", content=…, append=False) → a path (plans/20);
    write("list", list_id, add=[…], update=[…], remove=[…]); write("output", title=…, content=…, kind="markdown")."""
    if _is_path(what, id):
        return _result(_call({"op": "write", "path": what, "data": data}))
    return _result(_call({"op": "write", "kind": what, "id": id, "data": data}))


def edit(path, find, replace, all=False):
    """edit("lists/الحضور.table", "| r3 | منى | لم تحضر |", "| r3 | منى | حضرت |"): one exact piece of text (plans/20)."""
    return _result(_call({"op": "edit", "path": path, "find": find, "replace": replace, "all": bool(all)}))


# ---------------------------------------------------------------- search, connectors, get (plans/24 step 4)


def search(query, space=None, limit=8):
    """Search by meaning in the files this person may read in this chat's scope. A list of
    {"path", "textPath", "space", "file", "page", "text"}; `path` is the file under /workspace."""
    payload = {"op": "search", "query": str(query), "limit": int(limit)}
    if space:
        payload["space"] = str(space)
    return _call(payload).get("data")


def connectors():
    """The connectors this person may use here: [{"id", "name", "kind", "description", "tools": [{"name", "group", "permission", …}]}]."""
    return _call({"op": "connectors"}).get("data")


WORKSPACE = "/workspace"


def workspace_path(path):
    """A path under /workspace as the tree names it ("spaces/…"), or BridgeError."""
    p = str(path).strip()
    if p.startswith(WORKSPACE + "/"):
        p = p[len(WORKSPACE) + 1 :]
    while p.startswith("./"):
        p = p[2:]
    parts = p.split("/")
    if not p or p.startswith("/") or any(x in ("", ".", "..") for x in parts) or parts[0] == ".tmp":
        raise BridgeError(f"not a path under /workspace: {path}")
    return p


def get(path):
    """Fetches a file the /workspace size cap left out (README.md lists them) into /workspace at its
    path, checked again as this person. Returns {"path", "size", "sha256"}."""
    rel = workspace_path(path)
    scratch = os.path.join(WORKSPACE, ".tmp")
    os.makedirs(scratch, exist_ok=True)
    tmp = os.path.join(scratch, f"onespace-get-{os.getpid()}")
    h = hashlib.sha256()
    offset, info = 0, None
    try:
        with open(tmp, "wb") as f:
            while True:
                d = _call({"op": "get", "path": rel, "offset": offset}).get("data") or {}
                if info is None:
                    info = {"path": workspace_path(d.get("path") or rel), "size": int(d.get("size") or 0), "sha256": d.get("sha256")}
                if int(d.get("offset", -1)) != offset:
                    raise BridgeError("OneSpace answered out of order")
                chunk = base64.b64decode(d.get("b64") or "")
                f.write(chunk)
                h.update(chunk)
                offset += len(chunk)
                if d.get("done") or not chunk:
                    break
        if offset != info["size"] or (info["sha256"] and h.hexdigest() != info["sha256"]):
            raise BridgeError("the file did not arrive whole; run the command again")
        dest = os.path.join(WORKSPACE, info["path"])
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if os.path.islink(dest):
            os.unlink(dest)
        os.replace(tmp, dest)
        return info
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
