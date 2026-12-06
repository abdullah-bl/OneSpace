#!/usr/local/bin/python3 -IB
"""onespace: OneSpace from the shell (plans/24 step 4, image 9).

Each command the assistant runs has its own connection to OneSpace (the bridge socket at /bridge,
plans/21 §6); every call here goes through it and is checked as the person (or agent) the command
runs for, exactly as if they asked for it directly. The sandbox still has no network.
"""

import json
import sys

sys.path.insert(0, "/opt/sandbox/lib")
import onespace  # noqa: E402  (helpers.py)

USAGE = """usage: onespace <command> [--text]

  onespace search "<query>" [--space <name>] [--limit N]
        search by meaning in the files you may read here; each result has its path under /workspace
  onespace connector list
        the connectors you may use here, with their tools and permissions
  onespace connector <connector> <tool> '<json arguments>'
        call a connector's tool (reads run; a write runs, waits for approval as a card in the chat,
        or is refused, as the admin and the delegation say)
  onespace get <path>
        fetch a file that README.md lists as not loaded (over the size limit) into /workspace
  onespace help

Output is JSON; --text prints plain text. Exit 0: done (or waiting for approval: "status": "waiting");
1: refused or failed (the reason is printed); 2: wrong usage.
A skill's script (a made tool too) runs as `python <its path> '<json arguments>'`, with the same checks.
"""


class Usage(Exception):
    pass


def take(argv, flag, cast=str):
    """Removes `flag <value>` from argv and returns the value (or None)."""
    if flag not in argv:
        return None
    i = argv.index(flag)
    if i + 1 >= len(argv):
        raise Usage(f"{flag} needs a value")
    value = argv[i + 1]
    del argv[i : i + 2]
    try:
        return cast(value)
    except ValueError:
        raise Usage(f"{flag}: not a valid value: {value}")


def text_of(cmd, data):
    if cmd == "search":
        if not data:
            return "no results"
        out = []
        for h in data:
            page = f" (page {h['page']})" if h.get("page") is not None else ""
            out.append(f"{h['path']}{page}\n{h['text'].strip()}\n")
        return "\n".join(out)
    if cmd == "connectors":
        if not data:
            return "no connectors"
        out = []
        for c in data:
            out.append(f"{c['name']} ({c['id']}, {c['kind']}): {c.get('description') or ''}".rstrip())
            for t in c.get("tools", []):
                out.append(f"  {t['name']}  [{t['group']}, {t['permission']}]  {t.get('description') or ''}".rstrip())
        return "\n".join(out)
    if cmd == "get":
        return f"fetched {data['path']} ({data['size']} bytes)"
    if isinstance(data, dict) and ("rows" in data or "text" in data):
        rows = data.get("rows") or []
        if rows:
            cols = data.get("columns") or list(rows[0].keys())
            lines = ["\t".join(cols)] + ["\t".join("" if r.get(c) is None else str(r.get(c)) for c in cols) for r in rows]
            return "\n".join(lines)
        return data.get("text") or ""
    return json.dumps(data, ensure_ascii=False, indent=2)


def emit(obj, text, plain):
    sys.stdout.write((text if plain else json.dumps(obj, ensure_ascii=False, indent=2)) + "\n")


def main(argv):
    plain = "--text" in argv
    argv = [a for a in argv if a != "--text"]
    if not argv or argv[0] in ("help", "-h", "--help"):
        sys.stdout.write(USAGE)
        return 0 if argv else 2
    cmd, rest = argv[0], argv[1:]
    try:
        if cmd == "search":
            space = take(rest, "--space")
            limit = take(rest, "--limit", int) or 8
            if len(rest) != 1 or not rest[0].strip():
                raise Usage('onespace search "<query>" [--space <name>] [--limit N]')
            data = onespace.search(rest[0], space=space, limit=max(1, min(limit, 20)))
            emit({"status": "ok", "results": data}, text_of("search", data), plain)
            return 0
        if cmd == "connector" and rest[:1] == ["list"] and len(rest) == 1:
            data = onespace.connectors()
            emit({"status": "ok", "connectors": data}, text_of("connectors", data), plain)
            return 0
        if cmd == "connector":
            if len(rest) not in (2, 3):
                raise Usage("onespace connector list | onespace connector <connector> <tool> '<json arguments>'")
            raw = rest[2] if len(rest) == 3 else "{}"
            if raw == "-":
                raw = sys.stdin.read()
            try:
                arguments = json.loads(raw)
            except ValueError:
                raise Usage("the arguments must be JSON, e.g. '{\"sql\": \"select …\"}'")
            if not isinstance(arguments, dict):
                raise Usage("the arguments must be a JSON object")
            r = onespace._call({"op": "connect", "connector": rest[0], "tool": rest[1], "arguments": arguments})
            if r.get("status") == "needs_approval":
                message = f"waiting for approval: «{r.get('label') or rest[1]}» is shown in the chat as a card; nothing has changed yet"
                emit({"status": "waiting", "message": message}, message, plain)
                return 0
            data = r.get("data")
            emit({"status": "ok", "result": data}, text_of("connect", data), plain)
            return 0
        if cmd == "get":
            if len(rest) != 1:
                raise Usage("onespace get <path>")
            info = onespace.get(rest[0])
            emit({"status": "ok", **info}, text_of("get", info), plain)
            return 0
        raise Usage(f"unknown command: {cmd} (onespace help)")
    except Usage as e:
        sys.stderr.write(f"onespace: {e}\n")
        return 2
    except onespace.Refused as e:
        emit({"status": "refused", "reason": str(e)}, f"refused: {e}", plain)
        sys.stderr.write(f"onespace: refused: {e}\n")
        return 1
    except onespace.BridgeError as e:
        emit({"status": "error", "error": str(e)}, f"error: {e}", plain)
        sys.stderr.write(f"onespace: {e}\n")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
