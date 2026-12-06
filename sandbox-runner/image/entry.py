"""Container entrypoint: runs /code/main.py once, then reports the result and /output as one JSON line.

Runs as the unprivileged sandbox user inside a container with no network, a read-only root, and
tmpfs /tmp and /output. The user code runs in a child process group with its own time limit; the
outer runner enforces the wall-clock limit again by killing the container.

Before any user code runs, check_isolation() compares what the kernel actually applied with what the
runner asked for (SANDBOX_EXPECT). A container engine may accept a flag and ignore it; if anything is
missing, the user code never runs and the result says which checks failed (fail closed).

`entry.py --session` (image 7): a session that keeps its variables between runs; see session_main().
Image 8 (plans/24 step 1): a session also runs shell commands in /workspace (`exec`) and syncs files
there (`sync`); see the workspace section below.
"""

import base64
import errno
import hashlib
import json
import os
import resource
import shutil
import signal
import socket
import stat as stat_mod
import subprocess
import sys
import threading
import time

MARKER = "@@ONESPACE_RESULT@@"
TIMEOUT_MS = int(os.environ.get("SANDBOX_TIMEOUT_MS", "30000"))
OUTPUT_MAX = int(os.environ.get("SANDBOX_OUTPUT_MAX", str(20 * 1024 * 1024)))
OUTPUT_FILES_MAX = int(os.environ.get("SANDBOX_OUTPUT_FILES_MAX", "50"))
STREAM_MAX = int(os.environ.get("SANDBOX_STREAM_MAX", str(64 * 1024)))
# The /workspace tmpfs's size (sessions of image 8): a synced file may be as large as that.
WORKSPACE_MAX = int(os.environ.get("SANDBOX_WORKSPACE_MAX", "0"))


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
    # A session's shell workspace (image 8): a tmpfs no larger than asked for.
    if session and expect.get("workspaceBytes"):
        check("/workspace size", lambda: "/workspace" in mounts and size_at_most("/workspace", expect["workspaceBytes"]))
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
    # A synced /workspace file may be as large as the workspace (its tmpfs bounds it in any case).
    fsize = max(OUTPUT_MAX, WORKSPACE_MAX)
    resource.setrlimit(resource.RLIMIT_FSIZE, (fsize, fsize))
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
    ws = Workspace()
    n = 0
    while True:
        line = lines.readline()
        if not line:
            return
        try:
            req = json.loads(line)
        except ValueError:
            return
        if req.get("op") == "exec" and isinstance(req.get("command"), str):
            _send(sock, ws.exec(req))
            continue
        if req.get("op") == "sync" and isinstance(req.get("files"), list):
            if not ws.sync(req, sock, lines):
                return
            continue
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


# ---------------------------------------------------------------- the shell workspace (plans/24 step 1, image 8)
#
# A session's /workspace is a tmpfs of its own (the runner sizes it). Two more ops on the session socket:
#
#   exec: `bash -lc <command>` in /workspace as this same unprivileged user, a fresh process each time
#         (nothing from the Python namespace above, nothing from the last command but its files), with
#         its own time limit; stdout and stderr keep their first and last parts and say how much was cut.
#         Processes it leaves behind are killed after it, as after a cell. The reply lists the files
#         under /workspace that are new, changed or removed by the command (not /workspace/.tmp/, the
#         scratch folder, never kept), with their bytes up to the session's output size.
#   sync: makes /workspace match what the app lists, by path and sha256. It plans first and applies
#         nothing when a path is unsafe, data is missing or the total is over the limit; then it reads
#         the bytes of only the files that differ (a JSON header line, then the raw bytes, per file).
#
# How changes are found: a baseline of every file (path → size, mtime, ctime, inode, sha256), refreshed
# just before each command (so what a Python run wrote isn't this command's) and after it. A file is
# hashed again only when its stat changed (a program can't set ctime back, so a change can't hide), so
# the cost is one stat walk plus hashing what the command touched. The app's synced files go into the
# baseline: the next command doesn't report them. Links are never followed: not when walking or
# hashing, and a synced path that goes through a link is refused.

WORKSPACE = "/workspace"
SCRATCH = ".tmp"
SCAN_MAX = 50_000
CHANGES_MAX = 50
EXEC_ENV = {**SESSION_ENV, "TERM": "dumb", "SHELL": "/bin/bash", "USER": "sandbox", "LOGNAME": "sandbox", "PWD": WORKSPACE}


class HeadTail:
    """Drains a pipe, keeping its first and last `keep` bytes and counting all of it."""

    def __init__(self, keep):
        self.keep = keep
        self.head = bytearray()
        self.tail = bytearray()
        self.total = 0

    def drain(self, pipe):
        while True:
            chunk = pipe.read(65536)
            if not chunk:
                break
            self.total += len(chunk)
            room = self.keep - len(self.head)
            if room > 0:
                self.head += chunk[:room]
                chunk = chunk[room:]
            if chunk:
                self.tail += chunk
                if len(self.tail) > self.keep:
                    del self.tail[: len(self.tail) - self.keep]

    def result(self):
        """(text, bytes cut): the first part, a line saying how much was cut, the last part."""
        head, tail = bytes(self.head), bytes(self.tail)
        if self.total <= len(head) + len(tail):
            return (head + tail).decode("utf-8", "replace"), 0
        # Cut on character boundaries (no half an Arabic letter at either edge).
        end = len(head)
        while end and (head[end - 1] & 0xC0) == 0x80:
            end -= 1
        if end and head[end - 1] >= 0xC0:
            # A lead byte whose sequence didn't fit: drop it with its continuation bytes.
            need = 2 if head[end - 1] < 0xE0 else 3 if head[end - 1] < 0xF0 else 4
            if len(head) - (end - 1) < need:
                head = head[: end - 1]
        start = 0
        while start < len(tail) and (tail[start] & 0xC0) == 0x80:
            start += 1
        tail = tail[start:]
        cut = self.total - len(head) - len(tail)
        return head.decode("utf-8", "replace") + f"\n[... {cut:,} bytes cut ...]\n" + tail.decode("utf-8", "replace"), cut


def _read_nofollow(path, limit=None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as f:
        return f.read() if limit is None else f.read(limit)


def _sha256_file(path):
    h = hashlib.sha256()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def path_ok(p):
    """A path relative to /workspace with no way out: no leading /, no . or .., no empty parts, not the scratch."""
    if not isinstance(p, str) or not p or "\0" in p or p.startswith("/"):
        return False
    try:
        if len(p.encode("utf-8")) > 1024:
            return False
    except UnicodeEncodeError:
        return False
    parts = p.split("/")
    return parts[0] != SCRATCH and all(x not in ("", ".", "..") and len(x.encode("utf-8")) <= 255 for x in parts)


class Workspace:
    def __init__(self):
        self.base = {}  # path → (size, mtime_ns, ctime_ns, ino, sha256)

    def scan(self):
        """/workspace now against the baseline: (path → stat and sha256, whether it stopped at SCAN_MAX)."""
        now, over = {}, False
        stack = [""]
        while stack:
            rel = stack.pop()
            try:
                it = os.scandir(os.path.join(WORKSPACE, rel) if rel else WORKSPACE)
            except OSError:
                continue
            with it:
                for e in it:
                    p = f"{rel}/{e.name}" if rel else e.name
                    if p == SCRATCH:
                        continue
                    try:
                        st = e.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if stat_mod.S_ISDIR(st.st_mode):
                        stack.append(p)
                    elif stat_mod.S_ISREG(st.st_mode):
                        if len(now) >= SCAN_MAX:
                            over = True
                            continue
                        key = (st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_ino)
                        old = self.base.get(p)
                        if old and old[:4] == key:
                            now[p] = old
                            continue
                        try:
                            now[p] = key + (_sha256_file(os.path.join(WORKSPACE, p)),)
                        except OSError:
                            continue
        return now, over

    @staticmethod
    def ensure_scratch():
        path = os.path.join(WORKSPACE, SCRATCH)
        try:
            if os.path.islink(path) or (os.path.lexists(path) and not os.path.isdir(path)):
                os.unlink(path)
            os.makedirs(path, exist_ok=True)
        except OSError:
            pass

    @staticmethod
    def used(base):
        return sum(v[0] for v in base.values())

    # ------------------------------------------------------------ exec

    def exec(self, req):
        timeout_s = max(0.1, float(req.get("timeoutMs", 60000)) / 1000)
        keep = int(req.get("keepBytes", 15 * 1024))
        data_max = int(req.get("dataMax", OUTPUT_MAX))
        self.base, _ = self.scan()
        self.ensure_scratch()
        oom_before = oom_kills()
        started = time.monotonic()
        out, err = HeadTail(keep), HeadTail(keep)
        proc = subprocess.Popen(
            ["/bin/bash", "-lc", req["command"]],
            cwd=WORKSPACE,
            env=dict(EXEC_ENV),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            preexec_fn=child_setup,
        )
        threads = [threading.Thread(target=out.drain, args=(proc.stdout,), daemon=True), threading.Thread(target=err.drain, args=(proc.stderr,), daemon=True)]
        for t in threads:
            t.start()
        timed_out = False
        try:
            code = proc.wait(timeout=timeout_s)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
            code = proc.wait()
        # What the command left running (in its group or not): a session keeps files, not processes.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        kill_others()
        reap_children()
        for t in threads:
            t.join(timeout=5)
        for pipe in (proc.stdout, proc.stderr):
            try:
                pipe.close()
            except OSError:
                pass
        duration = int((time.monotonic() - started) * 1000)
        stdout, stdout_cut = out.result()
        stderr, stderr_cut = err.result()
        now, over = self.scan()
        changes = []
        for p in sorted(set(now) | set(self.base)):
            a, b = self.base.get(p), now.get(p)
            if a and b and a[4] == b[4]:
                continue
            if b is None:
                if over:  # not walked this time: not known to be gone
                    now[p] = a
                    continue
                changes.append({"path": p, "kind": "removed", "size": None, "sha256": None})
            else:
                changes.append({"path": p, "kind": "changed" if a else "added", "size": b[0], "sha256": b[4]})
        listed, data_bytes = changes[:CHANGES_MAX], 0
        for c in listed:
            if c["kind"] == "removed":
                continue
            if data_bytes + c["size"] > data_max:
                c["dataOmitted"] = True
                continue
            try:
                data = _read_nofollow(os.path.join(WORKSPACE, c["path"]), c["size"] + 1)
            except OSError:
                c["dataOmitted"] = True
                continue
            if hashlib.sha256(data).hexdigest() != c["sha256"]:  # changed since the scan (can't be: nothing runs)
                c["dataOmitted"] = True
                continue
            data_bytes += len(data)
            c["b64"] = base64.b64encode(data).decode("ascii")
        self.base = now
        return {
            "checks": "passed",
            "exitCode": code,
            "timedOut": timed_out,
            "oomKilled": oom_kills() > oom_before,
            "durationMs": duration,
            "stdout": stdout,
            "stderr": stderr,
            "stdoutTruncated": stdout_cut > 0,
            "stderrTruncated": stderr_cut > 0,
            "stdoutBytes": out.total,
            "stderrBytes": err.total,
            "stdoutCutBytes": stdout_cut,
            "stderrCutBytes": stderr_cut,
            "changes": listed,
            "changesTotal": len(changes),
            "changesTruncated": len(changes) > len(listed) or over,
            "workspaceBytes": self.used(self.base),
        }

    # ------------------------------------------------------------ sync

    @staticmethod
    def _check_path(p):
        """None when p can be written or removed safely; else why not."""
        if not path_ok(p):
            return "outside /workspace"
        parts = p.split("/")
        cur = WORKSPACE
        for name in parts[:-1]:
            cur = os.path.join(cur, name)
            try:
                st = os.lstat(cur)
            except FileNotFoundError:
                return None
            if stat_mod.S_ISLNK(st.st_mode):
                return "goes through a link"
            if not stat_mod.S_ISDIR(st.st_mode):
                return "a part of it is a file, not a folder"
        try:
            if stat_mod.S_ISDIR(os.lstat(os.path.join(WORKSPACE, p)).st_mode):
                return "is a folder"
        except FileNotFoundError:
            pass
        return None

    @staticmethod
    def _dir_fd(parts, create):
        """An fd of /workspace/<parts…>, opened one part at a time, never through a link (O_NOFOLLOW at
        each step: a link swapped in after the check is refused too). Creates missing folders when asked."""
        fd = os.open(WORKSPACE, os.O_RDONLY | os.O_DIRECTORY)
        try:
            for name in parts:
                flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
                try:
                    nfd = os.open(name, flags, dir_fd=fd)
                except FileNotFoundError:
                    if not create:
                        raise
                    os.mkdir(name, 0o755, dir_fd=fd)
                    nfd = os.open(name, flags, dir_fd=fd)
                os.close(fd)
                fd = nfd
            return fd
        except BaseException:
            os.close(fd)
            raise

    def _write(self, p, data):
        parts = p.split("/")
        fd = self._dir_fd(parts[:-1], create=True)
        tmp = f".onespace-sync-{time.monotonic_ns()}"
        try:
            wfd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644, dir_fd=fd)
            try:
                view = memoryview(data)
                while view:
                    view = view[os.write(wfd, view) :]
            finally:
                os.close(wfd)
            # Over whatever is there: a file, or a link (the link itself is replaced, never followed).
            os.rename(tmp, parts[-1], src_dir_fd=fd, dst_dir_fd=fd)
        except BaseException:
            try:
                os.unlink(tmp, dir_fd=fd)
            except OSError:
                pass
            raise
        finally:
            os.close(fd)

    def _unlink(self, p):
        parts = p.split("/")
        fd = self._dir_fd(parts[:-1], create=False)
        try:
            os.unlink(parts[-1], dir_fd=fd)
        finally:
            os.close(fd)

    def sync(self, req, sock, lines):
        """Plans, replies, then applies with the bytes the runner sends for `need`. Returns False when the
        stream broke mid-way (the session ends: what's applied is unknown to the runner)."""
        self.base, over = self.scan()
        self.ensure_scratch()
        listed, bad = {}, {}
        for f in req.get("files") or []:
            p = f.get("path") if isinstance(f, dict) else None
            why = self._check_path(p)
            if why:
                bad[str(p)] = why
            else:
                listed[p] = f
        remove = set()
        for p in req.get("remove") or []:
            why = self._check_path(p)
            if why:
                bad[str(p)] = why
            else:
                remove.add(p)
        if bad:
            _send(sock, {"phase": "plan", "ok": False, "reason": "badPath", "paths": bad})
            return True
        if req.get("complete") and not over:
            remove |= {p for p in self.base if p not in listed}
        remove -= set(listed)
        by_sha = {}
        for p, v in sorted(self.base.items()):
            by_sha.setdefault(v[4], p)
        plan, need, missing = [], [], []
        for p, f in sorted(listed.items()):
            have = self.base.get(p)
            if have and have[4] == f.get("sha256"):
                continue
            if f.get("data"):
                plan.append(("put", p, f))
                need.append(p)
            elif f.get("sha256") in by_sha:
                plan.append(("copy", p, f))
            else:
                missing.append(p)
        if missing:
            _send(sock, {"phase": "plan", "ok": False, "reason": "missingFiles", "missing": missing})
            return True
        removing = sorted(p for p in remove if p in self.base)
        after = dict(self.base)
        for p in removing:
            after.pop(p, None)
        for kind, p, f in plan:
            size = int(f.get("size", 0)) if kind == "put" else self.base[by_sha[f["sha256"]]][0]
            after[p] = (size, 0, 0, 0, f.get("sha256"))
        total, limit = self.used(after), int(req.get("limitBytes", 0))
        if limit and total > limit:
            _send(sock, {"phase": "plan", "ok": False, "reason": "workspaceFull", "bytes": total, "limitBytes": limit})
            return True
        _send(sock, {"phase": "plan", "ok": True, "need": need})
        added, replaced, errors = [], [], {}
        # Copies read their source before any put or removal changes it.
        copies = {}
        for kind, p, f in plan:
            if kind == "copy":
                try:
                    copies[p] = _read_nofollow(os.path.join(WORKSPACE, by_sha[f["sha256"]]))
                except OSError as e:
                    errors[p] = f"could not copy ({e.strerror or type(e).__name__})"
        for kind, p, f in plan:
            if kind == "put":
                try:
                    h = json.loads(lines.readline())
                    size = int(h["size"])
                except (ValueError, KeyError, TypeError):
                    return False
                if h.get("path") != p or size < 0:
                    return False
                data = lines.read(size) if size else b""
                if len(data) != size:
                    return False
            elif p in copies:
                data = copies[p]
            else:
                continue
            if hashlib.sha256(data).hexdigest() != f.get("sha256"):
                errors[p] = "the data does not match its sha256"
                continue
            try:
                self._write(p, data)
                (replaced if p in self.base else added).append(p)
            except OSError as e:
                errors[p] = "goes through a link" if e.errno in (errno.ELOOP, errno.ENOTDIR) else f"could not write ({e.strerror or type(e).__name__})"
        removed = []
        for p in removing:
            try:
                self._unlink(p)
                removed.append(p)
            except FileNotFoundError:
                pass
            except OSError as e:
                errors[p] = "goes through a link" if e.errno in (errno.ELOOP, errno.ENOTDIR) else f"could not remove ({e.strerror or type(e).__name__})"
        # The app's files are the baseline: the next command doesn't report them.
        self.base, _ = self.scan()
        _send(
            sock,
            {
                "phase": "done",
                "added": added,
                "replaced": replaced,
                "removed": removed,
                "unchanged": len(listed) - len(added) - len(replaced) - len([p for p in errors if p in listed]),
                "errors": errors,
                "workspaceBytes": self.used(self.base),
                "workspaceFiles": len(self.base),
            },
        )
        return True


if __name__ == "__main__":
    if sys.argv[1:] == ["--session"]:
        session_main()
    else:
        main()
