"""Container entrypoint: runs /code/main.py once, then reports the result and /output as one JSON line.

Runs as the unprivileged sandbox user inside a container with no network, a read-only root, and
tmpfs /tmp and /output. The user code runs in a child process group with its own time limit; the
outer runner enforces the wall-clock limit again by killing the container.

Before any user code runs, check_isolation() compares what the kernel actually applied with what the
runner asked for (SANDBOX_EXPECT). A container engine may accept a flag and ignore it; if anything is
missing, the user code never runs and the result says which checks failed (fail closed).

`entry.py --session` (image 7): a session that keeps its variables between runs; see session_main().
"""

import base64
import json
import os
import resource
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time

MARKER = "@@ONESPACE_RESULT@@"
TIMEOUT_MS = int(os.environ.get("SANDBOX_TIMEOUT_MS", "30000"))
OUTPUT_MAX = int(os.environ.get("SANDBOX_OUTPUT_MAX", str(20 * 1024 * 1024)))
OUTPUT_FILES_MAX = int(os.environ.get("SANDBOX_OUTPUT_FILES_MAX", "50"))
STREAM_MAX = int(os.environ.get("SANDBOX_STREAM_MAX", str(64 * 1024)))


def oom_kills():
    try:
        with open("/sys/fs/cgroup/memory.events") as f:
            for line in f:
                k, _, val = line.partition(" ")
                if k == "oom_kill":
                    return int(val)
    except OSError:
        pass
    return 0


def _status():
    out = {}
    with open("/proc/self/status") as f:
        for line in f:
            k, _, v = line.partition(":")
            out[k] = v.strip()
    return out


def _mounts():
    """Mount point → options of the topmost mount there (later lines are mounted over earlier ones)."""
    out = {}
    with open("/proc/self/mounts") as f:
        for line in f:
            parts = line.split()
            if len(parts) >= 4:
                out[parts[1]] = set(parts[3].split(","))
    return out


def _read(path):
    with open(path) as f:
        return f.read().strip()


def check_isolation(expect, session=False):
    """Returns the list of isolation checks that failed (empty = safe to run the user code).
    A session has no /code (cells come through /session/session.sock) and its /session must be read-only."""
    failed = []

    def check(name, fn):
        try:
            if not fn():
                failed.append(name)
        except Exception as e:  # a check that can't be evaluated counts as failed
            failed.append(f"{name} ({type(e).__name__})")

    st = _status()
    mounts = _mounts()

    def size_at_most(path, limit):
        v = os.statvfs(path)
        return v.f_blocks * v.f_frsize <= limit

    check("uid/gid", lambda: os.getuid() == expect["uid"] and os.getgid() == expect["gid"])
    check("no capabilities", lambda: int(st["CapEff"], 16) == 0 and int(st["CapPrm"], 16) == 0 and int(st["CapBnd"], 16) == 0)
    check("no-new-privileges", lambda: st["NoNewPrivs"] == "1")
    check("network: loopback only", lambda: [n for _, n in socket.if_nameindex()] == ["lo"])
    check("read-only root", lambda: "ro" in mounts["/"])
    check("read-only /input", lambda: "ro" in mounts["/input"])
    if session:
        check("read-only /session", lambda: "ro" in mounts["/session"])
    else:
        check("read-only /code", lambda: "ro" in mounts["/code"])
    # The bridge to OneSpace (a unix socket, not a network): present only when the run carries one.
    if "/bridge" in mounts:
        check("read-only /bridge", lambda: "ro" in mounts["/bridge"])
    check("/tmp size", lambda: size_at_most("/tmp", expect["tmpBytes"]))
    check("/output size", lambda: size_at_most("/output", expect["outputBytes"]))
    check("/dev/shm size", lambda: not os.path.exists("/dev/shm") or size_at_most("/dev/shm", expect["shmBytes"]))
    check("nofile limit", lambda: max(resource.getrlimit(resource.RLIMIT_NOFILE)) <= expect["nofile"])
    check("no core dumps", lambda: resource.getrlimit(resource.RLIMIT_CORE)[1] == 0)
    if expect.get("kernelChecks", True):
        check("seccomp filter", lambda: st["Seccomp"] == "2")
        check("memory limit", lambda: int(_read("/sys/fs/cgroup/memory.max")) <= expect["memoryBytes"])
        check("no swap", lambda: _read("/sys/fs/cgroup/memory.swap.max") == "0")
        check("pids limit", lambda: int(_read("/sys/fs/cgroup/pids.max")) <= expect["pids"])

        def cpu_ok():
            quota, period = _read("/sys/fs/cgroup/cpu.max").split()
            return quota != "max" and int(quota) / int(period) <= expect["cpus"] * 1.01

        check("cpu limit", cpu_ok)
    return failed


def reader(pipe, sink):
    kept = bytearray()
    total = 0
    while True:
        chunk = pipe.read(65536)
        if not chunk:
            break
        total += len(chunk)
        room = STREAM_MAX - len(kept)
        if room > 0:
            kept += chunk[:room]
    sink["text"] = kept.decode("utf-8", "replace")
    sink["truncated"] = total > STREAM_MAX


def child_setup():
    os.setsid()
    try:
        with open("/proc/self/oom_score_adj", "w") as f:  # the OOM killer takes the user code first
            f.write("1000")
    except OSError:
        pass
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (OUTPUT_MAX, OUTPUT_MAX))


def kill_others():
    me = os.getpid()
    for entry in os.listdir("/proc"):
        if entry.isdigit() and int(entry) not in (1, me):
            try:
                os.kill(int(entry), signal.SIGKILL)
            except OSError:
                pass


def collect_outputs():
    files, total, truncated = [], 0, False
    for root, dirs, names in os.walk("/output", followlinks=False):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(root, name)
            rel = os.path.relpath(path, "/output")
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            size = os.path.getsize(path)
            if len(files) >= OUTPUT_FILES_MAX or total + size > OUTPUT_MAX:
                truncated = True
                continue
            with open(path, "rb") as f:
                data = f.read(OUTPUT_MAX + 1)
            total += len(data)
            files.append({"name": rel, "size": len(data), "b64": base64.b64encode(data).decode("ascii")})
    return files, total, truncated


def main():
    try:
        expect = json.loads(os.environ["SANDBOX_EXPECT"])
        failures = check_isolation(expect)
    except Exception as e:
        failures = [f"no usable SANDBOX_EXPECT ({type(e).__name__})"]
    if failures:
        sys.stdout.write("\n" + MARKER + json.dumps({"checks": "failed", "checkFailures": failures, "exitCode": None}) + "\n")
        sys.stdout.flush()
        return
    for d in ("/tmp/work", "/tmp/home"):
        os.makedirs(d, exist_ok=True)
    try:
        shutil.copytree("/opt/mplconfig", "/tmp/mpl", dirs_exist_ok=True)
    except OSError:
        os.makedirs("/tmp/mpl", exist_ok=True)
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": "/tmp/home",
        "LANG": "C.UTF-8",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONPATH": "/opt/sandbox/lib",
        "PYTHONDONTWRITEBYTECODE": "1",
        "MPLCONFIGDIR": "/tmp/mpl",
        "MPLBACKEND": "Agg",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
    }
    oom_before = oom_kills()
    started = time.monotonic()
    proc = subprocess.Popen(
        [sys.executable, "-B", "-s", "/code/main.py"],
        cwd="/tmp/work",
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        preexec_fn=child_setup,
    )
    out, err = {}, {}
    threads = [threading.Thread(target=reader, args=(proc.stdout, out)), threading.Thread(target=reader, args=(proc.stderr, err))]
    for t in threads:
        t.start()
    timed_out = False
    try:
        code = proc.wait(timeout=TIMEOUT_MS / 1000)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        code = proc.wait()
    # Leftover processes (the group, or ones that escaped it with setsid) may hold the pipes open:
    # kill every process in the container except PID 1 (init) and this wrapper.
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        pass
    kill_others()
    for t in threads:
        t.join(timeout=5)
    duration = int((time.monotonic() - started) * 1000)
    oom = oom_kills() > oom_before
    files, total, truncated = collect_outputs()
    result = {
        "checks": "passed",
        "exitCode": code,
        "timedOut": timed_out,
        "oomKilled": oom,
        "durationMs": duration,
        "stdout": out.get("text", ""),
        "stderr": err.get("text", ""),
        "stdoutTruncated": out.get("truncated", False),
        "stderrTruncated": err.get("truncated", False),
        "files": files,
        "outputBytes": total,
        "outputTruncated": truncated,
    }
    sys.stdout.write("\n" + MARKER + json.dumps(result) + "\n")
    sys.stdout.flush()


# ---------------------------------------------------------------- sessions (plans/23 step 3, image 7)
#
# `entry.py --session`: one container that keeps its Python variables between runs. The isolation
# check runs once, before anything else; a session that fails it reports that and never runs a cell.
# Then this process becomes the session's kernel: it connects to the runner's socket in the session's
# own folder (/session/session.sock, mounted read-only; under gVisor runsc needs --host-uds=open), says
# hello, and reads one cell at a time (one JSON line). Each cell runs with exec in one shared namespace,
# stdout and stderr captured at the file-descriptor level (subprocesses included), and the reply is one
# JSON line: the streams, the error, and only the /output files that are new or changed since the last
# cell. Processes a cell leaves behind are killed after it; variables stay, processes don't.
#
# Time limits are the runner's: a cell that runs too long ends the whole session (the runner kills the
# container), never just the cell; a half-finished Python process can't be trusted.

SESSION_SOCKET = "/session/session.sock"
SESSION_ENV = {
    "PATH": "/usr/local/bin:/usr/bin:/bin",
    "HOME": "/tmp/home",
    "LANG": "C.UTF-8",
    "PYTHONIOENCODING": "utf-8",
    "PYTHONPATH": "/opt/sandbox/lib",
    "PYTHONDONTWRITEBYTECODE": "1",
    "MPLCONFIGDIR": "/tmp/mpl",
    "MPLBACKEND": "Agg",
    "OPENBLAS_NUM_THREADS": "1",
    "OMP_NUM_THREADS": "1",
}


def _send(sock, obj):
    sock.sendall(json.dumps(obj).encode("utf-8") + b"\n")


def _connect():
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(SESSION_SOCKET)
    return s


def scan_outputs(seen):
    """/output now: the files new or changed since `seen` (name → sha256) with their bytes, within the
    caps; the new `seen`; the names gone since; and the bytes /output uses in all."""
    import hashlib

    files, total, truncated, used, now = [], 0, False, 0, {}
    for root, dirs, names in os.walk("/output", followlinks=False):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(root, name)
            rel = os.path.relpath(path, "/output")
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            try:
                with open(path, "rb") as f:
                    data = f.read(OUTPUT_MAX + 1)
            except OSError:
                continue
            used += len(data)
            digest = hashlib.sha256(data).hexdigest()
            if seen.get(rel) == digest:
                now[rel] = digest
                continue
            if len(files) >= OUTPUT_FILES_MAX or total + len(data) > OUTPUT_MAX:
                truncated = True
                if rel in seen:  # not reported: still counts as changed next time
                    now[rel] = seen[rel]
                continue
            now[rel] = digest
            total += len(data)
            files.append({"name": rel, "size": len(data), "b64": base64.b64encode(data).decode("ascii")})
    removed = sorted(n for n in seen if n not in now)
    return files, total, truncated, used, now, removed


class _Capture:
    """Points a file descriptor (1 or 2) at a pipe drained by a thread, up to STREAM_MAX kept."""

    def __init__(self, fd):
        self.fd = fd
        self.saved = os.dup(fd)
        r, w = os.pipe()
        self.sink = {}
        self.thread = threading.Thread(target=reader, args=(os.fdopen(r, "rb", buffering=0), self.sink), daemon=True)
        self.thread.start()
        os.dup2(w, fd)
        os.close(w)

    def stop(self):
        os.dup2(self.saved, self.fd)
        os.close(self.saved)
        self.thread.join(timeout=5)
        return self.sink.get("text", ""), self.sink.get("truncated", False)


def reap_children(limit_s=1.0):
    """Collects the kernel's killed children, so they don't stay as zombies counting against pids."""
    deadline = time.monotonic() + limit_s
    while time.monotonic() < deadline:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            time.sleep(0.01)


def run_cell(code, ns, n):
    """Runs one cell in `ns`. Like a notebook, a last line that is an expression shows its value.
    Returns (exitCode, exception): 0 and None when it finished; a traceback goes to stderr."""
    import ast
    import linecache
    import traceback

    filename = f"<cell {n}>"
    linecache.cache[filename] = (len(code), None, code.splitlines(True), filename)
    try:
        tree = ast.parse(code, filename, "exec")
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last = ast.Expression(tree.body.pop().value)
        exec(compile(tree, filename, "exec"), ns)
        if last is not None:
            value = eval(compile(last, filename, "eval"), ns)
            if value is not None:
                print(repr(value))
        return 0, None
    except SystemExit as e:
        if e.code is None or e.code == 0:
            return 0, None
        if isinstance(e.code, int):
            return e.code, None
        print(e.code, file=sys.stderr)
        return 1, None
    except BaseException as e:  # noqa: BLE001 - the cell's own error, shown like Python shows it
        te = traceback.TracebackException.from_exception(e)
        # Only the cell's frames, not this file's.
        te.stack = traceback.StackSummary.from_list([f for f in te.stack if f.filename != __file__])
        sys.stderr.write("Traceback (most recent call last):\n" if te.stack else "")
        sys.stderr.write("".join(te.stack.format()))
        sys.stderr.write("".join(te.format_exception_only()))
        return 1, "".join(te.format_exception_only()).strip()[:2000]


def session_main():
    try:
        expect = json.loads(os.environ["SANDBOX_EXPECT"])
        failures = check_isolation(expect, session=True)
    except Exception as e:
        failures = [f"no usable SANDBOX_EXPECT ({type(e).__name__})"]
    if failures:
        try:
            _send(_connect(), {"hello": 1, "checks": "failed", "checkFailures": failures})
        except OSError:
            pass
        return
    # The same environment a one-shot run's process gets (sitecustomize: Arabic in charts).
    for d in ("/tmp/work", "/tmp/home"):
        os.makedirs(d, exist_ok=True)
    try:
        shutil.copytree("/opt/mplconfig", "/tmp/mpl", dirs_exist_ok=True)
    except OSError:
        os.makedirs("/tmp/mpl", exist_ok=True)
    os.environ.clear()
    os.environ.update(SESSION_ENV)
    os.chdir("/tmp/work")
    sys.path.insert(0, "/opt/sandbox/lib")
    import importlib
    import types

    importlib.import_module("sitecustomize")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (OUTPUT_MAX, OUTPUT_MAX))
    # Nothing goes to the container's own streams; each cell's are captured.
    devnull = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(devnull, fd)
    os.close(devnull)

    sock = _connect()
    lines = sock.makefile("rb")
    _send(sock, {"hello": 1, "checks": "passed"})
    main_mod = types.ModuleType("__main__")
    main_mod.__dict__["__builtins__"] = __builtins__
    sys.modules["__main__"] = main_mod
    ns = main_mod.__dict__
    seen = {}
    n = 0
    while True:
        line = lines.readline()
        if not line:
            return
        try:
            req = json.loads(line)
        except ValueError:
            return
        if req.get("op") != "run" or not isinstance(req.get("code"), str):
            return
        n += 1
        oom_before = oom_kills()
        started = time.monotonic()
        sys.stdout.flush()
        sys.stderr.flush()
        out, err = _Capture(1), _Capture(2)
        try:
            code, exception = run_cell(req["code"], ns, n)
        finally:
            try:
                sys.stdout.flush()
                sys.stderr.flush()
            except Exception:
                pass
            # Leftover processes may hold the pipes open: a session keeps variables, not processes.
            kill_others()
            reap_children()
            stdout, stdout_trunc = out.stop()
            stderr, stderr_trunc = err.stop()
        files, total, truncated, used, seen, removed = scan_outputs(seen)
        _send(
            sock,
            {
                "checks": "passed",
                "exitCode": code,
                "exception": exception,
                "timedOut": False,
                "oomKilled": oom_kills() > oom_before,
                "durationMs": int((time.monotonic() - started) * 1000),
                "stdout": stdout,
                "stderr": stderr,
                "stdoutTruncated": stdout_trunc,
                "stderrTruncated": stderr_trunc,
                "files": files,
                "outputBytes": total,
                "outputTruncated": truncated,
                "outputUsed": used,
                "removed": removed,
            },
        )


if __name__ == "__main__":
    if sys.argv[1:] == ["--session"]:
        session_main()
    else:
        main()
