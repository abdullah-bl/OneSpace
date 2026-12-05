# 23 — The code sandbox: `python`, a session per chat, gVisor, and knowing when it's stale

Status: proposal, 2026-12-06. Open decisions are marked **[decide]**. Step 1 (know when it's stale) built on `feat/sandbox-health`: runner protocol 1, image 6 (its version and features are labels the runner reads), `/health` reports both, «بيئة التحليل» on the admin overview, `run_tool` refuses up front on a runner without the bridge, and `docker compose up -d --build` builds the run image. Sessions therefore move to image 7. Step 2 (gVisor) built on `feat/sandbox-gvisor` and tried under a real `runsc` on the dev host (release-20261130.0, apt, `--host-uds=open`): all 34 runner tests pass under it, the bridge included, and the app's suite runs against it. Found there: gVisor has no `/sys/class/net` (the tests read interfaces with `if_nameindex()`), and its own threads count against the pids cgroup (a run with 32 pids, the app handler's limit, didn't start), so runsc gets 64 pids on top. `deploy/SETUP.md` step 4b installs `runsc` and registers it with `--host-uds=open` (checked against gVisor release-20261130.0); under runsc the runner checks at start-up that the bridge gets through (from runsc's `runtimeArgs` in `docker info`, else one self-test run) and `/health` reports it as `gvisor`; `SANDBOX_REQUIRE_GVISOR` (off by default) refuses runs without runsc; the admin card points to SETUP.md and says "gVisor required but missing". The "under gVisor" runner tests skip on a host without runsc. Step 3 (sessions in the runner) built on `feat/sandbox-sessions`: image 7 (feature `sessions`: `entry.py --session`, our own exec loop over `/session/session.sock`), runner protocol 2 (`POST /sessions/:key/run`, `DELETE /sessions/:key`, `GET /sessions`; `/run` unchanged and still works with image 6), limits held for the session's life, per-run timeout ending the session, one disk quota for `/input` + `/output`, `SANDBOX_MAX_SESSIONS` with longest-idle eviction, idle/age expiry, restart cleanup by the instance label; the bridge opens a socket per run in the session's `/bridge` and removes it after. The app expects protocol 2 and image 7 (`sandboxHealth.ts`: a step-2 runner shows "out of date: the runner, the run image, keeping variables between runs"; made tools still run there), and has a thin `callSession` (no tool uses it yet: step 4). All runner tests (56) pass under runsc. Found there: under gVisor a fork bomb ends its own sandbox (gVisor's threads share the pids cgroup and it exits) instead of getting `EAGAIN`; contained, but the one-shot test had been passing without output, and now says what happens. Step 4 (sessions in the app) built on `feat/python-sessions`: `sandboxSessions.ts` keeps what the app knows of each session (key = sha256 of workspace + chat, or + task for an agent's task thread, + person; the files it holds, by stored bytes and sha256; the spaces it loaded from); `run_analysis` in a chat goes to the session (only the files the session lacks are sent, a 409 resends with data; `sessionsFull`, `sessionDiskFull`, `sessionsUnsupported` or a runner known to be old fall back to a one-shot run), the result says `session: new|continued` and one plain line after a restart or when a run ended it; deleting the chat, leaving a space, a role or level change, being turned off (an agent's stop switch too) and a space becoming sensitive end the matching sessions on the runner and in the app; `sandbox.session.start` / `sandbox.session.end` (reason: `timeout`, `oom`… from the runner, `gone` for idle, age or eviction, or the app's reason) are audited. Outside a chat (the UI's own «شغّل»), `run_tool`, document export and app tests stay one-shot. Step 5 (python and save) built on the same branch: the tool `python` (`code`, `files` as paths or ids; `skill` + `script` stay on it for full tool mode, which has no `run(path)`) is a read: it runs with no card, and its `/output` files stay unsaved on the run row (kept for the chat, not tied to the session's life: the **[decide]** on where unsaved outputs live) and show to the asker only as a collapsible preview under the answer (`analysis.preview`, owner only). `save` (or `write` on `outputs/…` with `from`) keeps one: placed like run outputs always were, from every space the session loaded, so sensitive data is saved only in its space; it goes through tiers and delegation (own space runs at once with «تراجع», a shared space asks, a space the person only reads is refused) and the card pins the run and the space. `run_analysis` calls (ids, skill + script) still work: a model's call by that name becomes `python`, and the old tool stays only for the UI's «شغّل» and old cards. `sandbox.run` / `sandbox.run.done` (with input and output names) and `sandbox.save` are audited. The name `python` was kept without a bench: the model endpoint was unreachable when this was built, so no bench ran.

## Why

- **Every run starts from nothing.** `run_analysis` sends the code and the files, the runner starts a fresh container, and throws it away after. An analysis in several steps reloads the Excel file each time and loses every variable, so the model rewrites the loading code, and long files cost seconds per step.
- **Isolation is plain Docker (`runc`) on this host.** The runner already prefers gVisor (`SANDBOX_RUNTIME=auto`) but nothing installs it, so `/health` says `runtime: "runc"`.
- **Nobody notices a stale runner.** On 2026-12-05 the dev machine's runner was a day old: image 4, no isolation check, no bridge. Plain analysis worked, so nothing looked wrong, but made tools (`run_tool`) and skill scripts could not work. In `deploy/docker-compose.yml` the run image is built by a separate `--profile setup` command, which is easy to forget after an update.

How the products people compare us to do it (from what they have published):

| | Between runs | Isolation | Start |
|---|---|---|---|
| ChatGPT | One Jupyter kernel per chat; variables and `/mnt/data` files stay until the chat goes idle | gVisor | Kept warm |
| Claude | The container and its files can be reused across turns | Sandboxed container, no internet | — |
| Perplexity (E2B) | A sandbox per session | Firecracker micro-VM | A pool started ahead |
| OneSpace today | Nothing; a fresh container per run | `runc`, `--network none` | Cold, ~0.6 s |

## What

1. **A session per chat.** The first `python` run in a chat starts a session: one container with a Python process that keeps its variables. Later runs in the same chat run in the same process, until the chat is idle for 20 minutes (decided, see Open decisions) or the session reaches its age limit (2 hours). The files the chat already sent stay in `/input`; only new ones are sent.
2. **A session belongs to one person in one chat.** Key: workspace + chat + person (for an agent's task: workspace + task + agent). What a session holds was read with that person's permissions, so nobody else's run ever lands in it, even in a shared chat.
3. **Permissions are still checked at every run, not once per session.** Each run carries its own bridge token, made for that run, as today. The session keeps no token between runs.
4. **When a session is gone, the model is told.** The result says `session: "new"` or `"continued"`. After a restart (idle, age, eviction, out of memory, the person's level changed), the model gets one line, in the reader's language for the UI and plain for the model: the variables are gone and the files need loading again.
5. **Only `python` (today `run_analysis`) uses sessions.** Made tools (`run_tool`), document export, and app tests stay one fresh container per run. They must give the same result every time, and must not see what an earlier run left behind.
6. **gVisor by default where it can run.** The deploy files install and register `runsc` with `--host-uds=open` (the bridge and the session socket are unix sockets). The admin console shows the runtime, and says plainly when it is `runc`. **[decide]** whether production refuses to run on `runc` (`SANDBOX_REQUIRE_GVISOR=on`) or only warns.
7. **A small warm pool.** The runner keeps 2 containers started with no files and no owner (`SANDBOX_WARM`). The first run of a new session takes one, and the runner starts a replacement. Sessions only ever take a fresh one; a container is never handed to a second owner.
8. **The app knows when the runner is stale.** `/health` returns the runner's protocol version, the image version and its isolation check, and the runtime. The app holds the versions it expects. «بيئة التحليل» in the admin console shows one of: working, out of date (with what is out of date and the command that fixes it), not reachable. Runs on an older runner still go through when they can; features that need a newer one (the bridge, sessions) refuse with that same sentence instead of failing inside the script.
9. **One command updates both.** In `deploy/docker-compose.yml` the run image is built by `docker compose up -d --build` like everything else, not by a separate profile.
10. **The tool is called `python`.** `run_analysis` becomes `python`, the name ChatGPT's code tool has and the one open models have seen most. "Analysis" undersells it: it also makes Excel files, pages and charts, and the model sometimes picks another tool for those. It takes `code` and `files` (paths, as plans/20's general tools use, e.g. `files/report.xlsx`; ids still accepted). Running a skill's saved script moves out of it to `run(path)` (plans/20), which already does that. `run_analysis` keeps working as an old name through `tools/renamed.ts`.
11. **Running is a read; saving is a write.** Today every run outside the person's own space waits for «نفّذ», though running code changes nothing; only saving its outputs into a space does. That is why the tool description says "do the whole job in ONE run", which works against sessions. Instead:
    - A `python` run needs no card. It reads only files the person can read, has no network, and its bridge calls follow delegation one by one, as today.
    - What it writes stays in the session's `/output`. The result lists the files, and tables, pages and charts show in the chat as a preview that is not saved anywhere yet.
    - Saving goes through `save` (or `write` on an `outputs/…` path in plans/20's general tools): a write that follows delegation like any other (allowed, needs approval, blocked), with «تراجع». Saving to the person's own space stays allowed with no card.
    - Plan 21's sensitive-space rule holds: a file read from a sensitive space can be saved only in that space.
    - The audit records each run (`python`, the input files, the output names and sizes) and each save.

## Limits

- Per session: the memory and CPU ceilings are the same as today's per-run ceilings, and they are held for the life of the session. Each run keeps its own time limit; a run that times out ends the session (a half-finished Python process can't be trusted), and the next run starts a new one.
- Per runner: `SANDBOX_MAX_SESSIONS` (default 8). When full, the session idle the longest is ended first; a busy session is never ended for room.
- Disk: a session's `/input` and `/output` count against one quota; outputs are collected after each run as today, only the files that are new or changed.
- Network stays `none` inside, sessions included.

## How it works in the runner

- **Image 7** (6 is step 1's labels). `entry.py` gains a session mode: a loop that reads one cell at a time from a unix socket in the session's own folder, runs it with `exec` in one shared namespace, and writes back stdout, stderr, the error and which `/output` files changed. A run's time limit ends the whole session (SIGKILL on the container), never just the cell. Our own loop, not `ipykernel` (decided, see Open decisions).
- **Runner API.** `POST /sessions/:key/run` (same body and result as `/run`, plus `session`), `DELETE /sessions/:key`, `GET /sessions` (key, owner, age, idle, memory; no content). `/run` stays for one-shot runs. The key is an opaque hash made by the app; the runner never sees names.
- **Isolation check per session.** `entry.py`'s kernel check runs when the session starts; a session that fails it never runs a cell.
- **Restarts.** The runner keeps sessions in memory only. When the runner restarts, it ends every session container with its label (the per-instance label from `SANDBOX_INSTANCE`), and the next run says `session: "new"`.

## In the app

- `lib/sandboxClient.ts`: `callSession(key, req)` beside `callSandbox`; the key comes from workspace + chat (or task) + person, hashed.
- `tools/run_analysis.ts` (the `python` tool): uses the session when the runner supports it, else today's one-shot run. Sends only the files the session does not have (by sha256). The tool description says variables and loaded files stay for the chat.
- Ending a session: when the chat is deleted, the person leaves the space or is deactivated, their level changes, or the space becomes sensitive, the app ends the matching sessions.
- Audit: `sandbox.session.start` and `sandbox.session.end` (with the reason); each run is already recorded as `run_analysis`.
- New UI text (the admin status, the restart line) goes through the dictionaries in both languages.

## Steps

1. **Know when it's stale** (What 8, 9). Small, and it would have caught 2026-12-05.
2. **gVisor** (What 6): the deploy files, `--host-uds=open`, the admin status. The container tests run under `runsc` when the host has it, and skip it otherwise.
3. **Sessions in the runner** (image 7, the API, limits, eviction, restart cleanup).
4. **Sessions in the app** (`run_analysis`, keys, ending sessions, audit, i18n).
5. **`python`, and running apart from saving** (What 10, 11): the new name and arguments, `run_analysis` as an old name, the preview of unsaved outputs, `save` through delegation, the new tool description, i18n.
6. **The warm pool** (What 7).
7. **Measure.** `bench/` multi-step analysis tasks (load an Excel file, then two or three follow-up questions on it), before and after: tokens, seconds per step, and finished. Also the tool choice on `bench/realtools` with `python` against `run_analysis`. Sessions stay on only if finished is not lower, and the new name becomes the one the model sees only if right-tool is not lower.

## Tests

- Two runs in one chat share a variable; a run in another chat, or by another person in the same chat, does not see it.
- After idle, age, out of memory, or a timeout, the next run says `session: "new"` and works.
- A person removed from the space: their session ends, and a run from an old request is refused.
- Each run's bridge token works for that run only; a token from an earlier run in the same session is refused.
- `run_tool`, document export and app tests never get a session.
- A full runner ends the longest-idle session, never a busy one.
- The runner restarts: no session container is left, and the next run is new.
- Health: an old image or old runner shows "out of date" in the admin console, and a session run on it refuses with the same sentence.
- A `python` run in a shared space makes no card; saving its output there follows the delegation rule (a card when it asks, none when it is allowed, a refusal when it is blocked), and «تراجع» removes the saved file.
- An output from a sensitive space's file can't be saved anywhere else.
- `run_analysis` with today's arguments (ids, `skill` + `script`) still works.
- Under gVisor (when installed): the isolation check passes, the bridge and the session socket work, and there is still no network.

## Not in this plan

- **Firecracker micro-VMs** (E2B, Kata). This host has `/dev/kvm`, so it is possible, but it is heavy to run on a customer's own server. Revisit for hosting many companies on one machine.
- **Code running in the browser** (Pyodide). Not suitable: the data must not leave the server for a model-written script.
- **Packages installed at run time.** Still no network; the image carries what is allowed.

## Open decisions

- **Decided (step 3):** idle limit 20 minutes and age limit 2 hours, each settable on the runner (`SANDBOX_SESSION_IDLE_MS`, `SANDBOX_SESSION_MAX_AGE_MS`), with `SANDBOX_MAX_SESSIONS` 8 by default. Why: 20 minutes covers a person's follow-up questions in one sitting while keeping at most 8 idle containers' memory held; an agent's task that waits longer simply gets a new session (the "session: new" line tells the model). Still open: whether agents' tasks get a longer limit (with the `wait_until` decision below).
- **Decided (step 3):** our own small exec loop in image 7's `entry.py`, not `ipykernel`. Why: no new dependencies in the image (and nothing more to audit inside the sandbox), the same capture and isolation check as one-shot runs, and interrupting a cell isn't wanted anyway (a timeout ends the session). Rich display (images, tables as objects) can come later on the same protocol.
- **[decide]** Whether production refuses `runc` or only warns. Step 2 built both as an option: `SANDBOX_REQUIRE_GVISOR=on` refuses, off (the default, in `deploy/.env.example` too) only warns. Still to decide: whether the default flips to on.
- **[decide]** How long an unsaved output waits in the session before it is gone (with the session, or kept for the chat).
- **[decide]** Whether an agent's task keeps one session for the whole task, including while it waits (`wait_until`), or starts a new one after each wait.
