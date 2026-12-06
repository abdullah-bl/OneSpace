import { defineSchema, defineTable } from "onebase/server";
import { v } from "onebase/values";
import { outputsTables } from "./outputsSchema";
import { agentsTables } from "./agentsSchema";

/** plans/22: the screen language. Arabic is the default; English is the second. */
export const uiLang = v.union(v.literal("ar"), v.literal("en"));
/** plans/24 step 3: a `bash` step's command, its output (cut) and one keyed line per change, shown folded. */
export const shellV = v.object({ command: v.string(), output: v.string(), lines: v.array(v.string()) });
export const userStatus = v.union(v.literal("pending"), v.literal("active"), v.literal("disabled"));
export const memberRole = v.union(v.literal("manager"), v.literal("member"), v.literal("reader"));
export const taskStatus = v.union(v.literal("new"), v.literal("inProgress"), v.literal("review"), v.literal("done"));
export const taskPriority = v.union(v.literal("low"), v.literal("normal"), v.literal("high"), v.literal("urgent"));
// A task link: a file or a Phase 4 artifact, always in the task's own space (tasks.ts).
export const taskLinkType = v.union(v.literal("file"), v.literal("artifact"));
/** plans/13: what an app may do with one list (lib/appFiles.ts Grant); columns and sender are column keys. */
export const appGrant = v.object({
  listId: v.string(),
  write: v.union(v.literal("none"), v.literal("page"), v.literal("handler")),
  // plans/21 §7: "viewer" reads the list's rows as whoever opens the page (their own read access).
  read: v.union(v.literal("none"), v.literal("own"), v.literal("aggregate"), v.literal("viewer")),
  columns: v.optional(v.array(v.string())),
  sender: v.optional(v.string()),
});
/** plans/21 §7: what an app page may do beyond lists, declared per version and pinned when published. */
export const appUses = v.object({
  ask: v.optional(v.union(v.literal("signedIn"), v.literal("anyone"))),
  connect: v.optional(v.array(v.string())),
  store: v.optional(v.boolean()),
  upload: v.optional(v.boolean()),
});
export const listColumnType = v.union(v.literal("text"), v.literal("number"), v.literal("date"), v.literal("status"), v.literal("select"), v.literal("person"), v.literal("check"));
export const listCell = v.union(v.string(), v.number(), v.boolean(), v.null());

export default defineSchema({
  // The built-in auth fields plus OneSpace's account status. A missing status counts as
  // "pending" (fail-closed): only a workspace admin can make an account active.
  users: defineTable({
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    image: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    status: v.optional(userStatus),
    mustChangePassword: v.optional(v.boolean()), // an admin gave a temporary password; the app asks for a new one
    employeeNo: v.optional(v.string()),
    nationalId: v.optional(v.string()), // set by the workspace admin only; my_records matches on it (Phase 4)
    lang: v.optional(uiLang), // plans/22: the person's own choice; unset follows the workspace default
    // plans/21 §1: "agent" = a member agent («وكيل»): no email, no password, no SSO account, so it
    // can never sign in (access.requireActive refuses it too). Missing = a person.
    kind: v.optional(v.literal("agent")),
  })
    .index("email", ["email"])
    .index("by_status", ["status"])
    .index("by_employeeNo", ["employeeNo"])
    .index("by_nationalId", ["nationalId"]),

  // The single workspace (the department). Its members and their admin|member roles live in
  // the @onebase/teams component under `teamId`.
  workspaces: defineTable({
    teamId: v.string(),
    name: v.string(),
    createdAt: v.number(),
    // plans/11 step 3: whether outputs may be published for anyone with the link (admin; off by default).
    publicPublishing: v.optional(v.boolean()),
    // plans/21 §7: whether a public page that declares it may ask the model for visitors who are not
    // signed in (admin; off by default). Counted against the publisher's level.
    publicPageAsk: v.optional(v.boolean()),
    // plans/22: the language for people who haven't chosen one (admin; unset = Arabic).
    defaultLang: v.optional(uiLang),
    // plans/20: the assistants' tools. "simple": a few general tools over one path tree (ls, read,
    // write, edit…); "full": today's named tools; "shell" (plans/24 step 5): bash, read, edit, write and
    // the few that leave the sandbox. Unset follows DEFAULT_TOOL_MODE (account.ts).
    toolMode: v.optional(v.union(v.literal("simple"), v.literal("full"), v.literal("shell"))),
  }).index("by_team", ["teamId"]),

  spaces: defineTable({
    workspaceId: v.id("workspaces"),
    name: v.string(),
    kind: v.union(v.literal("personal"), v.literal("shared")),
    ownerId: v.optional(v.id("users")), // personal spaces only
    everyone: v.boolean(), // every active workspace member is a reader
    sensitive: v.boolean(), // every open/download is audited
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
    // Phase 3: the space as a "project". Optional instructions for the agent, edited by a manager.
    instructions: v.optional(v.string()),
    instructionsUpdatedAt: v.optional(v.number()),
  })
    .index("by_owner", ["ownerId"])
    .index("by_workspace_kind", ["workspaceId", "kind"]),

  spaceMembers: defineTable({
    spaceId: v.id("spaces"),
    userId: v.id("users"),
    role: memberRole,
    addedBy: v.optional(v.id("users")),
    addedAt: v.number(),
  })
    .index("by_space_user", ["spaceId", "userId"])
    .index("by_user", ["userId"]),

  files: defineTable({
    spaceId: v.id("spaces"),
    storageId: v.id("_storage"),
    name: v.string(),
    mime: v.string(),
    size: v.number(),
    sha256: v.union(v.string(), v.null()),
    version: v.number(),
    uploadedBy: v.id("users"),
    ingest: v.union(v.literal("pending"), v.literal("processing"), v.literal("ready"), v.literal("failed")),
    status: v.union(v.literal("active"), v.literal("superseded")),
    updatedAt: v.number(),
  })
    .index("by_space", ["spaceId"])
    .index("by_storage", ["storageId"]),

  fileVersions: defineTable({
    fileId: v.id("files"),
    version: v.number(),
    storageId: v.id("_storage"),
    name: v.string(),
    mime: v.string(),
    size: v.number(),
    sha256: v.union(v.string(), v.null()),
    uploadedBy: v.id("users"),
    uploadedAt: v.number(),
  })
    .index("by_file_version", ["fileId", "version"])
    .index("by_storage", ["storageId"]),

  // One-time, short-lived download tickets: a mutation checks access and issues one; the
  // /download HTTP route consumes it and checks access again before streaming the bytes.
  downloadTickets: defineTable({
    tokenHash: v.string(),
    userId: v.id("users"),
    fileId: v.id("files"),
    version: v.optional(v.number()),
    inline: v.boolean(),
    expiresAt: v.number(),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_expiry", ["expiresAt"]),

  // Phase 3: a task lives in one shared space and is assigned to some of its members (managers or
  // members): one task shared by all its assignees, with one status. `assigneeIds` is the list;
  // `assigneeId` is the single assignee of rows written before it (read by tasks.assigneesOf,
  // cleared whenever the task's assignees are written). Links point at things in the same space only (checked when added and again when read).
  // threadId is the chat thread opened for the task (Phase 2); a generic string until chat exists.
  tasks: defineTable({
    spaceId: v.id("spaces"),
    title: v.string(),
    body: v.optional(v.string()),
    createdBy: v.id("users"),
    assigneeId: v.optional(v.id("users")), // legacy single assignee (see above)
    assigneeIds: v.optional(v.array(v.id("users"))),
    due: v.optional(v.number()),
    priority: taskPriority,
    status: taskStatus,
    links: v.array(v.object({ type: taskLinkType, id: v.string(), addedBy: v.id("users"), addedAt: v.number() })),
    threadId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    closedAt: v.optional(v.number()),
    // plans/21 §3: work that started itself. The trigger or schedule that made it; how deep in a
    // chain of agent-made work it is (a chain stops at triggers.MAX_DEPTH); its content came from
    // outside (an event, an incoming call), so it is data, never instructions.
    triggerId: v.optional(v.id("triggers")),
    scheduleId: v.optional(v.id("schedules")),
    depth: v.optional(v.number()),
    fromOutside: v.optional(v.boolean()),
    // plans/21 §4 (lasting work, lasting.ts): the agent working on it waits for a person's reply to
    // its question, a date, or an event in the space (the trigger shapes). That reply, date or event
    // queues its next turn in the task's thread. `waitOn` ("reply" | "date" | "event:<kind>") and
    // `waitUntil` copy the kind and the date to the top level so the cron and the event hook find
    // waiting tasks by index.
    waiting: v.optional(
      v.object({
        kind: v.union(v.literal("reply"), v.literal("date"), v.literal("event")),
        agentUserId: v.id("users"),
        askedOf: v.optional(v.id("users")), // reply: the person asked
        commentId: v.optional(v.id("taskComments")), // reply: the question
        until: v.optional(v.number()), // date
        event: v.optional(v.object({ kind: v.string(), listId: v.optional(v.id("lists")), column: v.optional(v.string()), value: v.optional(v.string()) })),
        note: v.optional(v.string()), // what it waits for, in its own words (shown on the card)
        since: v.number(),
      }),
    ),
    waitOn: v.optional(v.string()),
    waitUntil: v.optional(v.number()),
    // When a member agent's turn last started on it, and when the stuck check flagged it (once,
    // cleared by the next turn): «التشغيل» and the stuck notification read these.
    agentAt: v.optional(v.number()),
    stuckAt: v.optional(v.number()),
  })
    .index("by_space", ["spaceId"])
    .index("by_wait_until", ["waitUntil"])
    .index("by_space_wait", ["spaceId", "waitOn"]),

  taskComments: defineTable({
    taskId: v.id("tasks"),
    authorId: v.id("users"),
    body: v.string(),
    createdAt: v.number(),
  }).index("by_task", ["taskId", "createdAt"]),

  // «القوائم» (plans/10): a live table in a space, like a Notion database. Typed columns; rows
  // edited in place by anyone who can write in the space, and by the assistant (create_list,
  // update_list). Every open screen sees a change at once (reactive queries).
  lists: defineTable({
    spaceId: v.id("spaces"),
    ownerId: v.id("users"),
    title: v.string(),
    description: v.optional(v.string()),
    columns: v.array(v.object({ key: v.string(), name: v.string(), type: listColumnType, options: v.optional(v.array(v.string())) })),
    view: v.union(v.literal("table"), v.literal("board")),
    nextKey: v.number(),
    rowCount: v.number(),
    sourceThreadId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_space", ["spaceId", "updatedAt"]),

  listRows: defineTable({
    listId: v.id("lists"),
    cells: v.record(v.string(), listCell),
    order: v.number(),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    fromForm: v.optional(v.boolean()), // a form reply (plans/11): outside text, read by the assistant as data
    steering: v.optional(v.object({ quote: v.string(), at: v.number() })), // plans/12 guard: aimed at the assistant
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_list", ["listId", "order"]),

  // Model usage (admin «نظرة عامة»): one row per workspace day × model × purpose × employee,
  // added to by every chat() call (ai.ts → usage.record). No prompt or answer text is kept.
  aiUsage: defineTable({
    day: v.string(), // YYYY-MM-DD in workspace time (ONESPACE_TZ_OFFSET_MIN)
    model: v.string(),
    provider: v.string(),
    role: v.string(), // main | fast
    purpose: v.string(),
    userKey: v.string(), // the employee's id, or "-" for calls made for no one in particular
    calls: v.number(),
    failed: v.number(),
    uncounted: v.number(), // calls whose server returned no token counts
    prompt: v.number(),
    completion: v.number(),
    ms: v.number(),
  })
    .index("by_key", ["day", "model", "purpose", "userKey"])
    .index("by_day", ["day"]),

  // «النشر» (plans/11): an output version served at a fixed link from the content origin
  // (PUBLISH_ORIGIN), never the app's. Step 1: private audiences only.
  publications: defineTable({
    artifactId: v.id("artifacts"),
    version: v.number(),
    slug: v.string(),
    title: v.string(),
    spaceId: v.id("spaces"),
    audience: v.union(v.literal("space"), v.literal("workspace"), v.literal("public")),
    state: v.union(v.literal("live"), v.literal("pending"), v.literal("revoked")),
    formSecret: v.optional(v.string()), // public pages: the form token is derived from it (no session)
    createdBy: v.id("users"),
    approvedBy: v.optional(v.id("users")),
    views: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    revokedAt: v.optional(v.number()),
    // plans/11 step 2: a form under the page; each reply is a row of `listId` (same space).
    form: v.optional(
      v.object({
        listId: v.id("lists"),
        fields: v.array(v.object({ key: v.string(), required: v.boolean() })),
        senderKey: v.optional(v.string()), // a person column filled with who sent it
        thanks: v.optional(v.string()),
        closesAt: v.optional(v.number()),
        maxReplies: v.optional(v.number()),
        onePerReader: v.boolean(),
        replies: v.number(),
        // Legacy (plans/11 quiz mode, removed in plans/13): read only by apps.migrateQuizForms,
        // which turns such a publication into an app whose handler marks it.
        quiz: v.optional(v.any()),
      }),
    ),
    // plans/13: an app publication. Its grants, copied from the published version (what the card showed).
    app: v.optional(v.object({ grants: v.record(v.string(), appGrant), rows: v.number(), uses: v.optional(appUses) })),
  })
    .index("by_slug", ["slug"])
    .index("by_artifact", ["artifactId"])
    .index("by_space", ["spaceId", "createdAt"])
    .index("by_creator", ["createdBy", "createdAt"]),

  // One-time tickets (app → content origin) and the short sessions they turn into (a cookie
  // scoped to one page). Only hashes are stored.
  publicationTickets: defineTable({
    tokenHash: v.string(),
    publicationId: v.id("publications"),
    userId: v.id("users"),
    expiresAt: v.number(),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_expiry", ["expiresAt"]),
  publicationSessions: defineTable({
    tokenHash: v.string(),
    formTokenHash: v.optional(v.string()), // the page's form posts this (the cookie isn't sent from a sandboxed page)
    publicationId: v.id("publications"),
    userId: v.id("users"),
    expiresAt: v.number(),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_form_hash", ["formTokenHash"])
    .index("by_expiry", ["expiresAt"]),
  formReplies: defineTable({
    publicationId: v.id("publications"),
    userId: v.id("users"), // for an anonymous reply on a public page: the publisher
    anon: v.optional(v.boolean()),
    rowId: v.string(),
    at: v.number(),
    // plans/13: the visitor who added the row through an app («own» reads, request.visitor.rows):
    // "u:<userId>" signed in, "a:<key>" a public page's anonymous visitor (one page load).
    visitor: v.optional(v.string()),
    // Legacy (plans/11 quiz marking), no longer written.
    score: v.optional(v.number()),
    max: v.optional(v.number()),
    level: v.optional(v.string()),
  })
    .index("by_pub_user", ["publicationId", "userId", "at"])
    .index("by_pub_visitor", ["publicationId", "visitor"]),

  // plans/13 §4: a test link for a draft app (test_app, «جرّبه»). Writes are dry-run and recorded here.
  appTests: defineTable({
    tokenHash: v.string(),
    artifactId: v.id("artifacts"),
    version: v.number(),
    userId: v.id("users"),
    publicationId: v.optional(v.id("publications")), // a publication's «جرّبها»: its pinned version and grants
    grants: v.record(v.string(), appGrant),
    uses: v.optional(appUses),
    events: v.array(v.any()),
    expiresAt: v.number(),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_expiry", ["expiresAt"]),

  // plans/21 §7, live pages. A small key/value store private to each viewer of a page ("p:<publicationId>",
  // or "t:<testId>" for a test link); never read by another viewer.
  pageStore: defineTable({
    scope: v.string(),
    userId: v.id("users"),
    key: v.string(),
    value: v.string(),
    updatedAt: v.number(),
  }).index("by_scope_user_key", ["scope", "userId", "key"]),
  // A viewer's yes to a page using a connector as them: once per page version and connector.
  pageConsents: defineTable({
    publicationId: v.id("publications"),
    version: v.number(),
    userId: v.id("users"),
    connector: v.string(),
    at: v.number(),
  }).index("by_pub_user", ["publicationId", "userId", "version", "connector"]),
  // A connector call a page asked for that waits for the viewer's yes in the page's host frame. It
  // runs exactly as shown (connector, tool, arguments), once, as that viewer.
  pageApprovals: defineTable({
    publicationId: v.id("publications"),
    version: v.number(),
    userId: v.id("users"),
    connector: v.string(),
    tool: v.string(),
    args: v.string(),
    firstUse: v.boolean(),
    expiresAt: v.number(),
  }).index("by_expiry", ["expiresAt"]),
  // Each question a page asked the model (onespace.ask), counted against the level of whom it ran for.
  pageAsks: defineTable({
    userId: v.id("users"),
    publicationId: v.optional(v.id("publications")),
    anonymous: v.optional(v.boolean()),
    at: v.number(),
  }).index("by_user", ["userId", "at"]),

  // ---- plans/23 step 4: a sandbox session per chat and person (the runner keeps the container) ----
  // What the app knows of a runner session, so it can send only the files the session lacks, tell
  // the model when the session restarted, and end the sessions a change of access makes stale. The
  // key is the opaque hash the runner sees (lib/sandboxSessionKey.ts); nothing here is sent to it.
  sandboxSessions: defineTable({
    key: v.string(),
    userId: v.id("users"),
    threadId: v.optional(v.string()),
    taskId: v.optional(v.string()),
    /** Spaces whose files this session loaded since it (re)started: what it holds came from them. */
    spaceIds: v.array(v.id("spaces")),
    /** The files the runner said the session holds in /input after the last run (with the stored bytes they came from). */
    files: v.array(v.object({ name: v.string(), sha256: v.string(), storageId: v.optional(v.string()) })),
    runs: v.number(),
    startedAt: v.number(),
    lastRunAt: v.number(),
    /** The last run ended the session (timeout, out of memory…), or the app ended it: the next run is new. */
    ended: v.optional(v.string()),
    /** plans/24 step 2: what the last sync put in /workspace (lib/workspaceFiles.ts), so the next one
     *  sends bytes only for what changed and doesn't read a document's text again. No content. */
    workspace: v.optional(
      v.object({
        entries: v.array(v.object({ path: v.string(), sha256: v.string(), size: v.number(), key: v.optional(v.string()) })),
        /** Uploads the size cap left out (README.md lists them). */
        skipped: v.array(v.string()),
        /** plans/24 step 4: uploads `onespace get` fetched into this session; the cap keeps them first. */
        fetched: v.optional(v.array(v.string())),
        bytes: v.number(),
        syncedAt: v.number(),
      }),
    ),
  })
    .index("by_key", ["key"])
    .index("by_user", ["userId"])
    .index("by_thread", ["threadId"]),

  // ---- Phase 5: sandbox runs ----

  // Every sandbox execution: what ran, on which inputs (hashes),
  // what came out, with which limits, and how it ended.
  runs: defineTable({
    kind: v.literal("sandbox"),
    userId: v.id("users"),
    spaceId: v.id("spaces"), // where the outputs went
    status: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    code: v.optional(v.string()),
    codeHash: v.string(),
    inputs: v.array(v.object({ fileId: v.optional(v.string()), name: v.string(), sha256: v.union(v.string(), v.null()), size: v.number(), spaceId: v.optional(v.id("spaces")) })),
    outputs: v.array(v.object({ fileId: v.string(), name: v.string(), sha256: v.string(), size: v.number() })),
    artifactIds: v.optional(v.array(v.string())), // Phase 4 artifacts created from the outputs (artifactVersions.runId = this run)
    limits: v.optional(v.object({ timeoutMs: v.number(), memoryMb: v.number(), cpus: v.number(), pids: v.number(), outputMb: v.number() })),
    exit: v.optional(
      v.object({
        code: v.union(v.number(), v.null()),
        timedOut: v.boolean(),
        oomKilled: v.boolean(),
        durationMs: v.number(),
        outputTruncated: v.boolean(),
        error: v.optional(v.string()),
      }),
    ),
    stdout: v.optional(v.string()),
    stderr: v.optional(v.string()),
    runtime: v.optional(v.string()),
    threadId: v.optional(v.string()),
    agentId: v.optional(v.string()),
    skill: v.optional(v.object({ id: v.string(), name: v.string(), version: v.number(), script: v.string() })), // a skill's saved script, rerun (plans/09 §2)
    // plans/23 step 5: a `python` run is a read. Its /output files are kept here, unsaved, until `save`
    // puts one in a space; `preview` is the kind the chat can show (lib/outputArtifacts.ts).
    pending: v.optional(v.array(v.object({ storageId: v.id("_storage"), name: v.string(), size: v.number(), sha256: v.string(), preview: v.optional(v.union(v.literal("markdown"), v.literal("html"), v.literal("table"))) }))),
    // Every space whose files the run's session had loaded (its data may be in any output): what saving checks.
    fromSpaceIds: v.optional(v.array(v.id("spaces"))),
    createdAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_space", ["spaceId", "createdAt"]),

  // Append-only: nothing in the app patches or deletes these rows.
  auditLog: defineTable({
    at: v.number(),
    userId: v.optional(v.id("users")),
    action: v.string(),
    resourceType: v.string(),
    resourceId: v.optional(v.string()),
    spaceId: v.optional(v.id("spaces")),
    detail: v.optional(v.record(v.string(), v.union(v.string(), v.number(), v.boolean(), v.null()))),
  })
    .index("by_at", ["at"])
    .index("by_space_at", ["spaceId", "at"])
    .index("by_user_at", ["userId", "at"]),

  // Phase 4: artifacts, records, templates, issued documents (see outputsSchema.ts).
  ...outputsTables,

  // Phase 6: agents, their versions, write-tool proposals (see agentsSchema.ts).
  ...agentsTables,

  // Per-employee levels (plans/08 §D): what models, thinking, tools, sub-agents and how many
  // questions a day an employee gets. One level per person: their own, else the default, else
  // no limits (lib/levels.ts). Enforced on the server when a question is queued and run.
  levels: defineTable({
    name: v.string(),
    description: v.string(),
    model: v.union(v.literal("main"), v.literal("fast")), // fast = the small model only
    deep: v.boolean(), // «تفكير عميق» allowed
    tools: v.optional(v.array(v.string())), // allowed tools (none = all the agent has)
    sources: v.optional(v.array(v.id("dataSources"))), // allowed data sources (none = all the employee may see)
    spaceIds: v.optional(v.array(v.id("spaces"))), // team level: members of these shared spaces get it (unless they have their own)
    subagents: v.number(), // max parts a request may be split into (0 = no splitting)
    memory: v.optional(v.boolean()), // plans/09: personal and space memory (missing = on)
    dailyQuestions: v.number(), // 0 = unlimited
    isDefault: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_default", ["isDefault"]),
  levelAssignments: defineTable({ userId: v.id("users"), levelId: v.id("levels"), by: v.id("users"), at: v.number() })
    .index("by_user", ["userId"])
    .index("by_level", ["levelId"]),

  // ---- Phase 2: RAG and chat ----

  // Ingestion details per file (files.ingest holds the state the file list shows).
  fileIndex: defineTable({
    fileId: v.id("files"),
    spaceId: v.id("spaces"),
    version: v.number(),
    state: v.union(v.literal("pending"), v.literal("processing"), v.literal("ready"), v.literal("failed"), v.literal("skipped")),
    step: v.optional(v.string()), // "extract" | "ocr" | "embed": shown while processing
    ocrDone: v.optional(v.number()), // batched OCR progress: scanned pages read so far …
    ocrTotal: v.optional(v.number()), // … of this many
    error: v.optional(v.string()),
    kind: v.optional(v.string()), // pdf | docx | sheet | text | image | unsupported
    ocr: v.boolean(), // some pages were read by the vision model (lower accuracy)
    ocrPages: v.optional(v.number()),
    pages: v.optional(v.number()),
    chunks: v.optional(v.number()),
    note: v.optional(v.string()),
    workflowId: v.optional(v.string()),
    entryId: v.optional(v.string()), // the rag entry currently holding this file's vectors
    // plans/12 guard: its first chunks hold text aimed at the assistant (a badge; passages read as data)
    steering: v.optional(v.object({ quote: v.string(), at: v.number() })),
    guardedVersion: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_file", ["fileId"]),

  // Text the vision model read from a scanned PDF page, saved page by page as the batched OCR
  // steps go (ingest.ts), so a failed or restarted ingest continues instead of reading again.
  // Kept for the file's current version (a re-index doesn't re-read); other versions are removed.
  ocrPages: defineTable({
    fileId: v.id("files"),
    version: v.number(),
    page: v.number(),
    text: v.string(),
  }).index("by_file_version_page", ["fileId", "version", "page"]),

  // The chunks of every indexed file, with a normalized "shadow" copy for Arabic keyword search
  // (the rag component holds the vectors). Searched only with a spaceId filter (= namespace).
  chunks: defineTable({
    fileId: v.id("files"),
    spaceId: v.id("spaces"),
    version: v.number(),
    ordinal: v.number(),
    text: v.string(),
    shadow: v.string(),
    hash: v.string(),
    section: v.optional(v.string()),
    page: v.optional(v.number()),
    pageEnd: v.optional(v.number()),
  })
    .index("by_file", ["fileId", "ordinal"])
    .index("by_file_hash", ["fileId", "hash"])
    .searchIndex("search_shadow", { searchField: "shadow", filterFields: ["spaceId", "fileId"] }),

  // Thread ownership and scope (the agent component doesn't check who owns a thread).
  threadMeta: defineTable({
    threadId: v.string(),
    userId: v.id("users"),
    title: v.string(),
    scope: v.object({ kind: v.union(v.literal("all"), v.literal("space"), v.literal("file")), id: v.optional(v.string()) }),
    agentId: v.optional(v.string()), // Phase 6: the picked agent (none = the default agent)
    taskId: v.optional(v.string()), // Phase 6: opened from a task ("اعمل عليها مع الوكيل")
    test: v.optional(v.boolean()), // an admin's "جرّب الوكيل" run: hidden from the chat list
    pinnedAt: v.optional(v.number()), // pinned to the top of my chat list (newest pin first)
    noMemory: v.optional(v.boolean()), // «محادثة بلا ذاكرة»: no memory read or written in this chat (plans/09)
    memoryScannedAt: v.optional(v.number()), // how many user messages the suggestion pass has read
    agentDraft: v.optional(v.boolean()), // test runs use the agent's unpublished draft
    // plans/21: a member agent's own thread for a task (userId = the agent). Read by whoever may view
    // the task and by the agent's responsible person; only the agent writes in it (access.threadAllows).
    agentWork: v.optional(v.boolean()),
    // UX redesign: a chat started inside a space belongs to it (listed on the space page, scoped
    // to it, with its instructions and file list as context). Still private to its owner.
    spaceId: v.optional(v.id("spaces")),
    // plans/14: a chat in a shared space that the space's members see and ask in (access.ts
    // threadAllows). Off = private to its owner, as every chat was before.
    shared: v.optional(v.boolean()),
    titlePending: v.optional(v.boolean()), // the fast model names the chat after its first answer
    // plans/21 §5: connectors turned off in this chat (their tools aren't offered; calls are refused).
    connectorsOff: v.optional(v.array(v.string())),
    // Per-person connectors a call here needed the asker's account for («اربط حسابك» above the composer).
    connectorsNeeded: v.optional(v.array(v.string())),
    scheduleId: v.optional(v.string()), // the results thread of a scheduled task (schedules.ts)
    // Long chats: the fast model's running summary of the messages older than the verbatim window
    // (covered = how many of the thread's user/assistant messages it covers, from the start).
    // plans/15: the chat's summary of what left the verbatim window; sections since then, editedAt when the user reviewed it.
    summary: v.optional(
      v.object({
        text: v.string(),
        covered: v.number(),
        at: v.number(),
        sections: v.optional(v.object({ topics: v.string(), facts: v.array(v.string()), decisions: v.array(v.string()), open: v.array(v.string()), outputs: v.array(v.string()) })),
        editedAt: v.optional(v.number()),
      }),
    ),
    createdAt: v.number(),
    lastAt: v.number(),
  })
    .index("by_thread", ["threadId"])
    .index("by_user", ["userId", "lastAt"])
    .index("by_user_space", ["userId", "spaceId", "lastAt"])
    .index("by_space", ["spaceId", "lastAt"]),

  // Structured citations, tool runs and feedback for an assistant message.
  messageMeta: defineTable({
    messageId: v.string(),
    threadId: v.string(),
    userId: v.id("users"),
    citations: v.array(
      v.object({
        n: v.number(),
        fileId: v.string(),
        fileName: v.string(),
        page: v.optional(v.number()),
        section: v.optional(v.string()),
        quote: v.string(),
        // plans/12: the citation check found the passage doesn't say this (marked on the chip, text unchanged)
        check: v.optional(v.union(v.literal("unrelated"), v.literal("contradicts"))),
      }),
    ),
    citeCheck: v.optional(v.object({ at: v.number(), checked: v.number(), flagged: v.number() })),
    toolRuns: v.array(v.object({ name: v.string(), label: v.string(), args: v.any(), ok: v.boolean(), summary: v.string() })),
    abstained: v.boolean(),
    feedback: v.optional(v.union(v.literal("up"), v.literal("down"))),
    usage: v.optional(v.object({ prompt: v.number(), completion: v.number() })),
    ms: v.optional(v.number()),
    agentId: v.optional(v.string()),
    agentVersion: v.optional(v.number()),
    // What the model needs to know about this message but the user shouldn't read (ids, details):
    // appended to the message in the model's history only (chat.turnContext).
    modelNote: v.optional(v.string()),
    // plans/22: a message the server wrote (not the model) as a key and its values, for a reader in
    // another language; `text` keeps its exact Arabic for the model and Arabic readers.
    textMsg: v.optional(v.any()),
    parts: v.optional(v.array(v.object({ agent: v.string(), goal: v.string(), text: v.string(), ok: v.boolean(), ms: v.number() }))), // sub-agents' work this answer was merged from (plans/08 §A)
    // plans/23 step 5: what a `python` run in this answer wrote and didn't save: shown to the asker as a preview.
    previews: v.optional(v.array(v.object({ runId: v.string(), name: v.string(), kind: v.union(v.literal("markdown"), v.literal("html"), v.literal("table"), v.null()), size: v.number() }))),
    routed: v.optional(v.boolean()), // answered by an agent the router chose
    skillName: v.optional(v.string()), // the asker's "/name" skill applied to this answer
    steps: v.optional(v.array(v.object({ label: v.string(), state: v.union(v.literal("running"), v.literal("done"), v.literal("failed")), startedAt: v.number(), ms: v.optional(v.number()), detail: v.optional(v.string()), shell: v.optional(shellV) }))),
    // plans/16: a message to colleagues in a shared chat (@person), not to the assistant: each
    // person named, and what they did with it (handed it to the assistant, took it, finished it).
    team: v.optional(
      v.object({
        to: v.array(
          v.object({
            userId: v.id("users"),
            state: v.union(v.literal("pending"), v.literal("assistant"), v.literal("self"), v.literal("done")),
            at: v.optional(v.number()),
            turnId: v.optional(v.id("turns")),
          }),
        ),
      }),
    ),
    handoffOf: v.optional(v.string()), // plans/16: this question hands a colleague's team message to the assistant
    viaAssistant: v.optional(v.boolean()), // plans/16: a team message the assistant sent for its caller (notify_colleague)
    withdrawnAt: v.optional(v.number()), // «تراجع» on that message: hidden from the chat and from the model
  })
    .index("by_message", ["messageId"])
    .index("by_thread", ["threadId"])
    .index("by_feedback", ["feedback"]),

  // One row per question: queued (waiting for a GPU slot) → running → done | failed.
  // The user's own skills (plans/07, "/" in the chat box): named instructions they write, or let
  // the AI draft from a finished chat, and apply to a question with /name. Private to their owner.
  skills: defineTable({
    ownerId: v.id("users"),
    name: v.string(), // the /name: letters, digits, - and _ (unique per owner)
    title: v.string(),
    description: v.string(), // when to use it
    instructions: v.string(),
    source: v.union(v.literal("manual"), v.literal("chat")),
    fromThreadId: v.optional(v.string()),
    uses: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    // plans/09 §2: a space skill. ownerId is who wrote it; a manager approves it (proposed → active).
    spaceId: v.optional(v.id("spaces")),
    state: v.optional(v.union(v.literal("active"), v.literal("proposed"))),
    version: v.optional(v.number()),
    approvedBy: v.optional(v.id("users")),
    // plans/09 §2: what the skill carries besides instructions, kept from the chat it was saved from:
    // the Python that worked (rerun as is on new files through run_analysis) and an example output
    // whose shape the next answer keeps. `inputs`: the file names the script was written against.
    // plans/21 §6: a script may declare a tool (`tool`): its name, what it does, its typed arguments
    // (JSON Schema) and what it says it uses (connector tools, kinds of data). The declaration is
    // shown to whoever approves it; it grants nothing (every call it makes is checked as made).
    files: v.optional(
      v.array(
        v.object({
          name: v.string(),
          kind: v.union(v.literal("script"), v.literal("example"), v.literal("reference")),
          content: v.string(),
          inputs: v.optional(v.array(v.string())),
          tool: v.optional(v.object({ name: v.string(), description: v.string(), parameters: v.any(), uses: v.object({ connectors: v.array(v.string()), data: v.array(v.string()) }) })),
        }),
      ),
    ),
  })
    .index("by_owner", ["ownerId", "name"])
    .index("by_space", ["spaceId", "state", "name"]),

  // plans/21 §6: every saved version of a skill that carries a made tool (its files as they were).
  skillVersions: defineTable({
    skillId: v.id("skills"),
    version: v.number(),
    files: v.array(v.any()),
    by: v.id("users"),
    at: v.number(),
  }).index("by_skill", ["skillId", "version"]),

  // plans/21 §6: one run of a made tool. While it runs, `tokenHash` is the bridge's one-run token
  // (only its hash is kept); the token is refused once `state` is not "open" or after `expiresAt`.
  // `ctx`: who runs it and this turn's limits, fixed when it starts (never from the script).
  // plans/24 steps 3–4: each `bash` command's bridge is a run too (no skill: "onespace/command"; `command`
  // holds the session and the turn's file scope, which `onespace search` and `onespace get` need).
  toolRuns: defineTable({
    userId: v.id("users"),
    skillId: v.optional(v.id("skills")),
    command: v.optional(v.object({ sessionKey: v.string(), fileIds: v.optional(v.array(v.string())), memory: v.optional(v.boolean()), chosenSpaceIds: v.optional(v.array(v.string())) })),
    skillName: v.string(),
    tool: v.string(),
    version: v.number(),
    codeHash: v.string(),
    threadId: v.optional(v.string()),
    state: v.union(v.literal("open"), v.literal("done"), v.literal("failed")),
    tokenHash: v.string(),
    expiresAt: v.number(),
    ctx: v.object({
      scopeSpaceIds: v.array(v.string()),
      allowedTools: v.array(v.string()),
      asAgent: v.boolean(),
      fromOutside: v.optional(v.boolean()),
      agentId: v.optional(v.string()),
      sharedSpaceId: v.optional(v.string()),
      read: v.object({ spaceIds: v.array(v.string()), fileIds: v.array(v.string()) }),
    }),
    // Each call through the bridge, as decided: ran, refused, or waiting for approval.
    calls: v.array(v.object({ op: v.string(), tool: v.string(), outcome: v.union(v.literal("ran"), v.literal("refused"), v.literal("needs_approval"), v.literal("error")), detail: v.optional(v.string()), at: v.number() })),
    // plans/24 step 4: bytes `onespace get` served this run (each file counts against /workspace's cap).
    fetched: v.optional(v.number()),
    // Writes that need a person's «نفّذ»: shown as cards after the run.
    pending: v.array(v.object({ tool: v.string(), label: v.string(), args: v.any(), tier: v.number(), approvalSpaceId: v.optional(v.string()) })),
    // Writes that ran at once (tier 1), with their «تراجع».
    autoRuns: v.array(v.any()),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    ok: v.optional(v.boolean()),
    error: v.optional(v.string()),
  })
    .index("by_token", ["tokenHash"])
    .index("by_skill", ["skillId", "startedAt"])
    .index("by_user", ["userId", "startedAt"]),

  turns: defineTable({
    threadId: v.string(),
    userId: v.id("users"),
    state: v.union(v.literal("queued"), v.literal("running"), v.literal("done"), v.literal("failed")),
    label: v.optional(v.string()), // the running tool's label, e.g. "يبحث في المستندات…"
    agentId: v.optional(v.string()),
    agentVersion: v.optional(v.number()),
    streamId: v.optional(v.string()),
    messageId: v.optional(v.string()),
    error: v.optional(v.string()),
    // @mentions in the question: files/spaces that narrow this turn's scope (never widen it).
    mentions: v.optional(v.array(v.object({ kind: v.union(v.literal("file"), v.literal("space")), id: v.string() }))),
    scheduleId: v.optional(v.string()), // a scheduled run (schedules.ts)
    afterProposal: v.optional(v.id("proposals")), // answers the request from a confirmed run's output
    routed: v.optional(v.boolean()), // the agent was chosen by the router for this question (plans/07 §C)
    stopRequested: v.optional(v.boolean()), // «إيقاف»: the running turn ends with what it has written so far
    skillId: v.optional(v.id("skills")), // "/name": the asker's own skill applied to this question
    effort: v.optional(v.union(v.literal("auto"), v.literal("fast"), v.literal("deep"))), // thinking level picked in the composer (none = auto)
    userMessageId: v.optional(v.string()), // the question's own message: its attached files show on it
    handoffOf: v.optional(v.string()), // plans/16: the team message this turn works on (its author is told when it's done)
    asAgent: v.optional(v.boolean()), // plans/21: runs as a member agent (userId is the agent's user row)
    // plans/21 §2: started from outside content (an incoming call or message, an event: triggers set
    // it). The agent's delegation then asks for anything without «تراجع», even under an allow.
    fromOutside: v.optional(v.boolean()),
    // plans/21 «التشغيل»: a member agent's calls refused in this turn (by its delegation, its role or a connector).
    refused: v.optional(v.number()),
    steps: v.optional(v.array(v.object({ label: v.string(), state: v.union(v.literal("running"), v.literal("done"), v.literal("failed")), startedAt: v.number(), ms: v.optional(v.number()), detail: v.optional(v.string()), shell: v.optional(shellV) }))), // live step timeline (plans/07 §D)
    // Decision-model calls for this turn (plans/12): kind, time, the output or why code decided.
    decisions: v.optional(v.array(v.object({ kind: v.string(), ms: v.number(), ok: v.boolean(), why: v.optional(v.string()), out: v.optional(v.any()) }))),
    // The largest request this turn sent its answering model (tokens) and that model's role: how full
    // its context was, for the chat's context meter (usage.record keeps it).
    contextTokens: v.optional(v.number()),
    contextRole: v.optional(v.string()),
    queuedAt: v.number(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
  })
    .index("by_thread", ["threadId", "queuedAt"])
    .index("by_state", ["state", "queuedAt"])
    .index("by_user", ["userId", "queuedAt"]),

  // ---- UX redesign: mentions inbox and scheduled tasks ----

  // "@person" in a task comment, or in a chat that belongs to a shared space (source "chat": only
  // that one message's text is kept here; a private chat is never linked, a shared chat is, and
  // opens only while the reader can read it). Shown in
  // the mentioned person's "الإشارات" list only while they can still view the task / read the
  // space (checked on every read, like notifications).
  mentions: defineTable({
    userId: v.id("users"), // who was mentioned
    byId: v.id("users"),
    source: v.optional(v.literal("chat")), // none = a task comment
    threadId: v.optional(v.string()), // a shared chat (plans/14): the row opens it while the reader can read it
    taskId: v.optional(v.id("tasks")),
    spaceId: v.id("spaces"),
    commentId: v.optional(v.id("taskComments")),
    excerpt: v.string(),
    createdAt: v.number(),
    readAt: v.optional(v.number()),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_comment", ["commentId"]),

  // A prompt that runs on a recurrence as its creator (permissions re-checked on every run), with
  // an agent and an optional space scope. Results land in the creator's own thread (threadId);
  // write tools only ever become pending proposals there.
  schedules: defineTable({
    userId: v.id("users"),
    title: v.string(),
    prompt: v.string(),
    agentId: v.optional(v.string()),
    spaceId: v.optional(v.id("spaces")),
    recurrence: v.object({
      kind: v.union(v.literal("daily"), v.literal("weekly"), v.literal("monthly"), v.literal("cron")),
      time: v.optional(v.string()), // "HH:MM", workspace time
      weekday: v.optional(v.number()), // 0 = Sunday
      monthDay: v.optional(v.number()), // 1..28
      cron: v.optional(v.string()), // 5 fields, workspace time
    }),
    enabled: v.boolean(),
    stoppedReason: v.optional(v.string()),
    nextRunAt: v.number(),
    lastRunAt: v.optional(v.number()),
    lastTurnId: v.optional(v.string()),
    lastStatus: v.optional(v.union(v.literal("running"), v.literal("done"), v.literal("failed"))),
    runs: v.number(),
    threadId: v.string(),
    // plans/21 §3: runs as this member agent (a task assigned to it in `spaceId` each run) instead
    // of as its creator. Made by the admin or the agent's responsible person.
    runAs: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_due", ["enabled", "nextRunAt"]),

  // plans/09: what the assistant remembers. "user" items are the owner's alone (admins can't read
  // them); "space" items are shared with the space's readers and written only by its managers
  // (members propose). Every item is data in the prompt, never instructions. originSpaceId ties
  // what was learned in a space's chat to that space: it is shown only while the owner can read it.
  memories: defineTable({
    scope: v.union(v.literal("user"), v.literal("space")),
    ownerId: v.optional(v.id("users")), // user scope
    spaceId: v.optional(v.id("spaces")), // space scope
    text: v.string(),
    kind: v.union(v.literal("fact"), v.literal("preference"), v.literal("decision"), v.literal("term")),
    state: v.union(v.literal("active"), v.literal("proposed")),
    how: v.union(v.literal("asked"), v.literal("auto"), v.literal("manual")), // the user asked / suggested by the model / typed on the page
    by: v.id("users"),
    threadId: v.optional(v.string()),
    originSpaceId: v.optional(v.id("spaces")),
    uses: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerId", "state", "updatedAt"])
    .index("by_space", ["spaceId", "state", "updatedAt"]),

  aiSettings: defineTable({ key: v.string(), value: v.any(), updatedAt: v.number() }).index("by_key", ["key"]),

  // AI model servers an admin added (providers.ts). OpenAI-compatible: /models, /chat/completions.
  // The API key never leaves the server (queries return only whether one is set). Which provider
  // and model play the main / fast / vision roles is aiSettings "roles"; unset roles use the env.
  aiProviders: defineTable({
    name: v.string(),
    baseUrl: v.string(),
    apiKey: v.optional(v.string()),
    enabled: v.boolean(),
    models: v.array(v.string()), // from the last successful check
    modelInfo: v.optional(v.array(v.object({ id: v.string(), kinds: v.array(v.string()), context: v.optional(v.number()) }))), // what each model can do, as far as the server says (lib/modelServers.ts)
    flavor: v.optional(v.string()), // the kind of server: openrouter, ollama, lmstudio, llamacpp, vllm, openai
    lastCheck: v.optional(v.object({ ok: v.boolean(), at: v.number(), error: v.optional(v.string()) })),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }),

  // Folder sync (folderSync.ts): a folder on the server (e.g. a mounted network share, under
  // SYNC_ROOT) copied into a shared space on a schedule. New files are added, changed ones get a new
  // version; nothing is ever deleted from the space. syncedFiles remembers what came from where.
  folderSyncs: defineTable({
    spaceId: v.id("spaces"),
    path: v.string(), // relative to SYNC_ROOT
    extensions: v.array(v.string()), // lower-case, no dot; empty = the usual document types
    recursive: v.boolean(),
    intervalMinutes: v.number(),
    enabled: v.boolean(),
    createdBy: v.id("users"), // files are added as this person (must be able to write the space)
    nextRunAt: v.number(),
    running: v.optional(v.boolean()),
    lastRun: v.optional(v.object({ at: v.number(), added: v.number(), updated: v.number(), unchanged: v.number(), skipped: v.number(), error: v.optional(v.string()) })),
    createdAt: v.number(),
  }).index("by_due", ["enabled", "nextRunAt"]),
  syncedFiles: defineTable({ syncId: v.id("folderSyncs"), relPath: v.string(), fileId: v.id("files"), size: v.number(), mtime: v.number(), sha256: v.string() }).index("by_sync_path", ["syncId", "relPath"]),

  // Connectors («الموصّلات», dataSources.ts; the table keeps its old name): databases, systems'
  // REST APIs, search engines and MCP servers an admin connected. The secret part of `config` never
  // leaves the server. Agents reach them through the connect tool, limited by the connector's
  // visibility, the employee's level and each tool's permission (allow / ask / block).
  dataSources: defineTable({
    name: v.string(),
    kind: v.union(v.literal("postgres"), v.literal("mysql"), v.literal("sqlite"), v.literal("http"), v.literal("search"), v.literal("mcp")),
    description: v.string(), // what it holds, for the model and for people
    config: v.object({
      url: v.string(), // connection string or base URL (may hold a password: secret)
      headerName: v.optional(v.string()), // http: e.g. Authorization
      headerValue: v.optional(v.string()), // secret
      paths: v.optional(v.array(v.string())), // http: allowed path prefixes (empty = any under the base URL)
      tools: v.optional(v.array(v.string())), // mcp: the server's tools agents may call (none listed = none)
    }),
    schemaHint: v.string(), // tables and columns (databases) or endpoints (http), shown to the model
    rowLimit: v.number(),
    // plans/21 §5, connectors: the tools pinned at the last «افحص», each with its group and the
    // admin's permission (lib/connectorTools.ts). Missing = a source from before connectors: its
    // reading tools stay allowed and nothing else exists until «افحص» (then new tools are blocked).
    // `pinnedAt` missing = never checked: a new connector's first check takes the defaults by group.
    toolset: v.optional(
      v.object({
        pinnedAt: v.optional(v.number()),
        tools: v.array(
          v.object({
            name: v.string(),
            title: v.string(),
            description: v.string(),
            inputSchema: v.optional(v.any()),
            group: v.union(v.literal("read"), v.literal("change"), v.literal("delete")),
            permission: v.union(v.literal("allow"), v.literal("ask"), v.literal("block")),
            hash: v.string(),
            review: v.optional(v.union(v.literal("new"), v.literal("changed"))),
            undo: v.boolean(),
            op: v.optional(v.union(v.literal("query"), v.literal("add"), v.literal("edit"), v.literal("delete"), v.literal("get"), v.literal("post"), v.literal("put"), v.literal("patch"), v.literal("remove"), v.literal("search"))),
            table: v.optional(v.string()),
            columns: v.optional(v.array(v.string())),
            key: v.optional(v.array(v.string())),
            path: v.optional(v.string()),
          }),
        ),
      }),
    ),
    writeLimit: v.optional(v.number()), // the most rows one database edit/delete/add may change (default 20)
    // Who the connector runs as. "shared" (missing = shared): one credential (config) for everyone
    // allowed to use it. "person": each person's own account (OAuth, plans/21 §5; connectorAuth.ts),
    // for REST systems, search engines and MCP servers; a call without the caller's account is refused.
    runAs: v.optional(v.union(v.literal("shared"), v.literal("person"))),
    // The provider's details for "person" (the client secret is sealed, lib/secrets.ts, and write-only).
    oauth: v.optional(
      v.object({
        authorizeUrl: v.string(),
        tokenUrl: v.string(),
        clientId: v.string(),
        clientSecret: v.optional(v.string()),
        scopes: v.string(),
        resource: v.optional(v.string()), // an MCP server: its address, sent as `resource` (RFC 8707)
        discovered: v.optional(v.boolean()), // filled from the server's own metadata
      }),
    ),
    visibility: v.object({ kind: v.union(v.literal("workspace"), v.literal("spaces")), spaceIds: v.array(v.id("spaces")) }),
    enabled: v.boolean(),
    lastCheck: v.optional(v.object({ ok: v.boolean(), at: v.number(), error: v.optional(v.string()) })),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }),
  // plans/21 §5: a person's own account on a connector that runs as each person ("person"). The
  // tokens are sealed (lib/secrets.ts), never returned to a browser, never logged. userId is the
  // person, or a member agent whose account the admin connected («اربط حساب الوكيل»).
  connectorAccounts: defineTable({
    sourceId: v.id("dataSources"),
    userId: v.id("users"),
    access: v.string(),
    refresh: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    scope: v.optional(v.string()),
    connectedBy: v.id("users"), // the person, or the admin for an agent
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_source_user", ["sourceId", "userId"])
    .index("by_user", ["userId"]),
  // A sign-in in progress: bound to the person who started it and the connector, single use, ten
  // minutes. Only a hash of `state` is kept; the PKCE verifier stays here, never in the browser.
  connectorSignins: defineTable({
    stateHash: v.string(),
    userId: v.id("users"), // who started it (and must finish it)
    forUserId: v.id("users"), // whose account it becomes: the same person, or an agent (admin only)
    sourceId: v.id("dataSources"),
    verifier: v.string(),
    redirectUri: v.string(),
    expiresAt: v.number(),
  })
    .index("by_state", ["stateHash"])
    .index("by_expiry", ["expiresAt"]),

  // plans/21 §3: «المشغّلات». An event in a space becomes a task assigned to a member agent, and
  // the agent's turn runs on it (triggers.ts). Made by the space's manager or the admin.
  triggers: defineTable({
    spaceId: v.id("spaces"),
    event: v.union(v.literal("row.added"), v.literal("row.changed"), v.literal("form.submitted"), v.literal("file.added"), v.literal("task.overdue"), v.literal("incoming")),
    // Rows: one list (or any list of the space); row.changed: optionally one column reaching one value.
    filter: v.optional(v.object({ listId: v.optional(v.id("lists")), column: v.optional(v.string()), value: v.optional(v.string()) })),
    agentUserId: v.id("users"),
    skill: v.optional(v.string()), // a space skill's /name
    prompt: v.optional(v.string()), // what to do, written by whoever made the trigger
    enabled: v.boolean(),
    secretHash: v.optional(v.string()), // incoming: sha256 of the secret (shown once)
    fires: v.number(),
    skips: v.number(),
    lastFiredAt: v.optional(v.number()),
    lastSkip: v.optional(v.object({ at: v.number(), reason: v.string() })),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_space", ["spaceId", "event", "enabled"])
    .index("by_event", ["event", "enabled"]),

  // The same event fires a trigger once: one row per trigger and event key.
  triggerFires: defineTable({
    triggerId: v.id("triggers"),
    key: v.string(),
    taskId: v.optional(v.id("tasks")),
    at: v.number(),
  }).index("by_trigger_key", ["triggerId", "key"]),

  // Delegation («التفويض», plans/21 §2, delegations.ts and lib/delegationRules.ts): what a member
  // agent may do without asking. One row per rule, written by the admin only. `action` is a kind of
  // write (create, edit, delete, share, run, message, or "*") or a connector's tool ("tool:<name>",
  // "tool:*"); `where` is spaces and kinds of thing, or a connector. No rule = ask.
  delegations: defineTable({
    agentUserId: v.id("users"),
    action: v.string(),
    where: v.union(
      v.object({ kind: v.literal("spaces"), spaceIds: v.optional(v.array(v.id("spaces"))), things: v.optional(v.array(v.string())) }),
      v.object({ kind: v.literal("connector"), connectorId: v.id("dataSources") }),
    ),
    mode: v.union(v.literal("allow"), v.literal("ask"), v.literal("block")),
    limit: v.optional(v.object({ perDay: v.optional(v.number()), rowsPerRun: v.optional(v.number()), field: v.optional(v.string()), max: v.optional(v.number()) })),
    grantedBy: v.id("users"),
    at: v.number(),
  }).index("by_agent", ["agentUserId"]),
  // A run taken under a rule, counted in the mutation that claims it (delegations.claim), so two
  // runs can't both take the last slot of a day's ceiling. Released when the run failed.
  delegationUses: defineTable({
    ruleId: v.id("delegations"),
    day: v.number(), // start of the day (lib/levels.startOfToday)
    at: v.number(),
    released: v.optional(v.boolean()),
  }).index("by_rule_day", ["ruleId", "day"]),
});
