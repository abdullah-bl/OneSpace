# sandbox-runner

A small standalone Bun HTTP service that runs analysis code in a fresh Docker container per run, or
in a session that keeps its variables between runs (see *Sessions*).
It is the **only** process with Docker access: OneBase never gets the Docker socket. OneBase sends
the code plus the bytes of files it already checked with `access.ts`; the runner never sees the
database (plans/02 rule 7).

## Start

```bash
cd sandbox-runner
bun install
bun run build-image                       # docker build -t onespace-sandbox:9 image  (needs internet once)
export SANDBOX_SECRET="$(openssl rand -hex 32)"
bun run start                             # http://127.0.0.1:8787
```

Then give OneBase the same values (Environment page or `onebase env set`):

```bash
onebase env set SANDBOX_URL http://127.0.0.1:8787
onebase env set SANDBOX_SECRET "$SANDBOX_SECRET"
# Only if the runner reaches the app under another address than its public URL (made tools' calls):
onebase env set SANDBOX_BRIDGE_URL http://10.0.0.20:8090/sandbox/bridge
```

The user running the runner must be able to use Docker (member of the `docker` group). Run it as
its own systemd service; OneBase's user should not be in the `docker` group.

| variable | default | |
|---|---|---|
| `SANDBOX_SECRET` | — (required, ≥16 chars) | shared secret, `Authorization: Bearer …` |
| `SANDBOX_HOST` / `SANDBOX_PORT` | `127.0.0.1` / `8787` | keep it on loopback |
| `SANDBOX_IMAGE` | `onespace-sandbox:9` | the run image; its real version is read from its labels |
| `SANDBOX_DOCKER_HOST` | — (the docker CLI's default) | engine API socket, e.g. `unix:///run/kiri/docker.sock` (see *Other engines*) |
| `SANDBOX_RUNTIME` | `auto` | `auto` uses gVisor (`runsc`) when the engine lists it, else the engine's default; `runc`/`runsc` are refused (503, `/health` `ok: false`) if the engine doesn't list them |
| `SANDBOX_REQUIRE_GVISOR` | `off` | `on`: every run is refused (503, `reason: "gvisorRequired"`) and `/health` says `ok: false` unless the runtime is `runsc`; can't be combined with `SANDBOX_RUNTIME=runc` |
| `SANDBOX_MAX_CONCURRENCY` | `2` | containers at once; extra runs wait |
| `SANDBOX_INSTANCE` | `1` | this runner's container label (runs and sessions); give each runner on one Docker host its own |
| `SANDBOX_MAX_SESSIONS` | `8` | sessions at once; a new one ends the longest-idle session, never a busy one; all busy: 503 `sessionsFull` |
| `SANDBOX_SESSION_IDLE_MS` / `SANDBOX_SESSION_MAX_AGE_MS` | 1200000 / 7200000 | a session ends after 20 min without a run, or 2 h after it started (never during a run) |
| `SANDBOX_WARM` | `2` | session containers started ahead (no files, no owner, past the isolation check); they count toward `SANDBOX_MAX_SESSIONS`; `0` turns the pool off |
| `SANDBOX_SESSION_DISK_MB` | `SANDBOX_MAX_INPUT_MB` + `SANDBOX_MAX_OUTPUT_MB` | a session's `/input` and `/output` together |
| `SANDBOX_WORKSPACE_MB` | `200` | what a session's `/workspace` (the shell's, see *The shell*) may hold from the app; a sync over it is refused (413 `workspaceFull`). Its tmpfs is this plus the output size, and it uses the session's memory as it fills |
| `SANDBOX_MAX_TIMEOUT_MS` / `_MEMORY_MB` / `_CPUS` / `_PIDS` / `_OUTPUT_MB` | 120000 / 2048 / 2 / 256 / 50 | ceilings; request limits are clamped to them |
| `SANDBOX_MAX_INPUT_MB` | `100` | total input bytes per run |
| `SANDBOX_WORKDIR` | `$TMPDIR/onespace-sandbox` | per-run input/code dirs, deleted after each run |

## Documents (image 2)

The image also renders outputs as files: `import onespace_doc; onespace_doc.main()` reads
`/input/doc.json` (`{title, kind: "markdown"|"html", content, format: "docx"|"pdf"|"pptx"}`) and writes
`/output/out.<format>`, with Arabic right-to-left (Word bidi paragraphs, PowerPoint `rtl`, PDF via
WeasyPrint/Pango with Noto Naskh Arabic). OneBase sends this fixed code (`app/onebase/lib/docExport.ts`);
the model never writes it. HTML is rendered with only `data:` URLs allowed (no `file://`).
Image 2 adds python-docx, python-pptx, WeasyPrint, markdown-it-py, Noto fonts and Pango; rebuild with
`bun run build-image` after pulling.

## The bridge to OneSpace (image 5, plans/21 §6)

A tool someone made (a script saved in a skill, run with `run_tool`) can call OneSpace, never the
network: `onespace.connect(connector, tool, args)`, `onespace.read("list"|"file", id)`,
`onespace.write("list"|"output", …)` and `onespace.args()` (image/helpers.py). For such a run OneBase
sends `bridge: { url, token }`. The runner opens a unix socket in that run's own directory, mounts the
directory read-only at `/bridge` (entry.py checks it is read-only), and forwards each call — one JSON
line — to `url` with the header `X-Run-Token: <token>`; OneSpace's answer goes back as one line. The
container keeps `--network none`. Per run: at most 200 calls, 1 MB a request, 4 MB a reply, 60 s a
call; the socket closes with the run, and OneSpace refuses the token after it (and after its time
limit). OneSpace decides every call, as whoever runs the tool, with the same checks as a direct call.

The runner must reach the app at that `url`: OneBase uses `SANDBOX_BRIDGE_URL`, else its public URL
(`ONEBASE_URL` / `APP_ORIGIN`) + `/sandbox/bridge`. Under gVisor, a host unix socket needs runsc's
`--host-uds=open` (in the runtime's `runtimeArgs`); without it the script's calls fail and say so,
and `/health`'s `gvisor.bridge` is `false` (see *gVisor*).

## API

- `GET /health` → `{ ok, docker, image, runtime, requireGvisor, gvisor, runner, imageVersion, features, checks }` (no secret needed,
  nothing secret in it). `gvisor` is `null` unless the runtime is `runsc`; then
  `{ bridge, hostUds, by, error? }`: whether a script can reach the bridge socket under gVisor
  (`true`/`false`, `null` when unknown), the `--host-uds` value Docker passes to runsc (`null` when its
  `runtimeArgs` don't say), and `by: "runtimeArgs" | "selfTest"` (see *gVisor*). `runner` is this runner's API version (`RUNNER_PROTOCOL` in `src/server.ts`;
  bump it when the API changes). `imageVersion` and `features` are read from the run image's own labels
  (`onespace.sandbox.version`, `onespace.sandbox.features` in `image/Dockerfile`), not from its tag:
  `null` / `[]` for an image built before them. `checks`: the image runs the isolation check. The app
  holds the versions it needs (`app/onebase/lib/sandboxHealth.ts`) and shows «بيئة التحليل» in the
  admin console as working, out of date (what is old, and the command that fixes it), not reachable or
  not set up; a made tool (`run_tool`) on a runner or image without the bridge is refused up front.
- `POST /run` with `Authorization: Bearer $SANDBOX_SECRET`, body
  `{ code, files: [{ name, b64 }], limits?: { timeoutMs, memoryMb, cpus, pids, outputMb }, bridge?: { url, token } }` →
  `{ ok, exitCode, timedOut, oomKilled, durationMs, stdout, stderr, stdoutTruncated, files: [{ name, size, sha256, b64 }], outputBytes, outputTruncated, error?, limits, runtime, image, inputs: [{ name, size, sha256 }] }`.
- `POST /sessions/:key/run` (protocol 2, image 7): the same body and result as `/run`, plus
  `session: "new" | "continued"`, `received` (the names this run wrote into `/input`), `removed` (the
  `/output` files gone since the last run), `exception?` (the cell's error in one line) and
  `sessionEnded?` (`timeout`, `oom`, `exited`, `output`, …: this run ended the session). A file the session
  already has may be sent as `{ name, sha256 }`; `inputs` lists every file in the session's `/input`,
  `files` only the `/output` files new or changed since the last run. Refusals carry a `reason`:
  409 `missingFiles` (`missing: [names]`, `session`: send those with `b64`), 413 `sessionDiskFull`,
  503 `sessionsFull` (every session busy), 503 `sessionsUnsupported` (the image has no sessions).
  `:key` is an opaque hash from the app, `[A-Za-z0-9_-]{16,128}`.
- `POST /sessions/:key/exec` (protocol 3, image 8): `{ command, timeoutSeconds?, files?, remove?, complete?, limits?, bridge? }` →
  `{ ok, exitCode, timedOut, oomKilled, durationMs, stdout, stderr, stdoutTruncated, stderrTruncated, stdoutBytes, stderrBytes,
  stdoutCutBytes, stderrCutBytes, changes: [{ path, kind: "added"|"changed"|"removed", size, sha256, b64?, dataOmitted? }],
  changesTotal, changesTruncated, workspaceBytes, error?, limits, runtime, image, session, sessionEnded?, synced? }`.
  See *The shell*. `files` / `remove` / `complete` sync `/workspace` first, as `PUT …/files` does
  (`synced` is its result). Refusals: those of a sync, and 503 `execUnsupported` (an image without `exec`).
- `PUT /sessions/:key/files` (protocol 3, image 8): `{ files: [{ path, sha256?, b64? }], remove?: [path], complete? }` →
  `{ session, added, replaced, removed, unchanged, errors, workspaceBytes, workspaceFiles, limitBytes }`. Starts
  the session when there is none. Refusals: 400 `badPath` (`paths: { path: why }`), 409 `missingFiles`
  (`missing: [paths]`), 413 `workspaceFull` (`bytes`, `limitBytes`, and a sentence with both in MB).
- `DELETE /sessions/:key` → `{ ended }` (ends it even during a run; that run says the session ended).
- `GET /sessions` → `{ sessions: [{ key, ageMs, idleMs, busy, runs, memoryBytes, memoryLimitBytes }], max }`:
  no code, no files, no output.

## Sessions (image 7, plans/23 step 3)

A session is one container that keeps its Python variables between runs (one per chat and person;
the app makes the key). The first run with a key starts it: the same `docker run` isolation as a
one-shot run (`containerArgs` in `src/docker.ts`), with `entry.py --session` and no `/code`. The memory,
CPU, pids and `/output` size of the first run are held for the session's life; each run has its own
time limit. Mounted read-only: `/input` (the session's files), `/bridge` and `/session`.

- **Isolation check once, first.** `entry.py --session` runs the same check as a one-shot run before
  anything else (`/session` must be read-only, there is no `/code`). A session that fails it reports
  the failures and exits: it never runs a cell, and the run's result is
  `error: "sandbox isolation check failed: …"`.
- **Cells.** The runner listens on `/session/session.sock` in the session's own folder; the container
  connects (under gVisor this needs `--host-uds=open`, as the bridge does), says hello, and gets one cell
  (one JSON line) at a time. It runs with `exec` in one namespace (a module named `__main__`), with
  stdout and stderr captured at the file-descriptor level (64 KB each, subprocesses included); like a
  notebook, a last line that is an expression prints its value. An error goes to stderr as a traceback
  of the cell's own lines and does not end the session; neither does `sys.exit`. Processes a cell leaves
  running are killed and reaped after it: a session keeps variables, not processes (threads stay).
  Environment, fonts and the Arabic chart hook (`sitecustomize.py`) are the same as in a one-shot run.
- **Time.** A run that outlives its limit (+1.5 s) ends the whole session: the container is removed,
  never just the cell, and the next run says `session: "new"`. Out of memory, the process ending, or
  an output over the limit end it the same way.
- **Files.** Runs send only what the session lacks; the rest by `sha256`. Same name and hash: nothing is
  written; same hash under another name: copied; same name with new bytes: replaced. `/input` and
  `/output` together are held to `SANDBOX_SESSION_DISK_MB`.
- **The bridge.** A session run that carries `bridge` opens its own socket in the session's `/bridge`
  with that run's token, and removes it when the run ends. Between runs there is no socket, and nothing
  in the runner or the container keeps a token (the container never sees it).
- **Room.** At most `SANDBOX_MAX_SESSIONS`; a new session ends the one idle the longest, never a busy one
  (a run going or queued); when every session is busy the run is refused (`sessionsFull`). Runs into
  one session are serialized; all running code shares `SANDBOX_MAX_CONCURRENCY`.
- **Idle and age.** A session with no run for `SANDBOX_SESSION_IDLE_MS` (20 min) ends, and one older
  than `SANDBOX_SESSION_MAX_AGE_MS` (2 h) ends after its current run.
- **Restarts.** Sessions are kept in memory only. At start-up the runner removes every container with
  its instance label (`SANDBOX_INSTANCE`), sessions included, and its session folders
  (`$SANDBOX_WORKDIR/sessions-<instance>`); a clean stop (SIGTERM) ends them first. The next run says
  `session: "new"`.
- **The warm pool** (`SANDBOX_WARM`, default 2). The runner keeps that many session containers
  started ahead, each with its own fresh folder (`input`, `bridge`, `session`) and socket, the same
  `docker run` as a session (limits, labels, runtime, `--network none`), and already past its
  isolation check. A new session takes a ready one whose limits, runtime and image match: the folder
  becomes the session's and its files are written into `/input` after start, as for any session (bind
  mounts show them live). Otherwise it starts cold. Either way a replacement starts in the background.
  A container serves one session only and is removed when that session ends. Warm containers count
  toward `SANDBOX_MAX_SESSIONS`: the pool fills only free room (never ends a session for it), and a new
  session that finds none ready drops warm ones before it ends an idle session. They are replaced past
  the age limit, when the image changes (its id, so a rebuild under the same tag counts), when new
  sessions ask for other limits (the pool follows the last limits asked for), and when one dies; a
  failed start or a death backs off (1 s, doubling up to 5 min). `/health` and `GET /sessions` report
  `warm: { wanted, ready, starting, error?, failures? }`; warm containers are never listed as sessions.
  Restart cleanup and a clean stop remove them like sessions.

Measured on the development machine under runsc: the first run of a session ~0.4 s cold, ~18 ms from
a warm container (median of 10, `print(1)`; with `import pandas` + a CSV read: 836 ms cold, 461 ms
warm), a continued run a few ms (a one-shot run ~0.6 s).

## The shell (image 8, plans/24 step 1)

A session also has `/workspace`: a writable tmpfs inside its container (`SANDBOX_WORKSPACE_MB` plus the
output size; `nosuid,nodev,noexec`, so scripts run as `bash x.sh` / `python x.py`). It is never a host
folder: the runner never writes where the code could put a link, and files go in and out only
through the session socket.

- **A command** (`POST /sessions/:key/exec`) goes down the session's own socket, like a cell, and the
  session's process runs `bash -lc <command>` in `/workspace` as the same unprivileged user (10001), with
  a fresh environment: a new process each time, so no shell or Python state is kept, only files. Its
  time is `timeoutSeconds` (default 60 s, at most `SANDBOX_MAX_TIMEOUT_MS`); at the limit the container
  ends the command itself and answers with the output so far, and the runner then ends the session, as
  for a run (`sessionEnded: "timeout"`; the next request says `session: "new"`). Processes it leaves
  behind are killed after it. stdout and stderr each keep the first and last 15 KB with a line
  `[... N bytes cut ...]` between them (on character boundaries); `stdoutBytes` / `stdoutCutBytes` say
  how much there was and how much was cut. A command with `bridge` opens its own socket with its own
  token, removed when it ends (the next command has none). No network: `--network none`, and no curl
  or wget in the image. Docker's `docker exec` was not used: it would run outside the session's checked
  process (as root unless told otherwise, with the image's environment) and cost a docker CLI call and
  a runsc exec per command; the socket is already there and already checked.
- **Changes.** The session keeps a baseline of `/workspace`: per file its size, mtime, ctime, inode and
  sha256. Just before a command it is refreshed (so what a Python run wrote is not this command's), and
  after it the walk is compared: a file is hashed again only when its stat changed (ctime can't be set
  back by a program, so a change can't hide behind an old mtime). Cost: one `stat` walk of the
  workspace plus hashing what the command touched. `changes` lists files added, changed or removed,
  sorted by path, at most 50 (`changesTotal` counts all; `changesTruncated`), with their bytes in `b64`
  up to the session's output size (`dataOmitted` past it). `/workspace/.tmp/` is the scratch folder,
  never listed and never synced. Links are not followed and not listed.
- **Sync** (`PUT /sessions/:key/files`, or `files` on an exec): by path and sha256. A listed file the
  session has with the same sha256 is left alone; one it has under another path is copied there; else
  its `b64` is needed (409 `missingFiles` names the paths otherwise). `remove` removes paths; `complete:
  true` removes every file not listed (not `.tmp/`). The session plans first and applies nothing when a
  path is refused, data is missing, or the workspace would hold more than `SANDBOX_WORKSPACE_MB` (413
  `workspaceFull`, with the size); then the runner sends only the bytes it asked for. Paths are relative
  to `/workspace` with no `.`, `..`, empty parts or leading `/`, and none that goes through a link (each
  folder is opened with `O_NOFOLLOW`, so a link swapped in later is refused too); a link at the end of a
  path is replaced by the file, never followed. Synced files are the baseline: the next command does not
  report them.

## Isolation (every run)

`docker run` with: `--network none` (loopback only), `--read-only` root filesystem, tmpfs `/tmp`
(128 MB) and `/output` (size = output limit, `noexec,nosuid,nodev`), user `10001:10001`,
`--cap-drop ALL`, `--security-opt no-new-privileges`, Docker's default seccomp profile,
`--memory` = `--memory-swap` (no swap), `--cpus`, `--pids-limit`, `nofile`/`core` ulimits,
`--ipc none` plus a 1 MB tmpfs `/dev/shm`, `--log-driver none`, `--init`. Inputs are bind-mounted read-only at `/input`
(names reduced to a safe basename), the code read-only at `/code/main.py`.

**Fail closed.** An engine can accept a flag and not apply it. The runner passes what it asked for
in `SANDBOX_EXPECT`; before any user code runs, `image/entry.py` checks what the kernel actually
applied: uid/gid, no capabilities (effective, permitted, bounding), `NoNewPrivs`, only `lo`, read-only
`/`, `/input`, `/code`, the `/tmp` `/output` `/dev/shm` size caps, `nofile`/`core` limits, and (not under
gVisor, which enforces these from outside) the seccomp filter and the cgroup v2 memory, swap, pids and
CPU limits. If anything is missing the code never runs and the result is
`error: "sandbox isolation check failed: …"`. A result without `checks: "passed"` (an older image) is
refused the same way. cgroup v2 is required.

Inside, `image/entry.py` runs the code in its own process group with a time limit, an output
file-size rlimit and `oom_score_adj=1000` (the OOM killer takes the user code, not the reporter),
captures stdout/stderr (64 KB each), kills every leftover process, and prints one JSON result
with the files from `/output`. The runner kills the container if it outlives the limit + 8 s,
caps what it reads from the container, removes the container and the run directory, and on start
removes containers left by a crashed runner (label `onespace.sandbox=<SANDBOX_INSTANCE>`, so only its own).

### gVisor (plans/23 step 2: the default where it can run)

Install `runsc` and register it with Docker **with `--host-uds=open`** (exact commands:
`deploy/SETUP.md` step 4b):

```bash
sudo runsc install -- --host-uds=open    # writes runtimes.runsc.runtimeArgs in /etc/docker/daemon.json
sudo systemctl restart docker
```

With `SANDBOX_RUNTIME=auto` (default) the runner detects it from `docker info` and passes
`--runtime runsc`; `/health` reports which runtime is in use. gVisor puts a user-space kernel
between the code and the host kernel, which covers kernel exploits that seccomp/namespaces don't.

The bridge (and later each session's socket) is a host unix socket; gVisor connects to one only with
`--host-uds=open` (or `all`). At start-up under runsc the runner reads runsc's `runtimeArgs` from
`docker info`; when they don't name `--host-uds` (a wrapper script, a hand-made config), it runs one
tiny self-test container whose script connects to a bridge socket (`src/gvisor.ts`). The result is
`/health`'s `gvisor` and one log line (`gVisor: the bridge works; …` or `BLOCKED: runsc needs
--host-uds=open`). An undecided self-test (e.g. the image wasn't built yet) is retried from `/health`
at most once a minute. `SANDBOX_REQUIRE_GVISOR=on` refuses runs on anything but runsc.

Under runsc the container's pids cgroup also counts gVisor's own threads: a run with `--pids-limit`
33 or less did not start at all on the development machine. The runner therefore adds
`GVISOR_PIDS_OVERHEAD` (64) to the pids limit under runsc. A fork bomb is still contained, but not
the way it is under runc: the code's processes fill the cgroup gVisor's own threads share, gVisor
can't make a thread and the whole sandbox exits (a Go fatal, exit 2), so the run (or the session) ends
instead of the code getting `EAGAIN` (found 2026-12-06 in plan 23 step 3; the one-shot fork-bomb test
had been passing without output under runsc and now says so). gVisor doesn't enforce
`RLIMIT_NPROC` either. `entry.py` reads the interfaces with `socket.if_nameindex()`
(gVisor has no `/sys/class/net`).

Tried on the development machine (2026-12-06, runsc release-20261130.0 from the apt repository,
registered as `runsc` with `runtimeArgs: ["--host-uds=open"]`): every runner test passes under runsc,
the bridge included. On a host without runsc the "under gVisor (runsc)" tests skip; every other
container test runs under whichever runtime `auto` picks.

## Other engines (kiri)

Any engine with Docker's API works through `SANDBOX_DOCKER_HOST`; the image has to be in that engine
(`docker save onespace-sandbox:9 | DOCKER_HOST=unix:///run/kiri/docker.sock docker load`). Run the
tests against it before using it: `SANDBOX_DOCKER_HOST=unix:///run/kiri/docker.sock bun test tests`.

[kiri](https://runkiri.com) 0.2.2 on Linux runs containers on the host kernel (no VM): the same
isolation as Docker with `runc`, not more. Measured on the development machine through the runner,
`print('hi')`: ~0.24 s on kiri, ~0.42 s on Docker; all tests pass on both. Differences found: kiri
ignores `--runtime` (it lists only `kiri`, so no gVisor: `SANDBOX_RUNTIME=auto` reports `kiri`, a forced
`runc`/`runsc` is refused) and gives a 64 MB `/dev/shm` despite `--ipc none` (hence the 1 MB tmpfs).
The runner's user must be in the `kiri` group (socket `root:kiri 0660`), which, like the `docker`
group, is root-equivalent: only the runner's user, never OneBase's.

## Image

`image/Dockerfile`: `python:3.12.7-slim-bookworm`, numpy 2.1.3, pandas 2.2.3, matplotlib 3.9.2,
openpyxl 3.1.5, arabic-reshaper, python-bidi; fonts Amiri, KACST, DejaVu; a pre-built matplotlib
font cache. `import onespace` gives `onespace.ar(text)` (shapes Arabic for matplotlib) and
`onespace.arabic_plots()`.

## Tests

```bash
bun test tests      # unit tests always; container tests skip themselves without Docker/image
```

Network (no interfaces but `lo`, no DNS, no internet, no host/bridge/OneBase), filesystem (only
`/input` `/code` `/output` `/tmp` mounted, no Docker socket, no `/home`, everything outside tmpfs
read-only, `/input` read-only), identity (uid 10001, no capabilities, `NoNewPrivs`), infinite
loop / signal-ignoring forked loop / memory bomb / fork bomb killed within limits with no
leftover containers, output size cap, stdout flood, killing the reporter, and the image (pandas,
openpyxl, matplotlib with an Arabic font).

`tests/sessions.test.ts` (each with its own runner instance and port): two runs share a variable and
another key doesn't; runs into one session are serialized; a timeout ends the session and the next run
says new; files sent once are reused by sha256 and a missing one is asked for by name; `/output` reports
only new or changed files; no network inside a session; processes are killed between runs; fork and
memory bombs are contained; Arabic charts; `GET`/`DELETE /sessions`; each run's bridge token works for
that run only; eviction of the longest-idle, never a busy session; idle and age expiry; the disk quota;
a restart leaves no session container; image 6 refuses sessions and still runs `/run`; and a session that
fails the isolation check never runs a cell. The test files use their own `SANDBOX_INSTANCE`, so they
never remove the containers of a runner already running on the same host.

## Arabic in charts

`image/sitecustomize.py` loads before every run (it is on `PYTHONPATH`).

- Fonts: it sets matplotlib's fonts to `Noto Sans Arabic` with `DejaVu Sans` as a per-glyph fallback for Latin, digits and symbols.
- Shaping: it shapes and reorders any text containing Arabic (`arabic-reshaper` + `python-bidi`), so code can write Arabic titles, labels, ticks and legends directly.
- Already shaped text: text passed through `onespace.ar()` is left alone.

`tests/runner.test.ts` checks the hook.

Image `onespace-sandbox:4` also adds these libraries: scipy, seaborn, scikit-learn, statsmodels, xlsxwriter, pypdf, tabulate and hijridate.

Image `onespace-sandbox:6` adds nothing to run; it carries its own version and features as labels (`onespace.sandbox.version`, `onespace.sandbox.features`), which `/health` reports. Bump the version label (and the tag in `deploy/docker-compose.yml`, `src/config.ts`, `package.json`, `app/tests/sandbox.ts`, and `EXPECTED_IMAGE` in the app) when the image changes.

Image `onespace-sandbox:7` adds sessions (`entry.py --session`, feature `sessions`; see *Sessions*). It runs one-shot runs exactly as 6 did; a runner of protocol 2 with image 6 still runs `/run` and refuses sessions (`sessionsUnsupported`).

Image `onespace-sandbox:8` adds the shell (feature `exec`; see *The shell*): gawk, jq, file, unzip and sqlite3 on top of the base's bash, coreutils, grep, sed and findutils (no pager, editor or network tool), and `exec` / `sync` in `entry.py --session`. +20 MB (764 MB against 744 MB). It runs `/run` and session runs as 7 did; a runner of protocol 3 with image 7 still runs both and refuses the shell (`execUnsupported`).

Image `onespace-sandbox:9` adds the `onespace` command (feature `cli`, plans/24 step 4): `/usr/local/bin/onespace` (`image/onespace_cli.py`, Python only) with `search`, `connector list`, `connector <c> <tool> <json>`, `get <path>` and `help`, each one JSON line on the command's bridge socket, as a made tool's calls are; and `onespace.args()` reads a script's first argument as JSON, so a skill's script runs as `python <path> '<json>'`. The runner is unchanged (protocol 3). +20 KB.
