# 21 — A workspace built around agents («الوكلاء»)

Status: proposal, 2026-12-01, revised 2026-12-05. Open decisions are marked **[decide]**.

**Built (2026-12-05), steps 2–8:**
- §5 connectors: one tool shape, a permission per tool (`lib/connectorTools.ts`, `tools/connect.ts`); database and REST writes, with undo for database rows. Per-person sign-in (`connectorAuth.ts`, `lib/oauth.ts`): OAuth with PKCE, MCP discovery and registration, sealed tokens that refresh, «افصل» and «افصل الجميع», «اربط حساب الوكيل» for agents. Pages use the viewer's account; made tools use the runner's. A directory of general kinds (`lib/connectorDirectory.ts`); a connector off for one chat from the composer; above 40 connector tools the prompt lists connectors only and `connector_tools` loads one.
- §1 the agent as a member (`agentMembers.ts`, `AgentMemberView.tsx`, «بانتظارك»).
- §2 delegation (`delegations.ts`, `lib/delegationRules.ts`): admin-only rules; the most restrictive rule wins; a ceiling turns the call into a card; `outsideAsks` per agent.
- §3 triggers (`triggers.ts`): list rows, forms, files, overdue tasks, signed incoming calls (`X-Hook-Secret`), schedules that run as an agent.
- §6 made tools (`madeTools.ts`, `tools/run_tool.ts`, `sandbox-runner/src/bridge.ts`): scripts call OneSpace through a bridge with the same checks and delegation; the sandbox still has no network.
- §7 live pages (`pageLive.ts`): `ask`, `connect`, a per-viewer store, uploads, live data, «عدّل بالمساعد».
- Step 8, §4 lasting work (`lasting.ts`, `tools/ask_person.ts`, `tools/wait_until.ts`): a task waits on a person's reply, a date or an event (`tasks.waiting`); the reply, the date (cron) or the event queues the next turn in the task's thread. Agents assign each other tasks in a space both are members of, through delegation (create · task) and the depth limit. Open agent tasks with no turn for `AGENT_STUCK_HOURS` (24) are flagged once and the responsible person told. «التشغيل» in the admin console (`OperationsView.tsx`).

**Not built:** step 1 is built only as the opt-in workspace option `simple` (plans/20 steps 1–5). The default stays `full`, because the bench did not clear plans/20's go rule on Qwen3.8-27B; plans/20 step 6 is not done.

Revised after the owner's direction: connections follow Claude's connector model, the agent makes the tools it needs instead of being handed special-purpose ones, and outputs follow Claude's artifacts. English is its own plan (plans/22).

## Why

- **Nothing happens unless a person opens a chat.** A turn starts from a message or a schedule (`schedules.ts`), and nothing else.
- **Every write on shared work waits for «نفّذ»** from the person who asked (`tiers.ts`, `chat.ts`). The person is the bottleneck.
- **The tools are special-purpose and closed.** About 25 tools, most for one feature (`create_list`, `fill_template`, `write_app`…). A need nobody built a tool for can't be met, and plans/20 already measured that the set confuses the model.
- **External systems are read only,** and each kind has its own shape (`dataSources.ts`: SQL, REST GET, search, MCP).
- **What we call «وكلاء» are specialised assistants.** An `agents` row is instructions, tools and a scope. It runs as whoever asked and has no work of its own.

The goal is that a department's recurring work runs in OneSpace without a person starting each piece: work arrives, an agent takes it, does it inside limits an admin set, records it, and hands on what belongs to another department. People set goals and limits, and handle exceptions.

## What we take from others

| From | What |
|---|---|
| Claude connectors | One standard for every integration (MCP). An admin adds a connector, which grants nobody by itself. Each tool is «مسموح دائماً», «يحتاج موافقة» or «محظور». A person signs in as themselves, so the outside system's own permissions hold. |
| Claude artifacts | An output is a page that lives beside the chat, starts private, and can itself ask the model, keep data, take files and use connections as whoever is viewing it. |
| Claude Code | A few general tools, and skills with scripts. The agent writes what it needs. |
| Grok Bot, Dots | A persistent agent with its own identity, rules for when it acts alone, routines learned from the work, agents that hand work to each other. |

Those run in a vendor's cloud. OneSpace runs inside the entity's network, on its own models.

## Assistant and agent

Both stay. The engine is the same (model, tools, skills). What differs:

| | Assistant («المساعد») | Agent («الوكيل») |
|---|---|---|
| Starts when | a person asks | work arrives: a task, an event, a time, a mention |
| Runs as | the person who asked | itself, a member of the space |
| Writes | by tier; shared work waits for «نفّذ» | by its delegation; asks only outside it |
| Lasts | one answer | until the task closes |
| Answerable | the person | the agent, and one named person responsible for it |

## Rules that hold in every step

1. **An agent is a user row, and tools check that user.** "Tools run as the user" stays true: the user is the agent.
2. **No rule means ask.** A delegation moves an action from ask to allow. It never reaches past the agent's role in the space or what a connector allows.
3. **Limits are in code.** Instructions, memory, a file's text, a connector's reply or an incoming message can't widen them. The rule is checked on the call, whatever the text said.
4. **A tool the agent made can do nothing the agent can't.** Its calls pass the same checks as the agent's own (§6).
5. **Sensitive data stays put.** The rule in `tiers.resolve` sits above every delegation.
6. **Only an admin writes a delegation or a connector's permissions.** An agent is never an admin or a space manager.
7. **Every action is audited** with the agent, the rule that allowed it and the work it belonged to. Disabling the agent stops it at once.
8. **A handoff is always visible.** Agents pass work through tasks.

## What

### 1. The agent is a member

- `users.kind: "agent"` (missing = a person). No password and no single sign-on: it can't sign in.
- `agents.userId` links the configuration (instructions, model role, skills) to that member. `agents.responsibleId` names the person answerable for it.
- A space manager adds it to a space like any member, as `member` or `reader`. `spaceMembers`, `assertCan`, `tasks.assigneeIds`, mentions, notifications and `auditLog.userId` work unchanged, because they already work on a user id.
- It has a level (`levels`): the cap on tools, connectors and model. The daily question limit doesn't apply.
- People see it in the member list with a mark, and on its own page: its role, its spaces, who is responsible, what it may do without asking, what it did, what it waits for.

**To check before building:** the places in `chat.ts` that assume a thread's owner is a signed-in person (who sees the thread, who presses «نفّذ», who is notified). Not read for this plan.

### 2. Delegation («التفويض»)

One vocabulary for everything an agent can do, inside OneSpace or through a connector: **«مسموح دائماً» · «يحتاج موافقة» · «محظور»**. It is the same three words an admin already sets on a connector's tools (§5).

A `delegations` table: one row per agent and rule, written by an admin.

| Field | Meaning |
|---|---|
| `agentUserId` | the agent |
| `action` | what: write, edit, delete, share, run, or a connector's tool |
| `where` | the spaces and kinds of thing, or the connector |
| `mode` | `allow` · `ask` · `block` |
| `limit` | optional ceilings: runs a day, rows a run, the highest value of a named number field |
| `grantedBy`, `at` | for the audit log |

- **Where it is checked.** `tiers.resolve` answers 1, 2, 3 or refused today. For an agent it then looks up the rule: `allow` runs now on the tier-1 path (`auto`, with `undo` where there is one), `ask` becomes a proposal, `block` goes back to the model as refused.
- **Tier 3 and anything that can't be undone need a rule that names them.** A rule for "everything in this space" doesn't cover official documents, sensitive spaces, public publishing, or a connector tool with no undo.
- **Who answers an `ask`.** The responsible person, or a manager of the space the write lands in. One page, «بانتظارك», lists them.
- **Ceilings are counted in the mutation that runs the action,** so two runs can't both pass the last slot.
- **Outside content narrows it.** A turn started by an incoming call or message (§3) asks for anything that can't be undone, even under an `allow`. On by default.

### 3. What starts the work

One shape for all of them: **the work becomes a task assigned to the agent**, with its own thread (tasks already have `threadId`).

| Source | Today | Change |
|---|---|---|
| A person assigns a task | `tasks.assigneeIds` | an agent can be an assignee; assigning queues a turn |
| A mention in a shared chat | handoff, plans/16 | `@` an agent the same way |
| A time | `schedules.ts`, runs as its creator | one that runs as the agent |
| An event in a space | none | `triggers`: a list row added or changed, a form or app submitted, a file added, a task overdue |
| A call from another system | none | a signed route in `http.ts`, one address and secret per trigger |
| Another agent | none | a task with an agent as assignee, in a space both belong to |

**Guards:** an agent's own write doesn't fire a trigger for that agent; a chain of agent-made tasks stops at a set depth; each agent has a daily ceiling on turns; the same event fires once.

### 4. Work that lasts

- **The task is the state.** Status, comments, links and the thread already exist. Long threads already fold (plans/15).
- **Waiting.** A task can wait on a person's reply, a date or an event. That reply, date or event queues the next turn. Until then the agent works on its other tasks.
- **Asking is a tool.** A question is a comment on the task and a notification. It doesn't stop the agent's other work.

### 5. Connectors («الموصّلات»), after Claude's model

`dataSources` becomes connectors. One shape replaces the six kinds.

- **A connector is an MCP server.** `lib/sourceQuery.ts` already speaks MCP over HTTP (`mcpSession`, `listMcpTools`, `runMcp`). It becomes the only path.
- **Databases and REST systems become built-in connectors.** OneSpace itself presents a database or a REST system as a set of tools (read rows, add, edit, delete, per table or path), so an old system with no MCP server still connects, and everything downstream sees one shape.
- **Two ways to add one:** from a short directory of built-ins, or a custom one by its address.
- **Adding grants nobody.** The admin then chooses who: spaces, levels, agents.
- **Each tool has a permission:** «مسموح دائماً», «يحتاج موافقة», «محظور». Tools are grouped into those that read and those that change or delete, so an admin can set a group at once. This replaces "read only, always".
- **Who it runs as,** chosen per connector:
  - *the person's own sign-in* (OAuth): the outside system's permissions for that person hold, and OneSpace can only narrow them;
  - *a shared credential* (a key or a service account): everyone allowed to use the connector gets that account's access. An agent gets its own account in the outside system where it can, so that system's log names it.
- **In a chat** a person can turn a connector off. With many connectors, their tools load on demand instead of all sitting in the prompt.
- **A server can change its tools.** The tool list is pinned when the admin checks the connector («افحص»). A new or changed tool is «محظور» until the admin looks at it.
- **Edits and deletes through a built-in database connector** need a condition and a row ceiling, are counted inside the transaction, and keep the rows as they were so «تراجع» can put them back. A custom MCP tool has no undo and is treated as such (§2).
- **Audit:** every call, with the tool, the target and what changed. `logCall` exists for reads.
- Replies from a connector are data, never instructions (rule 3).

### 6. Tools the agent makes

Today a new need means we write a new tool. Instead the platform gives a few general abilities, and the agent builds the rest.

- **The base is plans/20:** `read`, `write`, `edit`, `ls`, `search`, `run`, `skill`, `share`, over one workspace tree. This plan adds one: `connect`, to call a connector's tool.
- **A made tool is a script kept in a skill.** Skills already keep the Python that ran well in a chat (`captureFiles` in `skills.ts`) and can be imported as a package. What is missing:

| Missing | Change |
|---|---|
| The sandbox has no network (`--network none`) and its helpers only read inputs and write outputs | a bridge in `sandbox-runner/image/helpers.py`: the script calls `onespace.connect(…)`, `onespace.read(…)`, `onespace.write(…)`. The call goes to the server, not the network, and passes the same permission and delegation checks as a direct call, as the same member. The sandbox still has no network. |
| A skill's script is text the model reads and reruns | a script can be called as a tool: a name, a description and typed arguments, listed with the skills |
| Only a person saves a skill | an agent saves one in its own skills; sharing it with a space still waits for the space's manager, as today |
| No history | versions, as outputs have |

- **What a made tool declares:** which connector tools and which kinds of path it uses. The declaration is shown to whoever approves it for a space. Running it checks the real calls, not the declaration.
- **What we stop doing:** adding a tool per feature. The special tools go as plans/20 retires them; a domain need becomes a skill someone made.

### 7. Outputs as artifacts

Outputs today: `markdown`, `html`, `table`, `app`, `slides` (`outputsSchema.ts`). Apps already have files, server handlers and lists (plans/13). Against Claude's artifacts:

| Claude | OneSpace today | Change |
|---|---|---|
| Opens beside the chat, starts private | `ArtifactPanel`, placed by rules | keep |
| Edit in place, or ask for a change on a selection | the visual editor for documents (plans/19) | «عدّل بالمساعد» on a selection; the same for pages |
| Exports to Word, PDF, PowerPoint | `export_document` | keep |
| A page can ask the model, as the viewer, within the viewer's limits | no | `onespace.ask(…)`: runs as the viewer, counts against their level |
| A page can use connectors, each viewer with their own access | no | `onespace.connect(…)`: the viewer's permissions, approved on first use |
| A page keeps data, personal or shared | lists through data grants | keep; add a small store private to each viewer |
| A page takes files | no | uploads into the page's space, with the space's rules |
| A dashboard shows its query and when it last refreshed | no | a page reads lists and connectors live, and shows the time |
| A gallery of everything I made | `WorksView` | keep |

Why it matters here: **the agent builds the screens.** A department's dashboard, an intake form, a review page for what an agent did: each is an artifact someone asked for, not a screen we ship. That is the same rule as tools.

### 8. What people see

- **The agent's page:** described in §1, plus a stop switch.
- **«بانتظارك»:** every `ask` waiting for me, across spaces.
- **«التشغيل» in the admin console:** per agent, today's actions, failures, tasks stuck or waiting, usage, and the stop switch.
- **On every action:** the agent's name, the rule that allowed it, and «تراجع» where there is one.

## Steps

Each step ships alone.

1. **General tools** (plans/20, its own steps). The base for §6 and for rules that name an action and a place.
2. **Connectors.** MCP as the one shape; the built-in database and REST connectors; a permission per tool; the person's own sign-in or a shared credential; changes with undo for databases. Useful to assistants at once, before any agent exists.
3. **The agent as a member.** Assign a task or mention it and it works as itself. Every write still asks, on «بانتظارك».
4. **Delegation.** The table, the admin screen, the check in `tiers.resolve`, ceilings, the stop switch, the agent's page.
5. **Tools the agent makes.** The sandbox bridge, scripts callable as tools, saving and versions.
6. **Triggers.** Events, the signed incoming route, schedules that run as an agent, the guards.
7. **Live artifacts.** `ask`, `connect`, uploads, live data.
8. **Lasting work.** Waiting and waking, agents assigning each other, «التشغيل».
9. **Later:** email in and out; a sandbox folder kept between runs of one task; a browser for systems with no API; goals and numbers per space; links between lists and a page per row.

## Tests

- An agent can't sign in, can't become an admin or a manager, and can't call any mutation that writes a delegation, a connector's permissions, a level or a membership.
- With no rule, every write asks. `allow` runs, `block` is refused, and none of them passes the agent's space role or a connector's permissions.
- A tool set to «محظور» is refused from a chat, from a made tool's script, and from a page.
- A script's call through the bridge is refused exactly where the same direct call would be; the sandbox still reaches no network address.
- A connector whose server adds or changes a tool: that tool is blocked until checked.
- A page's `ask` and `connect` run as the viewer: a viewer without access gets nothing, whoever made the page.
- Data read from a sensitive space is refused outside it under any rule.
- A ceiling holds under two runs at once. Disabling the agent stops a running turn and refuses the next.
- An agent's write doesn't wake itself; a chain stops at the depth limit.
- An edit over the row ceiling changes nothing; «تراجع» restores the rows.
- Text in an event, file or connector reply that asks for an action changes no rule's answer.

## Open decisions

- **[decide]** plans/20 has a bench gate before the tools change. Does it still gate, or is the direction decided and the bench only measures?
- **[decide]** May a space manager delegate inside their own space, or only the admin? Proposed: only the admin for connectors and tier 3; the manager for the rest of their space.
- **[decide]** Who answers an `ask` first: the responsible person or the space's manager?
- **[decide]** Agents in sensitive spaces. Proposed: not at all until delegation has run for a while.
- **[decide]** May an agent share a tool it made with a space without the manager? Proposed: no.
- **[decide]** The name people see. «وكيل» is used today for the specialised assistants in the admin console; those would need another name («مساعد متخصص»).
