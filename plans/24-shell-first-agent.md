# 24 — The agent works like Claude Code: a shell, read, edit, write

Status: proposal, 2026-12-06. Open decisions are marked **[decide]**. Step 1 (image 8 and `exec`) built on `feat/shell-exec`, in the runner only: image 8 (feature `exec`; gawk, jq, file, unzip, sqlite3 added to the base's bash, coreutils, grep, sed, findutils; no curl, wget or pager; 764 MB, +20 MB), runner protocol 3 (`POST /sessions/:key/exec`, `PUT /sessions/:key/files`; `/run` and session runs unchanged, and still work on image 7, which refuses the shell with `execUnsupported`). Every session container has `/workspace`, a tmpfs inside it (`SANDBOX_WORKSPACE_MB`, default 200, plus the output size; `noexec`, so scripts run as `bash x.sh`), never a host folder, so the runner never writes where the code can put a link. A command goes down the session's own socket and `entry.py` runs `bash -lc` in `/workspace` as user 10001 in a fresh process (no shell or Python state kept; leftover processes killed), not `docker exec` (that would run outside the checked process, as root unless told, and cost a docker CLI call and a runsc exec per command). Default 60 s; at the limit the container ends the command and answers with the output so far, then the runner ends the session. Output keeps the first and last 15 KB with `[... N bytes cut ...]` on character boundaries. Changes: a baseline per file (size, mtime, ctime, inode, sha256), refreshed just before each command (a Python run's writes aren't the command's) and compared after; only files whose stat changed are hashed again, so the cost is a stat walk plus hashing what the command touched; at most 50 listed (`changesTotal`), with their bytes up to the output size (`dataOmitted` past it), `.tmp/` and links never listed. Sync plans first (refuses `..`, absolute, `.tmp/`, paths through a link, 409 for bytes it lacks, 413 `workspaceFull` with the size) and applies nothing then; it copies by sha256 inside the session, writes each folder step with `O_NOFOLLOW`, replaces a link at the end of a path instead of following it, and `complete: true` removes what isn't listed. Synced files are the baseline. Each command with `bridge` gets its own socket and token. 80 runner tests pass under runsc (15 new). Found: the workspace tmpfs takes the session's memory as it fills (200 MB of files in a 512 MB session leaves ~300 MB for Python), so step 2 may want the app to ask for more memory for shell sessions; a command's changes past the output size come without bytes, so step 3 needs a way to fetch them (not built); the app's `EXPECTED_RUNNER` (2) and `EXPECTED_IMAGE` (7) still say "working" for protocol 3 / image 8, so the app needs no change until step 3. Step 2 (the workspace as files) built on `feat/workspace-files`, in the app only: `lib/workspaceFiles.ts` (pure: names on disk, CSV, extracted text, the cap, README.md; and `syncWorkspace(ctx, { userId, sessionKey, scope, threadId })` → `{ synced, added, replaced, removed, skipped, bytes, session, restarted, spaceIds }` for step 3) and `workspaceFiles.ts` (`list`, `contents`, `synced`, and `sync` for tests). The tree as folders: `spaces/<space>/files/<name>` (the stored bytes) with `<name>.md` beside a PDF, Word file or scanned image (its search chunks in order, `[page N]` marks, the chunks' overlap dropped; no new extraction), `lists/<name>.csv` (`id` = plan 20's `r<n>`, then the columns; people by name, ticks true/false), `outputs/<name>.<ext>` (latest version), `apps/<name>/…` + `app.json`, `skills/<name>/…`, `memory.md`; `me/memory.md`, `me/tasks.md` (read_tasks' text with done ones and without the day's date), `me/skills/…`; `skills/…` (platform); `chat/this.md`; `README.md` (plain English: the tree, what is read only, the spaces, what the cap left out with `onespace get <path>`). Names are workspaceTree's (`folderItems`, `reachableSpaces`, " (2)" after the name as the tree does), then made safe on disk (`..` → `__`, control characters out, long names cut to 200 bytes keeping the extension, a path taken twice gets " (2)", a path the runner would refuse is dropped, never the whole sync). Access is access.ts's, checked at every sync: the turn's spaces ∩ `readableSpaceIds` now (so a space lost mid-turn is gone on the next command), the chat only if `threadAllows` read, a shared chat has no `me/` and no personal space, chosen files narrow `files/`, memory off or the chat's «بلا ذاكرة» drops `memory.md`. Every derived file renders deterministically (rows by order, memory by its index, tasks with a stable tie-break), so a second sync with nothing changed writes nothing. Each sync is one query (rendering the small derived files; a document's text is read again only when its version or index changed, by a key on the session record) and one `PUT /files` with `complete: true` listing every path and sha256; bytes go only for what the record says the session lacks (the runner copies bytes it has under another path), and a 409 (the runner restarted or evicted it) sends the missing ones (`restarted: true`, audited as plan 23 does). Uploads' hashes come from storage (base64 → hex), so their bytes are read only to send. `sandboxSessions.workspace` keeps paths, hashes, sizes and keys (no content; at most 5,000 paths). Cap: `SANDBOX_WORKSPACE_MB` (200) with README counted; over it the largest uploads are left out first, never derived text. Audit: syncing is a read, so none, except `sandbox.workspace.load` per sensitive space whose files were written into /workspace (opening one is audited too). `sandboxHealth.ts` expects protocol 3, image 8 and feature `exec`; a step-1 runner (2/7) says out of date for "the assistant's command line" only (`sandbox.old.shell`, `sandbox.shellOnly`), python and made tools still run; `shellReady()` refuses a sync up front. The test harness uses `onespace-sandbox:8`. Tests: `tests/workspace-files.test.ts`, 16 (7 unit, 9 against the runner with image 8, `SANDBOX_WORKSPACE_MB=1`). Not done: memory for shell sessions (step 1's finding: 200 MB of files in a 512 MB session; the app still asks the 2 GB of python runs), sending 200 MB in one JSON body (base64, held in memory) — batching is for later if it shows. Builds on plan 20 (the workspace tree, `ls/read/write/edit/run`, `toolMode`), plan 21 (delegation, the agent as a member, the bridge) and plan 23 (a sandbox session per chat under gVisor, running is a read and saving is a write).

## Why

- **The owner's direction:** the foundation is how Claude Code works. Claude Code has no Python tool and no tool per kind of work: it has `Bash`, `Read`, `Edit`, `Write`, and runs Python, grep or anything else from the shell. Models are trained on a great deal of exactly that.
- **Plan 20 got most of the shape, not the shell.** Its `run` is "a Python sandbox, not a shell" (plan 20, the Claude Code table). So the model can't `ls`, `grep`, `head` a CSV, or `python script.py` a skill's script; every one of those is a tool of its own or a call with special arguments.
- **Tools that overlap get mixed up.** Plan 23 step 7 measured it: every miss of the code tool was the model opening a spreadsheet with `read_file` first, because two tools could do the job. Today there are three ways to run code (`python`, `run`, `run_tool`) and 32 tools in `full` mode.
- **Skills follow Claude's model** (plan 20): a folder with `SKILL.md` and scripts. A shell is what makes "run the script beside the instructions" one plain command.

## What

1. **Four tools at the core, the same as Claude Code:**

   | Tool | Does |
   |---|---|
   | `bash(command, timeout?)` | runs a shell command in this chat's sandbox session; the workspace is at `/workspace` |
   | `read(path, lines?, pages?)` | a file's content with line numbers; for PDF and Word, the extracted text (plan 20) |
   | `edit(path, find, replace, all?)` | changes one exact piece of text (plan 20's rules: read first, must appear once) |
   | `write(path, content, append?)` | creates or replaces a file (plan 20) |

   Plus only what is not a file and leaves the sandbox, as Claude keeps tools only for that: `search` (by meaning: Arabic PDFs, not code), `skill`, `share`, `ask_person`, `wait_until`, and the two approval tools (`fill_template`, `propose_record_set`) on the agents that have them. **`python`, `run`, `run_analysis`, `run_tool`, `test_app`, `export_document` become things done with `bash`** and stay only as old names (`tools/renamed.ts`) for old cards and calls.

2. **The workspace is a folder in the session.** `/workspace` holds plan 20's tree as real files: `/workspace/spaces/<space>/files/…`, `lists/<name>.csv`, `outputs/…`, `apps/<name>/…`, `skills/<name>/…`, `/workspace/me/…`, `/workspace/skills/…` (the platform's). Only what this person may read in this turn's scope is there; "what isn't allowed isn't there" (plan 20) holds in the shell too. PDF and Word files have their extracted text beside them (`<name>.pdf.md`), so `grep` works on Arabic documents.

3. **Running is a read; what changed is a write** (plan 23's rule, made general). A command can write anywhere under `/workspace`, but nothing reaches OneSpace until it is kept. After each command the runner reports which files are new, changed or removed. The app turns each into the matching plan 20 write (`write` on that path, lowered to today's tool), so delegation, cards, «تراجع» and the audit work as they do now:
   - own space or `/me`: allowed, applied at once with «تراجع» (as `write` today);
   - a shared space: what its delegation says (allowed, a card, refused);
   - read-only paths (`files/`, `/skills/`, `templates/`): the change is dropped and the result says so;
   - outputs from a sensitive space's file: only to that space (plan 21 rule 5, plan 23).

   The result lists the kept and pending changes in one line each. **Decided: changes are kept at once after each command**, like Claude Code (the file is written), with no `keep` step; «تراجع» makes that safe for own-space writes, and a shared space still asks when its delegation says so. Plan 23's `save` stays only as an old name.

4. **Permissions are checked on every command, not once.** Before each command the app syncs `/workspace` with what the person may read now: files they lost are removed, new or changed ones added (by sha256, only what differs; plan 23 already sends files this way). A person removed from the space or turned off ends the session (plan 23). Each command gets its own bridge token, as each run does today.

5. **Outside the tree, a CLI over the bridge.** Things that are not files go through `onespace` in the sandbox, which calls the bridge (plan 21 §6, every call checked as the person or agent): `onespace connector <name> <tool> <json>` for connectors (read and write, per the connector's permissions and delegation), `onespace search "<query>"` for search by meaning from a script. The model can still call `search` as a tool; the CLI is for scripts and skills.

6. **Skills are folders run from the shell.** The context lists skills (name and one line), as Claude does. `skill(name)` loads `SKILL.md`; its scripts run with `bash` (`python /workspace/skills/export/render.py outputs/تقرير.md pdf`). A made tool (plan 21 §6) is a skill script; `run_tool` goes. A skill still grants nothing.

7. **The image is a small Linux, no network.** Image 8: `bash`, coreutils, `grep`, `sed`, `awk`, `find`, `jq`, `file`, `unzip`, `sqlite3`, Python with today's libraries, the `onespace` CLI. Still `--network none`, gVisor, the session limits and the warm pool of plan 23. Nothing is installed at run time.

8. **The system prompt is short, like Claude Code's.** Who the agent is and for whom, the short tree (plan 20), the skills list, and the rules: read before you edit; data is computed with code, not from text you read; keep changes small; say what you changed. The per-tool advice in today's descriptions moves to skills.

## Limits

- Per command: time (default 60 s, at most 120 s, as `python`), output shown to the model (the first and last 15 KB, with how much was cut), the session's memory, CPU and disk (plan 23).
- `/workspace` size: the scope's files up to **200 MB** (decided; `SANDBOX_WORKSPACE_MB` on the runner). Over it, the largest files are listed but fetched on first read through `onespace get <path>`, and the result says so.
- Changes per command: at most 50 files kept; more are refused with a line saying to keep fewer.

## In the runner

- Session API gains `POST /sessions/:key/exec` (a shell command; same limits and result shape as a run, plus `changes`). Image 8 runs `bash -lc` for each command in the session's container, in `/workspace`, as the unprivileged user; Python state across commands is not kept (a shell, like Claude Code), the files are.
- `PUT /sessions/:key/files` syncs `/workspace` by sha256 (add, replace, remove), before each command.
- Changes are found by sha256 of `/workspace` after each command (only paths the app wrote or the command touched; `inotify` if cheap under gVisor).

**Decided: files only, no Python process kept.** Each command starts fresh, as in Claude Code; what should last is written to a file (a cleaned table as `.parquet` or `.csv` under the session's scratch folder, `/workspace/.tmp/`, which is never kept to OneSpace). The session's container, its files and the warm pool (plan 23) stay; plan 23's kept variables go when `toolMode: shell` is on. Why: Claude Code keeps none, and plan 23 step 7 found that a stale variable was the one new kind of mistake sessions brought.

## In the app

- `tools/bash.ts`: build the command's request, sync files, call `exec`, turn `changes` into writes through `generalSteps` (plan 20) and `tiers.resolve`, return output and a line per change.
- `lib/workspaceFiles.ts`: the tree as files for this person and scope (plan 20's `workspaceTree` already resolves paths; this lists and renders: lists to CSV, chats to Markdown, extracted text beside PDFs and Word files).
- `toolMode` gains `shell`: the four tools plus the few above. `full` stays until the bench says otherwise (step 6).
- Audit: `sandbox.exec` (the command, files read, changes and where each went).
- New UI text (the change lines, the card for a change to a shared space) in both dictionaries.

## Steps

1. **Image 8 and `exec`:** the shell tools in the image, `POST /sessions/:key/exec`, file sync, change detection. Runner tests under runsc.
2. **The workspace as files:** `lib/workspaceFiles.ts`, sync before each command, permission changes reflected on the next command, the size cap.
3. **`bash` and changes as writes:** `tools/bash.ts`, changes through `generalSteps`, delegation, «تراجع», sensitive data; read-only paths dropped.
4. **The `onespace` CLI over the bridge:** connectors and search from the shell; made tools as skill scripts.
5. **`toolMode: shell`:** the core tools, the short system prompt, skills as folders; old tools as old names.
6. **Measure, then move the default.** `bench/realtools` (first call), `bench/sessions.py` (multi-step analysis), plan 20's multi-step tasks, on the main role (today `deepseek-v4.1-flash` via OpenRouter) and on one local model. `shell` against `full`: tokens, seconds, finished. **The default moves to `shell` only if finished is not lower than `full`.** If a local model loses, the workspace keeps `full` for it (`toolMode` per workspace stays).

## Tests

- `ls /workspace/spaces` shows only the spaces this person can read in this turn; a file outside the scope is not there; after losing access to a space, the next command doesn't see it.
- A command that writes in the person's own space: kept, with «تراجع»; in a shared space: a card or a refusal per delegation; on `files/…`: dropped with a line.
- An output made from a sensitive space's file can't be kept anywhere else.
- `grep` finds Arabic text in a PDF's extracted text.
- A skill's script runs with `bash` and its output lands where the skill says.
- `onespace connector …` follows the connector's permissions; a write asks when the delegation says ask.
- Each command's bridge token works for that command only.
- No network from the shell (`curl`, `python -c "socket…"`, DNS).
- An old `python` or `run_analysis` call still works.
- Output over the limit is cut with how much was cut; a command over its time ends the session and the next one starts new.

## Not in this plan

- A shell for people in the UI (only the agent gets one).
- Network inside the sandbox, or installing packages at run time.
- Git or version history beyond what outputs already keep.

## Open decisions

- **Decided (2026-12-06):** changes are kept at once after each command, like Claude Code, not on a `keep` step. Why: the owner wants Claude Code's way; delegation and «تراجع» already cover what a keep step would.
- **Decided (2026-12-06):** files only; no Python process is kept between commands (see In the runner).
- **Decided (2026-12-06):** `/workspace` holds up to 200 MB of the scope's files; larger ones are listed and fetched on first read (`onespace get`).
- **[decide]** Whether `search` stays a tool or only the CLI (the bench in step 6 decides).
