# sandbox-runner

A small standalone Bun HTTP service that runs analysis code in a fresh Docker container per run.
It is the **only** process with Docker access: OneBase never gets the Docker socket. OneBase sends
the code plus the bytes of files it already checked with `access.ts`; the runner never sees the
database (plans/02 rule 7).

## Start

```bash
cd sandbox-runner
bun install
bun run build-image                       # docker build -t onespace-sandbox:6 image  (needs internet once)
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
| `SANDBOX_IMAGE` | `onespace-sandbox:6` | the run image; its real version is read from its labels |
| `SANDBOX_DOCKER_HOST` | — (the docker CLI's default) | engine API socket, e.g. `unix:///run/kiri/docker.sock` (see *Other engines*) |
| `SANDBOX_RUNTIME` | `auto` | `auto` uses gVisor (`runsc`) when the engine lists it, else the engine's default; `runc`/`runsc` are refused (503, `/health` `ok: false`) if the engine doesn't list them |
| `SANDBOX_REQUIRE_GVISOR` | `off` | `on`: every run is refused (503, `reason: "gvisorRequired"`) and `/health` says `ok: false` unless the runtime is `runsc`; can't be combined with `SANDBOX_RUNTIME=runc` |
| `SANDBOX_MAX_CONCURRENCY` | `2` | containers at once; extra runs wait |
| `SANDBOX_INSTANCE` | `1` | this runner's container label; give each runner on one Docker host its own |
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
`GVISOR_PIDS_OVERHEAD` (64) to the pids limit under runsc; inside, the code's limit still holds (the
fork-bomb test passes under runsc). `entry.py` reads the interfaces with `socket.if_nameindex()`
(gVisor has no `/sys/class/net`).

Tried on the development machine (2026-12-06, runsc release-20261130.0 from the apt repository,
registered as `runsc` with `runtimeArgs: ["--host-uds=open"]`): every runner test passes under runsc,
the bridge included. On a host without runsc the "under gVisor (runsc)" tests skip; every other
container test runs under whichever runtime `auto` picks.

## Other engines (kiri)

Any engine with Docker's API works through `SANDBOX_DOCKER_HOST`; the image has to be in that engine
(`docker save onespace-sandbox:6 | DOCKER_HOST=unix:///run/kiri/docker.sock docker load`). Run the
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

## Arabic in charts

`image/sitecustomize.py` loads before every run (it is on `PYTHONPATH`).

- Fonts: it sets matplotlib's fonts to `Noto Sans Arabic` with `DejaVu Sans` as a per-glyph fallback for Latin, digits and symbols.
- Shaping: it shapes and reorders any text containing Arabic (`arabic-reshaper` + `python-bidi`), so code can write Arabic titles, labels, ticks and legends directly.
- Already shaped text: text passed through `onespace.ar()` is left alone.

`tests/runner.test.ts` checks the hook.

Image `onespace-sandbox:4` also adds these libraries: scipy, seaborn, scikit-learn, statsmodels, xlsxwriter, pypdf, tabulate and hijridate.

Image `onespace-sandbox:6` adds nothing to run; it carries its own version and features as labels (`onespace.sandbox.version`, `onespace.sandbox.features`), which `/health` reports. Bump the version label (and the tag in `deploy/docker-compose.yml`, `src/config.ts`, `package.json`, and `EXPECTED_IMAGE` in the app) when the image changes.
