// The chat (UX redesign): one conversation column like Claude. A new chat starts from the empty
// state (a few starters) or from a space; the composer has attachments (uploaded to the space or
// to "مساحتي"), a quiet agent picker and an "@" list of files and spaces. Mentioning a
// file or a space narrows that question to it (the server intersects; it never widens). In a
// shared space's chat "@" also lists its members: each one picked is told this message's text
// (never the chat or the answer), and the assistant answers as usual.
// Answers stream, render as Markdown with small citation chips that open the source, and can be
// copied or retried. Write tools arrive as proposal cards ("نفّذ"); their outputs open in a side
// panel. Threads opened from a task, test threads and scheduled-task threads use the same screen.

import { ConnectorSwitches, NeedsAccountBar } from "./ConnectedAccounts";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { ArtifactDock, GoneChip, OutputChip, OutputGone, OutputPreview, SandboxedFrame } from "./ArtifactPanel";
import { bundleHtml, isPrivate, type PageConfig } from "../onebase/lib/appBundle";
import { scriptHash } from "./sandbox";
import { leaveUnsaved } from "./unsaved";
import { Menu, Popover, PopoverItem, ask, askText, tell } from "./ui";
import { openSkillDraft } from "./SkillsView";
import { Icon, type IconName } from "./icons";
import { api, errorText, formatSize, uploadBytes, type SpaceInfo } from "./lib";
import { getLang, joinList, locale, say, t, t as tr, tn, toolLabel, tx, type Key } from "./i18n";
import { arabic, type Msg as Said } from "./i18n/msg";
import { CITE_CHECK, renderAnswer } from "./markdown";
import { SummaryDivider, type ChatSummaryInfo } from "./ChatSummary";
import { HomeCards } from "./HomeCards";
import { TaskStart, taskDrafts, type TaskInfo } from "./TaskStart";
import { HandoffLine, TeamMessage, type TeamTo } from "./TeamMessage";
import { ruleLabel, type RuleSnapshot } from "./DelegationSection";
import { ToolDeclaration } from "./MadeTool";

export type Scope = { kind: "all" | "space" | "file"; id?: string; label?: string };
// "person": a named member of this shared space's chat, told this one message (mentions.mentionInChat).
type Mention = { kind: "file" | "space" | "agent" | "person" | "assistant"; id: string; name: string; spaceId?: string };
type Citation = { n: number; fileId: string; fileName: string; page?: number; section?: string; quote: string; check?: "unrelated" | "contradicts" };
type Proposal = { id: string; tool: string; label: string; args: any; state: string; expiresAt: number; result: string | null; display: string | null; artifactIds: string[]; tier: number | null; auto: boolean; undoable?: boolean; mine?: boolean; stale?: boolean; rule?: RuleSnapshot | null };
type Step = { label: string; labelMsg?: Said | null; state: "running" | "done" | "failed"; ms: number | null; detail: string | null; shell?: { command: string; output: string; lines: string[] } | null };
type Msg = { id: string; role: "user" | "assistant"; text: string; citations: Citation[]; toolRuns: { name: string; label: string; ok: boolean; summary: string }[]; textMsg?: Said | null; abstained: boolean; feedback: "up" | "down" | null; proposals: Proposal[]; skill: { agentId: string; name: string; routed: boolean } | null; userSkill: string | null; attached?: { kind: "file" | "space"; name: string }[]; steps: Step[]; parts?: Part[]; previews?: { runId: string; name: string; kind: "markdown" | "html" | "table" | null; size: number }[]; ms: number | null; author?: string | null; mine?: boolean; team?: { to: TeamTo[]; viaAssistant?: boolean } | null; handoffOf?: string | null; forName?: string | null; byAgent?: boolean };
type Part = { agent: string; goal: string; text: string; ok: boolean; ms: number };

// "اسأل عن هذا الملف" and other entry points hand a draft to the next new chat.
type SkillRef = { id: string; name: string };
let pendingDraft: { spaceId?: string; mentions: Mention[]; text?: string; skill?: SkillRef } | null = null;
export function startChatWith(draft: { spaceId?: string; mentions?: Mention[]; text?: string; skill?: SkillRef }) {
  pendingDraft = { spaceId: draft.spaceId, mentions: draft.mentions ?? [], text: draft.text, skill: draft.skill };
  window.location.hash = draft.spaceId ? `#/space/${draft.spaceId}/new` : "#/new";
}
/** Opens a new chat in the file's space with the file already mentioned. */
export function askAboutFile(fileId: string, name: string, spaceId?: string) {
  startChatWith({ spaceId, mentions: [{ kind: "file", id: fileId, name, spaceId }] });
}

type Starter = { title: string; text?: string; mention?: Mention; skill?: SkillRef; threadId?: string; personal?: boolean };

/** A larger pool than fits on screen: a different few on every visit (keys starter.<name>.title|text). */
const GENERAL = ["letter", "summarize", "translate", "policy", "reply", "minutes", "polish", "memo", "analyze", "slides", "weekly", "compare"] as const;
const BY_TIME: Record<"morning" | "evening", readonly string[]> = { morning: ["priorities"], evening: ["done"] };
const starter = (name: string): Starter => ({ title: t(`starter.${name}.title` as Key), text: t(`starter.${name}.text` as Key) });

/** «صباح الخير» until noon, «مساء الخير» after, with the user's first name. */
export function greeting(name: string | null | undefined, now = new Date()) {
  const h = now.getHours();
  const part = h >= 4 && h < 12 ? t("chat.morning") : t("chat.evening");
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first && !first.includes("@") ? t("chat.greetName", { part, name: first }) : part;
}

/** Seeded shuffle: stable while the page is open, different on the next visit. */
function shuffle<T>(xs: T[], seed: number): T[] {
  const a = [...xs];
  let x = Math.floor(seed * 2 ** 31) || 1;
  for (let i = a.length - 1; i > 0; i--) {
    x = (x * 48271) % 2147483647;
    const j = x % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function useStarters(spaceId: string | undefined): Starter[] {
  const [seed] = useState(() => Math.random());
  const mine = useQuery(api.home.suggestions, spaceId ? { spaceId } : {});
  return useMemo(() => {
    const personal: Starter[] = (mine ?? []).map((s) =>
      s.kind === "file"
        ? { title: say(s.title), text: say(s.text), mention: { kind: "file", id: s.file.id, name: s.file.name, spaceId: s.file.spaceId }, personal: true }
        : s.kind === "skill"
          ? { title: s.title, text: s.text, skill: s.skill, personal: true }
          : { title: say(s.title), threadId: s.threadId, personal: true },
    );
    const h = new Date().getHours();
    const general = shuffle([...GENERAL, ...BY_TIME[h >= 4 && h < 12 ? "morning" : "evening"]!].map(starter), seed);
    // Up to two of the user's own (in a varying order), the rest general.
    const own = shuffle(personal, seed).slice(0, 2);
    return [...own, ...general].slice(0, 4);
  }, [mine, seed]);
}

/** How many more messages «عرض رسائل أقدم» brings. */
const OLDER_STEP = 500;

export function ChatScreen({ threadId, spaceId, mentionSpace, spaces, go }: { threadId: string | null; spaceId?: string | null; mentionSpace?: SpaceInfo; spaces: SpaceInfo[]; go: (path: string) => void }) {
  // plans/18: a long chat opens on its newest messages. Asking for older ones is a new query, so
  // the messages already on screen stay until it answers.
  const [limit, setLimit] = useState<number | null>(null);
  const fresh = useQuery(api.chat.messages, threadId ? { threadId, ...(limit ? { limit } : {}) } : "skip");
  const shown = useRef(fresh);
  if (fresh) shown.current = fresh;
  const data = fresh ?? shown.current;
  const loadingOlder = !!limit && !fresh;
  const createThread = useMutation(api.chat.createThread);
  const send = useMutation(api.chat.send);
  const retry = useMutation(api.chat.retry);
  const stopTurn = useMutation(api.chat.stop);
  const setAgent = useMutation(api.chat.setAgent);
  const [draft] = useState(() => {
    const d = !threadId ? pendingDraft : null;
    pendingDraft = null;
    // A new chat from my own space: the general chat, starting narrowed to it (the chip can be removed).
    if (!threadId && mentionSpace && !d?.mentions.some((m) => m.kind === "file" || (m.kind === "space" && m.id === mentionSpace._id))) {
      return { ...(d ?? {}), mentions: [{ kind: "space" as const, id: mentionSpace._id, name: mentionSpace.kind === "personal" ? t("space.mine") : mentionSpace.name }, ...(d?.mentions ?? [])] };
    }
    return d;
  });
  const [draftAgent, setDraftAgent] = useState<string | null>(null);
  const [effort, setEffortState] = useState<Effort>(savedEffort);
  const setEffort = (e: Effort) => {
    setEffortState(e);
    try {
      localStorage.setItem("onespace.effort", e);
    } catch {}
  };
  const [error, setError] = useState("");
  const [artifact, setArtifact] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const homeSpace = threadId ? (data?.spaceId ?? null) : (spaceId ?? null);
  const space = homeSpace ? spaces.find((s) => s._id === homeSpace) : undefined;
  // plans/14: a new chat in a shared space is shared with its members unless I make it private.
  const canShareNew = !threadId && space?.kind === "shared" && space.canWrite;
  const [newShared, setNewShared] = useState(true);
  const turn = data?.turn ?? null;
  const working = !!turn && (turn.state === "queued" || turn.state === "running");
  const agentId = threadId ? ((data?.agentId as string | null) ?? null) : draftAgent;
  const messages = (data?.messages ?? []) as Msg[];
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant")?.id;

  // Follow the conversation while it grows (only when already near the bottom).
  const stick = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  // Older messages land above: keep what was being read where it was.
  const keepFromBottom = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || keepFromBottom.current === null || loadingOlder) return;
    el.scrollTop = el.scrollHeight - keepFromBottom.current;
    keepFromBottom.current = null;
  }, [limit, loadingOlder]);
  const showOlder = () => {
    const el = scrollRef.current;
    if (el) keepFromBottom.current = el.scrollHeight - el.scrollTop;
    stick.current = false;
    setLimit(messages.length + OLDER_STEP);
  };

  const openArtifact = (id: string) => {
    if (id !== artifact) void leaveUnsaved().then((ok) => ok && setArtifact(id));
  };

  const submit = async (text: string, mentions: Mention[], skill?: SkillRef | null, toAssistant?: boolean) => {
    setError("");
    try {
      let id = threadId;
      if (!id) id = (await createThread({ agentId: draftAgent, ...(homeSpace ? { spaceId: homeSpace, shared: !!canShareNew && newShared } : {}) })) as string;
      const scope = mentions.filter((m): m is Mention & { kind: "file" | "space" } => m.kind === "file" || m.kind === "space");
      const people = mentions.filter((m) => m.kind === "person").map((m) => m.id);
      await send({ threadId: id, text, mentions: scope.map((m) => ({ kind: m.kind, id: m.id })), ...(people.length ? { people } : {}), ...(toAssistant !== undefined ? { to: toAssistant ? ("assistant" as const) : ("team" as const) } : {}), ...(skill ? { skillId: skill.id } : {}), effort });
      stick.current = true;
      if (!threadId) go(`/chat/${id}`);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  };

  const changeAgent = async (id: string | null) => {
    setError("");
    if (!threadId) return setDraftAgent(id);
    try {
      await setAgent({ threadId, agentId: id });
    } catch (err) {
      setError(errorText(err));
    }
  };

  const empty = !threadId;
  // A task's chat before its first question: the task on top, a request from it in the box (plans: «اعمل عليها مع المساعد»).
  const [picked, setPicked] = useState(0);
  const taskInfo = (data as { task?: TaskInfo | null } | undefined)?.task;
  const startTask = !!threadId && !!taskInfo && "body" in taskInfo && messages.length === 0 && !turn ? (taskInfo as TaskInfo) : null;
  const taskDraft = startTask ? taskDrafts(startTask)[picked] : undefined;
  const me = useQuery(api.account.me, empty ? {} : "skip");
  const title = empty ? (space ? t("chat.newIn", { space: space.kind === "personal" ? t("space.mine") : space.name }) : me === undefined ? "\u00a0" : greeting(me?.name)) : (data?.title ?? "…");

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        {!empty && (
          <header className="flex h-14 shrink-0 items-center gap-3 px-4 lg:px-6">
            <h1 className="min-w-0 truncate text-base font-medium">{title}</h1>
            {data?.spaceName && (
              <a href={`#/space/${data.spaceId}`} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-active">
                <Icon name="folder" size={14} />
                {data.spaceName}
              </a>
            )}
            {data?.task && (
              <a href={`#/tasks/${data.task._id}`} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-active">
                <Icon name="tasks" size={14} />
                {data.task.title}
              </a>
            )}
            {data?.shared && (
              <span className="flex shrink-0 items-center gap-1 rounded bg-raised px-2 py-0.5 text-xs text-muted" title={t("chat.sharedHint")}>
                <Icon name="users" size={13} /> {data.ownerName ? t("chat.sharedBy", { name: data.ownerName }) : t("chat.shared")}
              </span>
            )}
            {data?.scheduled && <span className="shrink-0 rounded px-2 py-0.5 text-xs text-muted bg-raised">{t("chat.scheduled")}</span>}
            {data?.test && <span className="shrink-0 rounded bg-warning-soft px-2 py-0.5 text-xs text-warning">{t("chat.agentTest")}</span>}
            {data && data.scope.kind === "file" && <span className="shrink-0 rounded bg-raised px-2 py-0.5 text-xs text-muted">{t("chat.fileScope", { name: data.scopeLabel ?? "" })}</span>}
            <span className="ms-auto" />
            {data?.noMemory && (
              <span className="flex shrink-0 items-center gap-1 rounded bg-raised px-2 py-0.5 text-xs text-muted" title={t("chat.noMemoryHint")}>
                <Icon name="memory" size={13} /> {t("chat.noMemory")}
              </span>
            )}
            <ThreadMenu
              threadId={threadId!}
              title={data?.title ?? ""}
              pinned={!!data?.pinned}
              noMemory={!!data?.noMemory}
              access={{ isOwner: data?.isOwner ?? true, shared: !!data?.shared, shareable: !!data?.shareable, canManage: !!data?.canManage }}
              go={go}
              onDeleted={() => go(homeSpace ? `/space/${homeSpace}` : "/")}
            />
          </header>
        )}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className={`mx-auto w-full max-w-[760px] px-4 ${empty ? "flex min-h-full flex-col justify-center py-10" : "space-y-6 pb-6 pt-2"}`}>
            {empty && (
              <div className="mb-6">
                <h1 className="overflow-hidden pb-1 text-[clamp(28px,2.4vw+18px,44px)] leading-tight font-bold tracking-tight"><span key={title} className="block animate-mask">{title}</span></h1>
                <p className="mt-2 text-muted">
                  {canShareNew
                    ? newShared
                      ? t("chat.introShared")
                      : t("chat.introPrivateSpace")
                    : space
                    ? t("chat.introPrivateSpace")
                    : t("chat.intro")}
                </p>
                {canShareNew && (
                  <div className="mt-3 inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm" role="radiogroup" aria-label={t("chat.whoSees")}>
                    {[
                      { on: true, icon: "users" as const, label: t("chat.sharedWithSpace") },
                      { on: false, icon: "lock" as const, label: t("chat.privateToMe") },
                    ].map((o) => (
                      <button
                        key={o.label}
                        role="radio"
                        aria-checked={newShared === o.on}
                        className={`flex h-8 items-center gap-1.5 rounded-md px-3 ${newShared === o.on ? "bg-active text-ink" : "text-muted hover:text-ink"}`}
                        onClick={() => setNewShared(o.on)}
                      >
                        <Icon name={o.icon} size={14} /> {o.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {data?.agent?.error && <div className="rounded-md bg-warning-soft p-3 text-sm text-warning">{say(data.agent.error)}</div>}
            {threadId && !!data?.earlier && (
              <div className="flex justify-center">
                <button className="btn-ghost h-8 text-xs" disabled={loadingOlder} onClick={showOlder}>
                  <Icon name="up" size={13} />
                  {loadingOlder ? t("chat.loadingOlder") : tx("chat.showOlder", { n: <span className="num">{data.earlier}</span> })}
                </button>
              </div>
            )}
            {/* The summary reaches only older messages than these: its line opens the list. */}
            {threadId && data?.summary && !messages.some((m) => m.id === data.summary!.afterId) && <SummaryDivider threadId={threadId} summary={data.summary as ChatSummaryInfo} canWrite={!!data.canWrite} />}
            {startTask && <TaskStart task={startTask} picked={picked} onPick={setPicked} />}
            {messages.map((m) => (
              <Fragment key={m.id}>
                <MessageView m={m} canWrite={data?.canWrite ?? true} busy={working} isLast={m.id === lastAssistant && !working} onRetry={() => threadId && retry({ threadId }).catch((e) => setError(errorText(e)))} onReask={(id) => threadId && setAgent({ threadId, agentId: id as any }).then(() => retry({ threadId })).catch((e) => setError(errorText(e)))} onOpenArtifact={openArtifact} />
                {threadId && data?.summary && data.summary.afterId === m.id && <SummaryDivider threadId={threadId} summary={data.summary as ChatSummaryInfo} canWrite={!!data.canWrite} />}
              </Fragment>
            ))}
            {turn && threadId && <TurnStatus threadId={threadId} turn={turn} onRetry={() => retry({ threadId }).catch((e) => setError(errorText(e)))} />}
            {empty && <Composer key="new" spaces={spaces} space={space} agentId={agentId} onAgent={changeAgent} effort={effort} onEffort={setEffort} working={false} onSubmit={submit} initial={draft} starters go={go} shared={!!canShareNew && newShared} />}
            {/* The home screen: what's waiting and what I worked on, under the question box. */}
            {empty && !space && !mentionSpace && <HomeCards onOpenArtifact={openArtifact} />}
          </div>
        </div>
        {!empty && (
          <div className="shrink-0 px-4 pb-4">
            <div className="mx-auto w-full max-w-[760px]">
              {error && <p className="mb-2 text-sm text-negative">{error}</p>}
              {threadId && data?.canWrite && <NeedsAccountBar threadId={threadId} />}
              {data && !data.canWrite ? (
                <p className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-control p-4 text-center text-sm text-muted">
                  <Icon name="eye" size={15} /> {t("chat.readerOnly")}
                </p>
              ) : (
              <Composer key={taskDraft ? `${threadId}:task:${picked}` : threadId} initial={taskDraft ? { mentions: [], text: taskDraft.text } : undefined} spaces={spaces} space={space} agentId={agentId} onAgent={data?.test ? undefined : changeAgent} effort={effort} onEffort={setEffort} working={working} onStop={() => threadId && void stopTurn({ threadId }).catch((e) => setError(errorText(e)))} onSubmit={submit} shared={!!data?.shared} context={data?.context} newChatHref={data?.spaceId ? `#/space/${data.spaceId}/new` : "#/new"} threadId={threadId ?? undefined} />
              )}
            </div>
          </div>
        )}
        {empty && error && <p className="px-4 pb-4 text-center text-sm text-negative">{error}</p>}
      </div>
      {artifact && <ArtifactDock key={artifact} artifactId={artifact} spaces={spaces} onClose={() => setArtifact(null)} onAskEdit={(text) => submit(text, [], null, true)} />}
    </div>
  );
}

type ThreadAccess = { isOwner: boolean; shared: boolean; shareable: boolean; canManage: boolean };

function ThreadMenu({ threadId, title, pinned, noMemory, access, onDeleted, go }: { threadId: string; title: string; pinned: boolean; noMemory: boolean; access: ThreadAccess; onDeleted: () => void; go: (path: string) => void }) {
  const setShared = useMutation(api.chat.setShared);
  const rename = useMutation(api.chat.rename);
  const setNoMemory = useMutation(api.chat.setNoMemory);
  const setPinned = useMutation(api.chat.setPinned);
  const delThread = useMutation(api.chat.deleteThread);
  const draftSkill = useAction(api.skills.draftFromThread);
  const [drafting, setDrafting] = useState(false);
  const share = async () => {
    const ok = await ask(t("chat.shareAsk"), { confirmLabel: t("chat.share") });
    if (ok) await setShared({ threadId, shared: true }).catch((e) => void tell(errorText(e)));
  };
  const unshare = async () => {
    const ok = await ask(access.isOwner ? t("chat.unshareAskOwner") : t("chat.unshareAsk"), { confirmLabel: t("chat.makePrivate") });
    if (ok) await setShared({ threadId, shared: false }).catch((e) => void tell(errorText(e)));
  };
  const del = () =>
    void ask(access.shared ? t("chat.deleteAskShared") : t("chat.deleteAsk"), { danger: true, confirmLabel: t("common.delete") }).then((ok) => {
      if (ok) void delThread({ threadId }).then(onDeleted).catch((e) => void tell(errorText(e)));
    });
  // A colleague's shared chat: they can only make it private (a manager) or delete it.
  if (!access.isOwner)
    return access.canManage ? (
      <Menu
        label={t("chat.options")}
        icon="dots"
        items={[
          { label: t("chat.hideFromSpace"), icon: "lock", onSelect: () => void unshare() },
          { label: t("chat.delete"), danger: true, onSelect: del },
        ]}
      />
    ) : null;
  return (
    <Menu
      label={drafting ? t("chat.draftingSkill") : t("chat.options")}
      icon={drafting ? "clock" : "dots"}
      items={[
        ...(access.shareable
          ? [
              access.shared
                ? { label: t("chat.makeMine"), icon: "lock" as const, onSelect: () => void unshare() }
                : { label: t("chat.shareWithSpace"), icon: "users" as const, hint: t("chat.shareWithSpaceHint"), onSelect: () => void share() },
              "divider" as const,
            ]
          : []),
        {
          label: t("chat.makeSkill"),
          icon: "bot",
          hint: t("chat.makeSkillHint"),
          disabled: drafting,
          onSelect: () => {
            setDrafting(true);
            draftSkill({ threadId })
              .then((d) => openSkillDraft({ ...d, fromThreadId: threadId }, go))
              .catch((e) => void tell(errorText(e)))
              .finally(() => setDrafting(false));
          },
        },
        "divider",
        { label: pinned ? t("chat.unpin") : t("chat.pin"), icon: "pin", onSelect: () => void setPinned({ threadId, pinned: !pinned }).catch((e) => void tell(errorText(e))) },
        {
          label: noMemory ? t("chat.memoryOn") : t("chat.memoryOff"),
          icon: "memory",
          hint: noMemory ? undefined : t("chat.memoryOffHint"),
          onSelect: () => void setNoMemory({ threadId, on: !noMemory }).catch((e) => void tell(errorText(e))),
        },
        {
          label: t("chat.rename"),
          icon: "pencil",
          onSelect: () =>
            void askText(t("chat.titleLabel"), title).then((t) => {
              if (t) void rename({ threadId, title: t });
            }),
        },
        { label: t("chat.delete"), danger: true, onSelect: del },
      ]}
    />
  );
}

function Starters({ spaceId, onPick }: { spaceId?: string; onPick: (s: Starter) => void }) {
  const starters = useStarters(spaceId);
  return (
    <div className="mt-4 grid gap-2 sm:grid-cols-2">
      {starters.map((s) => (
        <button
          key={s.title}
          className="flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-3 text-start text-sm hover:border-control hover:bg-sunken animate-fade"
          onClick={() => onPick(s)}
        >
          {s.personal && <Icon name={s.threadId ? "chat" : s.skill ? "bot" : "file"} size={15} className="shrink-0 text-faint" />}
          <span className="min-w-0 truncate">{s.title}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- composer

function Composer(props: {
  spaces: SpaceInfo[];
  space?: SpaceInfo;
  agentId: string | null;
  onAgent?: (id: string | null) => void;
  effort: Effort;
  onEffort: (e: Effort) => void;
  working: boolean;
  onStop?: () => void;
  onSubmit: (text: string, mentions: Mention[], skill?: SkillRef | null, toAssistant?: boolean) => Promise<boolean>;
  initial?: { mentions: Mention[]; text?: string; skill?: SkillRef } | null;
  starters?: boolean;
  shared?: boolean; // a shared space chat (plans/14): its members read it, so @person links to it
  go?: (path: string) => void;
  /** How full the answering model's context was on the last answer (chat:messages). */
  context?: { used: number; limit: number } | null;
  /** Where «محادثة جديدة» goes from the context meter. */
  newChatHref?: string;
  /** plans/21 §5: an existing chat, whose connectors can be turned off here. */
  threadId?: string;
}) {
  // Mentioned files and spaces live in the chips above the text, not in the text itself.
  const [text, setText] = useState(props.initial?.text ?? "");
  const [mentions, setMentions] = useState<Mention[]>(props.initial?.mentions ?? []);
  const [uploads, setUploads] = useState<{ fileId: string; spaceId: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  // "/": my skills. One per message; its "/name" stays in the text.
  const [slash, setSlash] = useState<string | null>(null);
  const [skill, setSkill] = useState<SkillRef | null>(props.initial?.skill ?? null);
  // Mine, and this chat's space skills (plans/09 §2).
  const mySkills = useQuery(api.skills.forChat, slash !== null || skill ? (props.space?.kind === "shared" ? { spaceId: props.space._id } : {}) : "skip");
  const skillItems = useMemo(() => {
    if (slash === null || !mySkills) return [];
    const q = slash.toLowerCase();
    return mySkills.filter((s) => !q || s.name.toLowerCase().includes(q) || s.title.toLowerCase().includes(q)).slice(0, 8);
  }, [slash, mySkills]);
  // My level (plans/08 §D): whether «تفكير عميق» is allowed and how many questions are left today.
  const level = useQuery(api.levels.mine);
  const left = level && level.dailyQuestions > 0 ? Math.max(0, level.dailyQuestions - level.usedToday) : null;
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const generateUploadUrl = useMutation(api.files.generateUploadUrl);
  const uploadFile = useMutation(api.files.upload);
  const [uploadNote, setUploadNote] = useState("");
  const personal = props.spaces.find((s) => s.kind === "personal");
  const uploadTarget = props.space?.canWrite ? props.space : personal;
  const ingest = useQuery(api.ingest.statuses, uploads.length && uploadTarget ? { spaceId: uploadTarget._id as any } : "skip");
  const suggestions = useQuery(api.mentions.suggest, query !== null ? { q: query, ...(props.space ? { spaceId: props.space._id } : {}) } : "skip");
  const items: Mention[] = useMemo(() => {
    if (!suggestions) return [];
    // plans/16: in a shared chat the assistant answers only when called: @المساعد comes first.
    const q = (query ?? "").trim();
    const callAssistant = props.shared && !mentions.some((m) => m.kind === "assistant") && (!q || "المساعد".includes(q) || "مساعد".startsWith(q) || "assistant".startsWith(q.toLowerCase()));
    return [
      ...(callAssistant ? [{ kind: "assistant" as const, id: "assistant", name: assistantName(), detail: "" }] : []),
      ...suggestions.people.map((x) => ({ kind: "person" as const, id: x.id, name: x.name, detail: say(x.detail) })),
      ...suggestions.files.map((x) => ({ kind: "file" as const, id: x.id, name: x.name, detail: say(x.detail) })),
      ...suggestions.spaces.map((x) => ({ kind: "space" as const, id: x.id, name: say(x.name), detail: say(x.detail) })),
      ...suggestions.agents.map((x) => ({ kind: "agent" as const, id: x.id, name: x.name, detail: x.detail })),
    ] as (Mention & { detail: string })[];
  }, [suggestions, query, props.shared, mentions]);
  const pending = uploads.filter((u) => {
    const st = ingest?.find((x) => x.fileId === u.fileId)?.state;
    return !st || st === "pending" || st === "processing";
  });

  useEffect(() => {
    if (props.starters) ta.current?.focus();
  }, []);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 240) + "px";
  }, [text]);

  const updateQuery = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = /(^|\s)@([^\s@]{0,40})$/.exec(before);
    setQuery(m ? m[2]! : null);
    const sl = /(^|\s)\/([^\s/]{0,40})$/.exec(before);
    setSlash(!m && sl ? sl[2]! : null);
    setActive(0);
  };

  /** «إضافة» → «@» / «/»: types the trigger at the caret (with a space before it if needed) and opens its list. */
  const insertTrigger = (ch: "@" | "/") => {
    const el = ta.current!;
    const caret = el.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const ins = (before && !/\s$/.test(before) ? " " : "") + ch;
    const next = before + ins + text.slice(caret);
    const at = caret + ins.length;
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at, at);
      updateQuery(next, at);
    });
  };

  const pickSkill = (s: { _id: string; name: string }) => {
    const el = ta.current!;
    const caret = el.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/\/([^\s/]{0,40})$/, `/${s.name} `);
    const next = before + text.slice(caret);
    setText(next);
    setSlash(null);
    setSkill({ id: s._id, name: s.name });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(before.length, before.length);
    });
  };

  const pick = (item: Mention) => {
    const el = ta.current!;
    const caret = el.selectionStart ?? text.length;
    // The typed "@query" is replaced by a chip: nothing of it stays in the text.
    const before = text.slice(0, caret).replace(/(^|\s)@([^\s@]{0,40})$/, "$1");
    const next = before + text.slice(caret);
    setText(next);
    setQuery(null);
    if (item.kind === "agent") props.onAgent?.(item.id);
    setMentions((ms) => (ms.some((m) => m.id === item.id) ? ms : [...ms, item]));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(before.length, before.length);
    });
  };

  const submit = async () => {
    const q = text.trim();
    if (!q || busy || props.working || pending.length) return;
    setBusy(true);
    // Every chip counts (× on a chip removes it).
    const kept = mentions.filter((m) => m.kind !== "agent" && m.kind !== "assistant");
    // Same for the skill: deleting its "/name" from the text drops it.
    const used = skill && q.includes(`/${skill.name}`) ? skill : null;
    const ok = await props.onSubmit(q, kept, used, props.shared ? mentions.some((m) => m.kind === "assistant") || CALLS_ASSISTANT.test(q) : undefined);
    setBusy(false);
    if (ok) {
      setText("");
      setMentions([]);

      setUploads([]);
      setSkill(null);
    }
  };

  const attach = async (files: File[]) => {
    if (!uploadTarget) return;
    setUploadError("");
    setUploadNote("");
    for (const file of files) {
      try {
        const storageId = await uploadBytes(() => generateUploadUrl({}), file);
        // The same file already in that space is attached as it is: not stored or indexed again.
        const r = await uploadFile({ storageId: storageId as any, name: file.name, spaceId: uploadTarget._id as any });
        const fileId = r.fileId as string;
        if (r.reused) setUploadNote(t("composer.reused", { name: r.name, space: uploadTarget.kind === "personal" ? t("space.mine") : `«${uploadTarget.name}»` }));
        if (mentions.some((m) => m.kind === "file" && m.id === fileId)) continue;
        const m: Mention = { kind: "file", id: fileId, name: r.name, spaceId: uploadTarget._id };
        if (!r.reused) setUploads((u) => [...u, { fileId, spaceId: uploadTarget._id, name: file.name }]);
        setMentions((ms) => [...ms, m]);
      } catch (err) {
        setUploadError(errorText(err));
      }
    }
  };

  const visibleMentions = mentions.filter((m) => m.kind !== "agent");
  // plans/16: in a shared chat, a message naming people goes to them; the assistant answers only if asked too.
  const named = props.shared ? visibleMentions.filter((m) => m.kind === "person") : [];
  const calling = !!props.shared && (visibleMentions.some((m) => m.kind === "assistant") || CALLS_ASSISTANT.test(text));

  return (
    <div>
      <div
        className="relative rounded-lg border border-control bg-surface shadow-[0_2px_10px_rgba(0,0,0,0.04)] focus-within:border-ink"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void attach([...e.dataTransfer.files]);
        }}
      >
        {query !== null && items.length > 0 && (
          <MentionList items={items as (Mention & { detail: string })[]} active={active} onPick={pick} />
        )}
        {slash !== null && mySkills && (
          <div className="absolute inset-x-2 bottom-full z-20 mb-2 max-h-72 animate-pop overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-[0_8px_24px_rgba(0,0,0,0.08)]" role="listbox" aria-label={t("composer.skills")}>
            {skillItems.map((s, i) => (
              <button
                key={s._id}
                role="option"
                aria-selected={i === active}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-start text-sm ${i === active ? "bg-active" : "hover:bg-active"}`}
                onMouseDown={(e) => (e.preventDefault(), pickSkill(s))}
              >
                <span className="font-medium text-primary" dir="ltr">
                  /{s.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted">{s.title}</span>
                {s.space && <span className="badge shrink-0">{t("composer.spaceSkill")}</span>}
                <span className="max-w-[40%] shrink-0 truncate text-xs text-faint">{s.description}</span>
              </button>
            ))}
            {skillItems.length === 0 && (
              <a className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-muted hover:bg-active" href="#/skills">
                <Icon name="plus" size={14} /> {mySkills.length ? t("composer.noSkillMatch") : t("composer.noSkills")}
              </a>
            )}
          </div>
        )}
        {props.shared && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2 text-xs text-muted">
            <Icon name={calling ? "bot" : "users"} size={13} />
            <span>
              {calling
                ? named.length
                  ? t("composer.assistantAndNotify", { names: joinList(named.map((m) => m.name)) })
                  : t("composer.assistantAnswers")
                : named.length
                  ? t("composer.toPeople", { names: joinList(named.map((m) => m.name)) })
                  : t("composer.toTeam")}
            </span>
          </div>
        )}
        {(visibleMentions.length > 0 || skill) && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3">
            {skill && (
              <span className="flex h-7 items-center gap-1.5 rounded-md bg-primary-soft ps-2 pe-1 text-xs text-primary">
                <span className="font-medium" dir="ltr">
                  /{skill.name}
                </span>
                <span>{t("composer.yourSkill")}</span>
                <button
                  className="grid h-5 w-5 place-items-center rounded hover:bg-surface"
                  aria-label={t("composer.remove", { name: `/${skill.name}` })}
                  onClick={() => {
                    setText((t) => t.replace(`/${skill.name} `, "").replace(`/${skill.name}`, ""));
                    setSkill(null);
                  }}
                >
                  <Icon name="x" size={12} />
                </button>
              </span>
            )}
            {visibleMentions.map((m) => {
              const up = uploads.find((u) => u.fileId === m.id);
              const st = up ? ingest?.find((x) => x.fileId === m.id) : null;
              return (
                <span key={m.id} className="flex h-7 max-w-[260px] items-center gap-1.5 rounded-md bg-raised ps-2 pe-1 text-xs">
                  <Icon name={m.kind === "file" ? "file" : m.kind === "person" ? "user" : m.kind === "assistant" ? "bot" : "folder"} size={14} />
                  <span className="truncate">{m.name}</span>
                  {up && st?.state !== "ready" && <span className="shrink-0 text-muted">{st?.state === "failed" ? t("composer.readFailed") : t("composer.preparing")}</span>}
                  <button
                    className="grid h-5 w-5 place-items-center rounded hover:bg-control"
                    aria-label={t("composer.remove", { name: m.name })}
                    onClick={() => {
                      setMentions((ms) => ms.filter((x) => x.id !== m.id));
                      setUploads((u) => u.filter((x) => x.fileId !== m.id));
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        {visibleMentions.some((m) => m.kind === "person") && (
          <p className="px-3 pt-1.5 text-xs text-muted">
            {props.shared ? (
              <>{t("composer.mentionShared", { names: joinList(visibleMentions.filter((m) => m.kind === "person").map((m) => m.name)) })}</>
            ) : (
              <>{t("composer.mentionPrivate", { names: joinList(visibleMentions.filter((m) => m.kind === "person").map((m) => m.name)) })}</>
            )}
          </p>
        )}
        <textarea
          ref={ta}
          rows={props.starters ? 3 : 1}
          dir="auto"
          className="block max-h-60 w-full resize-none bg-transparent px-4 pt-3 focus-visible:outline-none text-[15px] leading-7 outline-none placeholder:text-faint"
          placeholder={props.space ? t("composer.placeholderSpace") : t("composer.placeholder")}
          aria-label={t("composer.message")}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            updateQuery(e.target.value, e.target.selectionStart);
          }}
          onClick={(e) => updateQuery(text, e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "u" && uploadTarget) return e.preventDefault(), fileInput.current?.click();
            if (slash !== null && skillItems.length) {
              if (e.key === "ArrowDown") return e.preventDefault(), setActive((a) => (a + 1) % skillItems.length);
              if (e.key === "ArrowUp") return e.preventDefault(), setActive((a) => (a - 1 + skillItems.length) % skillItems.length);
              if (e.key === "Enter" || e.key === "Tab") return e.preventDefault(), pickSkill(skillItems[active]!);
              if (e.key === "Escape") return e.preventDefault(), setSlash(null);
            }
            if (query !== null && items.length) {
              if (e.key === "ArrowDown") return e.preventDefault(), setActive((a) => (a + 1) % items.length);
              if (e.key === "ArrowUp") return e.preventDefault(), setActive((a) => (a - 1 + items.length) % items.length);
              if (e.key === "Enter" || e.key === "Tab") return e.preventDefault(), pick(items[active]!);
              if (e.key === "Escape") return e.preventDefault(), setQuery(null);
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <Popover label={t("composer.add")} trigger={<Icon name="plus" size={18} />} triggerClass="btn-ghost w-9 rounded-lg px-0">
            {(close) => (
              <>
                <PopoverItem
                  icon="clip"
                  title={t("composer.attach")}
                  description={uploadTarget ? t("composer.savedIn", { space: uploadTarget.kind === "personal" ? t("space.mine") : uploadTarget.name }) : t("composer.noSpace")}
                  hint="Ctrl+U"
                  disabled={!uploadTarget}
                  onSelect={() => (close(), fileInput.current?.click())}
                />
                <PopoverItem icon="at" title={t("composer.mention")} description={t("composer.mentionHint")} hint="@" onSelect={() => (close(), insertTrigger("@"))} />
                <PopoverItem icon="bot" title={t("composer.useSkill")} description={t("composer.useSkillHint")} hint="/" onSelect={() => (close(), insertTrigger("/"))} />
                {props.threadId && <ConnectorSwitches threadId={props.threadId} />}
              </>
            )}
          </Popover>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const list = [...(e.target.files ?? [])];
              e.target.value = "";
              void attach(list);
            }}
          />
          <EffortPicker value={props.effort} onChange={props.onEffort} level={level} />
          {/* The agent is chosen per question; a picker shows only on a chat pinned to one (to unpin it). */}
          {props.onAgent && props.agentId && <AgentPicker value={props.agentId} onChange={props.onAgent} />}
          <span className="ms-auto text-xs text-muted">{pending.length ? t("composer.waitingFile") : left !== null && left <= 10 ? (left > 0 ? t("composer.left", { n: left }) : t("composer.limitReached", { level: level!.name })) : ""}</span>
          {props.context && <ContextMeter used={props.context.used} limit={props.context.limit} newChatHref={props.newChatHref} />}
          {props.working && props.onStop ? (
            <button className="btn-secondary w-9 animate-pop rounded-lg px-0" aria-label={t("composer.stop")} title={t("composer.stopAnswer")} onClick={props.onStop}>
              <Icon name="stop" size={16} />
            </button>
          ) : (
            <button className="btn-primary w-9 rounded-lg px-0" aria-label={t("composer.send")} disabled={busy || props.working || !text.trim() || pending.length > 0} onClick={() => void submit()}>
              <Icon name="send" size={18} />
            </button>
          )}
        </div>
      </div>
      {uploadError && <p className="mt-2 text-sm text-negative">{uploadError}</p>}
      {uploadNote && <p className="mt-2 text-sm text-muted" role="status">{uploadNote}</p>}
      {props.starters && <Starters spaceId={props.space?._id} onPick={(s) => {
        if (s.threadId) return props.go?.(`/chat/${s.threadId}`);
        const t = s.text ?? "";
        setText(t);
        // A starter is a request for the assistant: in a shared chat it calls it (plans/16).
        if (props.shared) setMentions((ms) => (ms.some((m) => m.kind === "assistant") ? ms : [{ kind: "assistant", id: "assistant", name: assistantName() }, ...ms]));
        if (s.mention) setMentions((ms) => (ms.some((m) => m.id === s.mention!.id) ? ms : [...ms, s.mention!]));
        if (s.skill) setSkill(s.skill);
        requestAnimationFrame(() => {
          const el = ta.current!;
          el.focus();
          el.setSelectionRange(t.length, t.length);
          if (!s.mention) updateQuery(t, t.length);
        });
      }} />}
    </div>
  );
}

/** Same rule as the server (chat.callsAssistant): «@المساعد» or «@ai» typed in the text calls the assistant. */
const CALLS_ASSISTANT = /(^|[\s(«"'])@(المساعد|مساعد|ai|assistant)(?=$|[\s،,.:؛؟?!)»"'])/i;

const KIND_LABEL: Record<string, Key> = { file: "kind.file", space: "kind.space", agent: "kind.agent", person: "kind.person", assistant: "kind.assistant" };
/** «@المساعد» in Arabic; the server accepts both names (chat.callsAssistant). */
const assistantName = () => (getLang() === "en" ? "assistant" : "المساعد");

function MentionList({ items, active, onPick }: { items: (Mention & { detail: string })[]; active: number; onPick: (m: Mention) => void }) {
  return (
    <div className="absolute inset-x-2 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-[0_8px_24px_rgba(0,0,0,0.08)]" role="listbox" aria-label={t("composer.mentions")}>
      {items.map((it, i) => (
        <button
          key={`${it.kind}-${it.id}`}
          role="option"
          aria-selected={i === active}
          className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-start text-sm ${i === active ? "bg-active" : "hover:bg-active"}`}
          onMouseDown={(e) => (e.preventDefault(), onPick(it))}
        >
          <Icon name={it.kind === "file" ? "file" : it.kind === "space" ? "folder" : it.kind === "person" ? "user" : "bot"} size={16} className="text-muted" />
          <span className="min-w-0 flex-1 truncate">{it.name}</span>
          <span className="max-w-[45%] shrink-0 truncate text-xs text-muted">
            {KIND_LABEL[it.kind] ? t(KIND_LABEL[it.kind]!) : ""}
            {it.detail ? ` · ${it.detail}` : ""}
          </span>
        </button>
      ))}
    </div>
  );
}

/** A quiet agent choice: the default first. */
type Effort = "auto" | "fast" | "deep";
const EFFORTS: Effort[] = ["auto", "fast", "deep"];
/**
 * How full the assistant's working memory was on the last answer. Hidden while there's room (under
 * half): an employee needs it only when it changes what they should do. Older messages are
 * summarised on their own, so it never blocks; near the top it suggests a new chat, because the
 * summary keeps the gist, not every detail.
 */
function ContextMeter({ used, limit, newChatHref }: { used: number; limit: number; newChatHref?: string }) {
  const pct = Math.min(100, Math.round((used / limit) * 100));
  if (pct < 50) return null;
  const high = pct >= 80;
  const r = 7;
  const c = 2 * Math.PI * r;
  const tip = high ? t("composer.contextHigh", { pct }) : t("composer.context", { pct });
  return (
    <span className={`flex items-center gap-1.5 text-xs ${high ? "text-warning" : "text-muted"}`} title={tip} role="status" aria-label={tip}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="-rotate-90">
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} strokeLinecap="round" />
      </svg>
      <span className="num">{t("common.percent", { n: pct })}</span>
      {high && newChatHref && (
        <a className="rounded px-1.5 py-0.5 hover:bg-warning-soft" href={newChatHref}>
          {t("nav.newChat")}
        </a>
      )}
    </span>
  );
}

function savedEffort(): Effort {
  try {
    const v = localStorage.getItem("onespace.effort");
    return v === "fast" || v === "deep" ? v : "auto";
  } catch {
    return "auto";
  }
}

/** Thinking level (like Claude's): «تلقائي» by default, remembered on this device. */
function EffortPicker({ value, onChange, level }: { value: Effort; onChange: (e: Effort) => void; level?: { name: string; deep: boolean; model: string } }) {
  // A level without thinking runs «تفكير عميق» as «تلقائي» without it (the server enforces this too).
  const noDeep = level ? !level.deep : false;
  if (noDeep && value === "deep") value = "auto";
  const cur = EFFORTS.includes(value) ? value : "auto";
  return (
    <Popover
      label={t("effort.label")}
      align="start"
      width="w-72"
      triggerClass={`flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors hover:bg-active ${value === "deep" ? "text-primary" : "text-muted"}`}
      trigger={
        <>
          <Icon name="bulb" size={16} />
          <span className={value === "deep" ? "" : "text-ink"}>{t(`effort.${cur}` as Key)}</span>
          <Icon name="down" size={12} />
        </>
      }
    >
      {(close) => (
        <>
          <div className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-muted">{t("effort.label")}</div>
          {EFFORTS.map((e) => (
            <PopoverItem
              key={e}
              title={t(`effort.${e}` as Key)}
              description={e === "deep" && noDeep ? t("effort.notInLevel", { level: level!.name }) : t(`effort.${e}Hint` as Key)}
              checked={e === value}
              disabled={e === "deep" && noDeep}
              onSelect={() => (onChange(e), close())}
            />
          ))}
        </>
      )}
    </Popover>
  );
}

function AgentPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const agents = useQuery(api.agents.available);
  if (!agents?.length) return null;
  // No pick = «تلقائي»: the router chooses the agent for each question (plans/07 §C). A pick pins it.
  const current = agents.find((a) => a._id === value);
  return (
    <label className="relative flex h-9 items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-active" title={current?.description ?? t("agent.autoHint")}>
      <Icon name="bot" size={16} />
      <select className="cursor-pointer appearance-none bg-transparent pe-4 text-xs text-ink outline-none" aria-label={t("agent.label")} value={current ? current._id : ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{t("effort.auto")}</option>
        {agents.map((a) => (
          <option key={a._id} value={a._id}>
            {a.name}
          </option>
        ))}
      </select>
      <Icon name="down" size={12} className="pointer-events-none absolute end-1.5" />
    </label>
  );
}

// ---------------------------------------------------------------- messages

const secs = (ms: number | null) => (ms === null ? "" : ms < 1000 ? t("time.ms", { n: ms }) : t("time.s", { n: (ms / 1000).toFixed(ms < 10_000 ? 1 : 0) }));

/** The step timeline (plans/07 §D): what the assistant did, in order, with times. */
function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol className="space-y-1 border-s-2 border-line ps-3">
      {steps.map((st, i) => (
        <li key={i} className="flex animate-fade flex-wrap items-center gap-2 text-xs">
          <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full ${st.state === "failed" ? "bg-negative-soft text-negative" : st.state === "running" ? "bg-primary-soft text-primary" : "bg-positive-soft text-positive"}`}>
            {st.state === "running" ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" /> : <Icon name={st.state === "failed" ? "x" : "check"} size={10} />}
          </span>
          <span className={st.state === "running" ? "text-ink" : "text-muted"}>{say(st.labelMsg ?? st.label).replace(/…$/, "")}</span>
          {st.detail && <span className="truncate text-faint">{say(st.detail)}</span>}
          {st.ms !== null && <span className="meta num ms-auto">{secs(st.ms)}</span>}
          {st.shell && <ShellRun shell={st.shell} />}
        </li>
      ))}
    </ol>
  );
}

/** plans/24 step 3: a `bash` step's command, its output and what became of each file it changed, folded. */
function ShellRun({ shell }: { shell: NonNullable<Step["shell"]> }) {
  return (
    <details className="basis-full">
      <summary className="cursor-pointer text-faint">{t("chat.shell.show")}</summary>
      <div className="mt-1 space-y-1">
        <p className="text-faint">{t("chat.shell.command")}</p>
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-active p-2 text-[11px]" dir="ltr">
          {shell.command}
        </pre>
        {shell.output && (
          <>
            <p className="text-faint">{t("chat.shell.output")}</p>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-active p-2 text-[11px]" dir="ltr">
              {shell.output}
            </pre>
          </>
        )}
        {shell.lines.length > 0 && (
          <>
            <p className="text-faint">{t("chat.shell.changes")}</p>
            <ul className="space-y-0.5">
              {shell.lines.map((l, i) => (
                <li key={i}>{say(l)}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}

/** «أوقفتَ الإجابة قبل أن تبدأ»: the stop is the person's own, not a failure. Old rows hold the Arabic text, new ones its key. */
const stoppedBeforeStart = (turn: { error: string | null; errorMsg?: Said | null }) =>
  turn.errorMsg ? turn.errorMsg.key === "turn.stoppedBeforeStart" : turn.error === arabic({ key: "turn.stoppedBeforeStart" });

function TurnStatus({ threadId, turn, onRetry }: { threadId: string; turn: { state: string; label: string | null; labelMsg?: Said | null; streamId: string | null; error: string | null; errorMsg?: Said | null; ahead: number; steps?: Step[]; mine?: boolean }; onRetry: () => void }) {
  const stream = useQuery(api.chat.stream, turn.streamId && turn.state === "running" ? { threadId, streamId: turn.streamId } : "skip");
  if (turn.state === "failed")
    return (
      <div className={`flex items-center gap-3 rounded-md px-3 py-2 text-sm ${stoppedBeforeStart(turn) ? "bg-sunken text-muted" : "bg-negative-soft text-negative"}`}>
        <span className="flex-1">{stoppedBeforeStart(turn) ? say(turn.errorMsg ?? turn.error) : t("turn.failed", { error: say(turn.errorMsg ?? turn.error) })}</span>
        {turn.mine !== false && (
          <button className="btn-ghost h-8 text-negative" onClick={onRetry}>
            <Icon name="retry" size={14} /> {t("common.retry")}
          </button>
        )}
      </div>
    );
  if (turn.state === "queued") return <p className="text-sm text-muted">{turn.ahead > 0 ? t("turn.queuedAhead", { n: turn.ahead }) : t("turn.queued")}</p>;
  return (
    <div>
      {turn.steps && turn.steps.length > 0 && !stream?.text && (
        <div className="mb-2">
          <StepList steps={turn.steps} />
        </div>
      )}
      {stream?.text ? <div className="md caret" dangerouslySetInnerHTML={{ __html: renderAnswer(stream.text, new Set()) }} /> : null}
      <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
        {turn.label ? say(turn.labelMsg ?? turn.label) : "…"}
      </p>
    </div>
  );
}

function MessageView({ m, isLast, canWrite, busy, onRetry, onReask, onOpenArtifact }: { m: Msg; isLast: boolean; canWrite: boolean; busy?: boolean; onRetry: () => void; onReask?: (agentId: string) => void; onOpenArtifact: (id: string) => void }) {
  const feedback = useMutation(api.chat.feedback);
  const [showSteps, setShowSteps] = useState(false);
  const [showParts, setShowParts] = useState(false);
  const requestDownload = useMutation(api.files.requestDownload);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const byN = useMemo(() => new Map(m.citations.map((c) => [c.n, c])), [m.citations]);
  const checks = useMemo(() => new Map(m.citations.filter((c) => c.check).map((c) => [c.n, c.check!])), [m.citations]);
  // plans/22: a message the server wrote has a key; its stored text is the exact Arabic.
  const text = m.textMsg && getLang() !== "ar" ? say(m.textMsg) : m.text;
  const html = useMemo(() => (m.role === "assistant" ? renderAnswer(text, new Set(byN.keys()), checks) : ""), [text, byN, checks, m.role]);

  if (m.role === "user" && m.team) return <TeamMessage messageId={m.id} author={m.author ?? null} mine={!!m.mine} text={m.text ?? ""} to={m.team.to} viaAssistant={!!m.team.viaAssistant} canWrite={canWrite} busy={!!busy} />;
  // A member agent's own turn on a message addressed to it: the message's badge already says it is on it.
  if (m.role === "user" && m.handoffOf) return m.byAgent ? null : <HandoffLine by={m.mine ? null : (m.author ?? t("common.colleague"))} />;
  if (m.role === "user")
    return (
      <div className="flex animate-rise flex-col items-start gap-1.5">
        {m.author && <span className="text-xs font-medium text-muted">{m.mine ? t("chat.you") : m.author}</span>}
        {m.attached?.length ? (
          <div className="flex max-w-[85%] flex-wrap gap-1.5">
            {m.attached.map((a, i) => (
              <span key={i} className="flex h-7 max-w-[260px] items-center gap-1.5 rounded-md border border-line bg-surface px-2 text-xs text-muted">
                <Icon name={a.kind === "file" ? "file" : "folder"} size={13} />
                <span className="truncate">{a.name}</span>
              </span>
            ))}
          </div>
        ) : null}
        <UserText text={m.text ?? ""} />
      </div>
    );

  const open = async (c: Citation) => {
    setError("");
    try {
      const pdfLike = /\.pdf$/i.test(c.fileName);
      const link = await requestDownload({ fileId: c.fileId as any, inline: pdfLike });
      if (pdfLike) window.open(link + (c.page ? `#page=${c.page}` : ""), "_blank", "noopener");
      else window.location.assign(link);
    } catch (err) {
      setError(errorText(err));
    }
  };
  const sourceFiles = [...new Map(m.citations.map((c) => [c.fileId, c])).values()];

  return (
    <div className="animate-rise group space-y-3">
      {m.forName && (
        <p className="flex items-center gap-1.5 text-xs text-muted" title={t("chat.forHint")}>
          <Icon name="bot" size={13} /> {m.byAgent ? t("chat.byAgent", { name: m.forName }) : m.mine ? t("chat.forYou") : t("chat.forName", { name: m.forName })}
        </p>
      )}
      <div
        className="md"
        dir="auto"
        onClick={(e) => {
          const n = (e.target as HTMLElement).closest("[data-cite]")?.getAttribute("data-cite");
          const c = n ? byN.get(Number(n)) : undefined;
          if (c) void open(c);
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {m.proposals?.length > 0 && (
        <div className="space-y-2">
          {/* What waits on the person keeps its own card and buttons; what already ran is one card. */}
          {m.proposals
            .filter((p) => p.state === "pending" || p.state === "running")
            .map((p) => (
              <ProposalCard key={p.id} p={p} onOpenArtifact={onOpenArtifact} />
            ))}
          <DoneActions ps={m.proposals.filter((p) => p.state !== "pending" && p.state !== "running")} onOpenArtifact={onOpenArtifact} />
        </div>
      )}
      {/* plans/23 step 5: what a python run made and nobody saved: a preview, the asker's only. */}
      {(m.previews?.length ?? 0) > 0 && (
        <div className="space-y-2">
          {m.previews!.map((p) => (
            <OutputPreview key={`${p.runId}:${p.name}`} {...p} />
          ))}
        </div>
      )}
      {showSources && (
        <ul className="space-y-1 rounded-lg border border-line bg-surface p-2">
          {m.citations.map((c) => (
            <li key={c.n}>
              <button className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-active" onClick={() => void open(c)} title={c.quote}>
                <span className="cite-num mt-0.5 grid h-[18px] min-w-[18px] place-items-center rounded bg-primary-soft px-1 text-[11px] font-bold text-data num">{c.n}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{c.fileName}{c.page ? ` · ${t("chat.page", { n: c.page })}` : ""}</span>
                  <span className="line-clamp-2 text-xs text-muted">{c.quote.split("\n").slice(1).join(" ")}</span>
                  {c.check && <span className={`mt-0.5 block text-xs ${c.check === "contradicts" ? "text-negative" : "text-warning"}`}>{t(CITE_CHECK[c.check])}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-1 text-xs text-muted">
        <IconButton label={copied ? t("common.copied") : t("common.copy")} icon="copy" onClick={() => void navigator.clipboard?.writeText(text).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))} />
        {isLast && canWrite && m.mine !== false && <IconButton label={t("common.retry")} icon="retry" onClick={onRetry} />}
        {m.mine !== false && (
          <>
            <IconButton label={t("chat.helpful")} icon="thumbUp" on={m.feedback === "up"} onClick={() => void feedback({ messageId: m.id, value: m.feedback === "up" ? null : "up" })} />
            <IconButton label={t("chat.notHelpful")} icon="thumbDown" on={m.feedback === "down"} onClick={() => void feedback({ messageId: m.id, value: m.feedback === "down" ? null : "down" })} />
          </>
        )}
        {sourceFiles.length > 0 && (
          <button className="ms-1 flex h-8 items-center gap-1 rounded-md px-2 hover:bg-active" onClick={() => setShowSources(!showSources)} aria-expanded={showSources}>
            <Icon name="file" size={14} />
            {sourceFiles.length === 1 ? sourceFiles[0]!.fileName : tn("count.sources", sourceFiles.length)}
          </button>
        )}
        {copied && <span>{t("common.copied")}</span>}
        <span className="ms-auto flex items-center gap-1">
          {(m.parts?.length ?? 0) > 0 && (
            <button className="flex h-8 items-center gap-1 rounded-md px-2 hover:bg-active" onClick={() => setShowParts(!showParts)} aria-expanded={showParts} title={t("chat.partsHint")}>
              <Icon name="users" size={14} />
              {tn("count.agents", m.parts!.length)}
            </button>
          )}
          {m.steps?.length > 0 && (
            <button className="flex h-8 items-center gap-1 rounded-md px-2 hover:bg-active" onClick={() => setShowSteps(!showSteps)} aria-expanded={showSteps}>
              <Icon name="tasks" size={14} />
              {tn("count.steps", m.steps.length)}
              {m.ms ? <span className="num text-faint">· {secs(m.ms)}</span> : null}
            </button>
          )}
          {m.userSkill && (
            <span className="badge-primary" dir="ltr" title={t("chat.userSkillHint")}>
              /{m.userSkill}
            </span>
          )}
          {m.skill && <SkillChip skill={m.skill} onReask={isLast ? onReask : undefined} />}
        </span>
      </div>
      {showSteps && m.steps?.length > 0 && <StepList steps={m.steps} />}
      {showParts && (m.parts?.length ?? 0) > 0 && <PartList parts={m.parts!} />}
      {error && <p className="text-xs text-negative">{error}</p>}
    </div>
  );
}

/** The parts a split request was worked in (plans/08 §A): each agent's own result, collapsed. */
function PartList({ parts }: { parts: Part[] }) {
  return (
    <div className="space-y-2">
      {parts.map((p, i) => (
        <details key={i} className="animate-fade rounded-lg border border-line bg-surface">
          <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
            <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs ${p.ok ? "bg-positive-soft text-positive" : "bg-negative-soft text-negative"}`}>{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{p.goal}</span>
            <span className="badge shrink-0">
              <Icon name="bot" size={12} /> {p.agent}
            </span>
            <span className="meta num shrink-0">{secs(p.ms)}</span>
          </summary>
          <div className="md border-t border-rule px-3 py-2 text-sm" dangerouslySetInnerHTML={{ __html: renderAnswer(p.text, new Set()) }} />
        </details>
      ))}
    </div>
  );
}

/** Which agent answered; on the last answer, a menu to answer again with another one (pins it). */
function SkillChip({ skill, onReask }: { skill: { agentId: string; name: string; routed: boolean }; onReask?: (agentId: string) => void }) {
  const agents = useQuery(api.agents.available, onReask ? {} : "skip");
  const label = `${say(skill.name)}${skill.routed ? ` · ${t("effort.auto")}` : ""}`;
  if (!onReask || !agents || agents.length < 2)
    return (
      <span className="badge" title={skill.routed ? t("agent.routedHint") : t("agent.pinnedHint")}>
        <Icon name="bot" size={12} /> {label}
      </span>
    );
  return (
    <Menu
      label={t("agent.label")}
      icon="bot"
      text={label}
      items={agents
        .filter((a) => a._id !== skill.agentId)
        .map((a) => ({ label: t("agent.reask", { name: a.name }), hint: a.isDefault ? t("agent.default") : undefined, onSelect: () => onReask(a._id) }))}
    />
  );
}

function IconButton({ label, icon, onClick, on }: { label: string; icon: "copy" | "retry" | "thumbUp" | "thumbDown"; onClick: () => void; on?: boolean }) {
  return (
    <button className={`grid h-8 w-8 place-items-center rounded-md hover:bg-active ${on ? "bg-active text-ink" : ""}`} aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} size={15} />
    </button>
  );
}

const PROPOSAL_TONE: Record<string, string> = {
  pending: "bg-warning-soft text-warning",
  running: "bg-raised text-ink",
  executed: "bg-positive-soft text-positive",
  failed: "bg-negative-soft text-negative",
  cancelled: "bg-raised text-muted",
  expired: "bg-raised text-muted",
  undone: "bg-raised text-muted",
};
/** A proposal's state as a label and a tone; unknown states show as they are. */
const proposalState = (state: string, tone = "bg-raised") => ({ label: PROPOSAL_TONE[state] ? t(`prop.state.${state}` as Key) : state, tone: PROPOSAL_TONE[state] ?? tone });
/** «العنوان: …»: a field of a proposal's summary line. */
const field = (k: Key, value: string | number) => `${t(k)}: ${value}`;
const clip = (s: string, n = 240) => (s.length > n ? `${s.slice(0, n)}…` : s);

function proposalSummary(p: Proposal): string[] {
  const a = p.args ?? {};
  const out: string[] = [];
  if (a.title) out.push(field("prop.f.title", a.title));
  if (a.kind) out.push(field("prop.f.kind", a.kind));
  if (a.format) out.push(field("prop.f.format", ({ docx: "Word", pdf: "PDF", pptx: "PowerPoint" } as Record<string, string>)[a.format] ?? a.format));
  if (p.tool === "notify_colleague") {
    if (Array.isArray(a.people)) out.push(field("prop.f.to", joinList(a.people)));
    if (a.message) out.push(field("prop.f.message", String(a.message).slice(0, 300)));
    return out;
  }
  if (p.tool === "publish_output") {
    out.push(field("prop.f.audience", a.audience === "public" ? t("prop.audience.public") : a.audience === "workspace" ? t("prop.audience.workspace") : t("prop.audience.space")));
    if (typeof a.version === "number") out.push(field("prop.f.version", a.version));
    if (Array.isArray(a.grants)) out.push(...(a.grants.length ? a.grants.map((g: string) => field("prop.f.appCan", say(g))) : [t("prop.appNoLists")]));
    else if (a.form) out.push(t("prop.formToList"));
    return out;
  }
  if (p.tool === "propose_record_set") {
    const sm = a.summary;
    if (!sm) return out;
    if (sm.errors?.length) return [...out, ...sm.errors.map((e: string) => field("prop.f.failed", say(e)))];
    if (a.name) out.push(field("prop.f.record", a.name));
    if (sm.space) out.push(field("prop.f.inSpace", sm.space));
    out.push(field("prop.f.rows", sm.rows));
    const TYPE: Record<string, Key> = { text: "prop.type.text", number: "prop.type.number", date: "prop.type.date", boolean: "prop.type.boolean" };
    out.push(field("prop.f.columns", joinList(sm.columns.map((c: any) => `${c.header} (${TYPE[c.type] ? t(TYPE[c.type]!) : c.type})`))));
    out.push(sm.owner ? field("prop.f.rowOwner", t("prop.ownerMatch", { header: sm.owner.header, matched: sm.owner.matched, distinct: sm.owner.distinct })) : t("prop.noOwnerColumn"));
    if (sm.uniqueBy?.length) out.push(field("prop.f.unique", sm.uniqueBy.join(" + ")));
    return out;
  }
  if (p.tool === "fill_template" && a.summary) {
    const sm = a.summary;
    if (sm.error) return [field("prop.f.failed", say(sm.error))];
    out.push(field("prop.f.template", sm.template));
    out.push(field("prop.f.drafts", sm.count));
    if (sm.existing) out.push(t("prop.existing", { n: sm.existing }));
    if (sm.people?.length) out.push(field("prop.f.audience", joinList(sm.people) + (sm.count > sm.people.length ? t("prop.andOthers", { n: sm.count - sm.people.length }) : "")));
    out.push(t("prop.toManager"));
    return out;
  }
  if (p.tool === "update_list") {
    if (Array.isArray(a.addColumns) && a.addColumns.length) out.push(field("prop.f.newColumns", joinList(a.addColumns.map((c: any) => c?.name).filter(Boolean))));
    if (Array.isArray(a.add) && a.add.length) out.push(field("prop.f.newRows", a.add.length));
    if (Array.isArray(a.update) && a.update.length) out.push(field("prop.f.changedRows", a.update.length));
    if (Array.isArray(a.remove) && a.remove.length) out.push(field("prop.f.removedRows", a.remove.length));
    return out;
  }
  if (p.tool === "update_artifact") {
    const ren = a.renameColumns && typeof a.renameColumns === "object" ? Object.entries(a.renameColumns) : [];
    if (ren.length) out.push(...ren.map(([f, t]) => `«${f}» ← «${t}»`));
    if (Array.isArray(a.removeColumns) && a.removeColumns.length) out.push(field("prop.f.removedColumn", joinList(a.removeColumns)));
    if (a.replace && typeof a.replace.find === "string") out.push(field("prop.f.replacePart", clip(a.replace.find)), field("prop.f.replaceWith", clip(String(a.replace.with ?? ""))));
  }
  if (p.tool === "create_task" || p.tool === "update_task") {
    const sm = a.summary;
    if (sm?.error) return [field("prop.f.failed", say(sm.error))];
    // The task's own line is the card's title. Keyed lines (plans/22) are worded in the reader's
    // language; a card stored before keys shows its Arabic lines, where an update's first is the task.
    if (Array.isArray(sm?.linesMsg)) return sm.linesMsg.filter((l: Said) => l.key !== "taskLine.task").map((l: Said) => say(l));
    return Array.isArray(sm?.lines) ? (p.tool === "update_task" ? sm.lines.slice(1) : sm.lines) : out;
  }
  if (p.tool === "write_app") {
    const files = a.files && typeof a.files === "object" ? Object.keys(a.files) : [];
    if (files.length) out.push(field("prop.f.files", joinList(files)));
    if (a.data && typeof a.data === "object") out.push(field("prop.f.lists", joinList(Object.keys(a.data))));
    if (a.replace && typeof a.replace.find === "string") out.push(field("prop.f.replacePart", `${a.replace.path}: ${clip(a.replace.find)}`), field("prop.f.replaceWith", clip(String(a.replace.with ?? ""))));
    return out;
  }
  if (a.skill) out.push(field("prop.f.skillScript", `/${a.skill}${a.script ? ` (${a.script})` : ""}`));
  if (Array.isArray(a.fileIds)) out.push(field("prop.f.files", a.fileIds.length));
  if (a.templateId) out.push(field("prop.f.template", a.templateId));
  if (a.recordId) out.push(field("prop.f.record", a.recordId));
  if (a.artifactId) out.push(field("prop.f.output", a.artifactId));
  return out;
}

/** Under a publish card: open the page, try it (nothing saved), copy the link, see the replies. */
function PublishedLinks({ url, listId }: { url: string; listId?: string }) {
  const [copied, setCopied] = useState(false);
  if (!url) return null;
  return (
    <>
      <a className="btn-secondary h-8" href={url} target="_blank" rel="noopener noreferrer">
        <Icon name="globe" size={14} /> {t("prop.openPage")}
      </a>
      <a className="btn-secondary h-8" href={`${url}?preview=1`} target="_blank" rel="noopener noreferrer" title={t("prop.tryHint")}>
        <Icon name="eye" size={14} /> {t("prop.try")}
      </a>
      <button className="btn-secondary h-8" onClick={() => void navigator.clipboard?.writeText(url).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}>
        <Icon name={copied ? "check" : "copy"} size={14} /> {copied ? t("common.copied") : t("prop.copyLink")}
      </button>
      {listId && (
        <a className="btn-secondary h-8" href={`#/list/${listId}`}>
          <Icon name="table" size={14} /> {t("prop.replies")}
        </a>
      )}
    </>
  );
}

/**
 * How a waiting action reads on its card: what it is (noun, not the running label), what «نفّذ»
 * will do, and the button's own verb. Tools not listed use their label and «نفّذ».
 */
/** A command or name in Latin letters inside Arabic text: isolated so it doesn't flip («/name»). */
const Ltr = ({ children }: { children: ReactNode }) => (
  <bdi dir="ltr" className="rounded bg-raised px-1 font-mono text-[0.92em]">
    {children}
  </bdi>
);

/** «مخرج جديد: العنوان»: a card title with what people wrote after it, when there is one. */
const titled = (k: Key, value?: string) => (value ? `${t(k)}: ${value}` : t(k));

const ACTION_VIEW: Record<string, { icon: IconName; title: (a: any) => ReactNode; effect?: (a: any) => ReactNode; confirm: Key; shown?: string[]; labels?: Record<string, Key> }> = {
  create_skill: {
    icon: "bulb",
    title: (a) => titled("action.create_skill", a.title || a.name),
    effect: (a) => (
      <>
        {a.scope === "space" ? t("action.create_skill.spaceEffect") : a.tool?.name ? tx("action.create_skill.toolEffect", { name: <Ltr>{a.tool.name}</Ltr> }) : tx("action.create_skill.effect", { command: <Ltr>/{a.name ?? t("action.create_skill.itsName")}</Ltr> })}
        {/* plans/21 §6: what a made tool declares, shown to whoever approves it (it grants nothing). */}
        {a.tool && typeof a.tool === "object" && (
          <div className="mt-2">
            <ToolDeclaration decl={a.tool} />
          </div>
        )}
      </>
    ),
    confirm: "action.create_skill.confirm",
    shown: ["title"],
  },
  remember: { icon: "memory", title: () => t("action.remember"), effect: () => t("action.remember.effect"), confirm: "common.save" },
  create_artifact: { icon: "file", title: (a) => titled("action.create_artifact", a.title), effect: () => t("action.create_artifact.effect"), confirm: "action.create_artifact.confirm", shown: ["title"] },
  update_artifact: { icon: "pencil", title: (a) => titled("action.update_artifact", a.title), effect: () => t("action.update_artifact.effect"), confirm: "action.update_artifact.confirm", shown: ["title"] },
  create_list: { icon: "table", title: (a) => titled("action.create_list", a.title), confirm: "action.create_list.confirm", shown: ["title"] },
  update_list: { icon: "table", title: () => t("action.update_list"), confirm: "action.update_list.confirm" },
  export_document: { icon: "download", title: () => t("action.export_document"), confirm: "action.export_document.confirm" },
  fill_template: { icon: "file", title: (a) => (a.summary?.count > 1 ? titled("action.fill_template.drafts", String(a.summary.count)) : t("action.fill_template")), confirm: "action.fill_template.confirm" },
  propose_record_set: { icon: "table", title: (a) => titled("action.propose_record_set", a.name), effect: () => t("action.propose_record_set.effect"), confirm: "action.propose_record_set.confirm" },
  run_analysis: { icon: "code", title: () => t("action.run_analysis"), effect: () => t("action.run_analysis.effect"), confirm: "action.run_analysis.confirm" },
  save: { icon: "download", title: (a) => titled("action.save", a.name ?? a.output), effect: () => t("action.save.effect"), confirm: "action.save.confirm", shown: ["output", "name"] },
  publish_output: { icon: "globe", title: (a) => titled("action.publish_output", a.title), confirm: "action.publish_output.confirm", shown: ["title"] },
  create_task: { icon: "tasks", title: (a) => titled("action.create_task", a.title), effect: () => t("action.create_task.effect"), confirm: "action.create_task.confirm", shown: ["title"], labels: { description: "arg.taskDescription" } },
  update_task: { icon: "tasks", title: (a) => titled("action.update_task", a.summary?.title), effect: () => t("action.update_task.effect"), confirm: "action.update_task.confirm", shown: ["comment"] },
  // plans/21 §5: a connector's tool that needs the person's approval.
  connect: {
    icon: "database",
    title: (a) => <>{t("action.connect")} {connectTitle(String(a.tool ?? ""))}</>,
    effect: (a) => (
      <>
        {t("action.connect.effect")} {/^(add_rows|edit_rows|delete_rows):/.test(String(a.tool ?? "")) ? t("action.connect.undoable") : t("action.connect.noUndo")}
        {a.arguments && Object.keys(a.arguments).length > 0 && (
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-sunken p-2 font-mono text-[11px]" dir="ltr">
            {JSON.stringify(a.arguments, null, 1)}
          </pre>
        )}
      </>
    ),
    confirm: "prop.run",
  },
};

/** A connector tool's name as a person reads it: «حذف صفوف من emp», or the server's own name. */
function connectTitle(tool: string): ReactNode {
  const m = /^(add_rows|edit_rows|delete_rows|post|put|patch|delete):(.+)$/.exec(tool);
  const verb: Record<string, string> = { add_rows: t("connect.add_rows"), edit_rows: t("connect.edit_rows"), delete_rows: t("connect.delete_rows"), post: t("connect.post"), put: t("connect.put"), patch: t("connect.patch"), delete: t("connect.delete") };
  if (!m) return <Ltr>{tool}</Ltr>;
  return (
    <>
      {verb[m[1]!]} <Ltr>{m[2]}</Ltr>
    </>
  );
}

/** Field names as the person reads them; ids and internal fields are left to «البيانات الخام». */
const ARG_LABEL: Record<string, Key> = {
  name: "arg.name",
  title: "arg.title",
  description: "arg.description",
  instructions: "arg.instructions",
  text: "arg.text",
  content: "arg.content",
  comment: "arg.comment",
  code: "arg.code",
  note: "arg.note",
};
const HIDDEN_ARG = /(^|_)(id|ids)$|Id$|Ids$|^scope$|^kind$|^runIds$/;

/** The readable preview of an action: short fields inline, long text rendered and folded. */
function ActionArgs({ args, skip = [], labels }: { args: any; skip?: string[]; labels?: Record<string, Key> }) {
  const [raw, setRaw] = useState(false);
  const label = (k: string) => {
    const key = labels?.[k] ?? ARG_LABEL[k];
    return key ? t(key) : undefined;
  };
  const fields = Object.entries(args ?? {}).filter(([k, v]) => label(k) && !skip.includes(k) && typeof v === "string" && v.trim() && !HIDDEN_ARG.test(k)) as [string, string][];
  const short = fields.filter(([k, v]) => v.length <= 160 && !v.includes("\n") && k !== "code");
  const long = fields.filter((f) => !short.includes(f));
  return (
    <div className="mt-3 space-y-3 border-t border-rule pt-3">
      {short.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {short.map(([k, v]) => (
            <Fragment key={k}>
              <dt className="text-muted">{label(k)}</dt>
              <dd className="text-ink" dir="auto">
                {/^[\x20-\x7e]+$/.test(v) ? <Ltr>{v}</Ltr> : v}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
      {long.map(([k, v]) => (
        <div key={k}>
          <p className="mb-1 text-xs text-muted">{label(k)}</p>
          {k === "code" ? (
            <pre className="max-h-64 overflow-auto rounded-md bg-sunken p-3 font-mono text-[11px] leading-5" dir="ltr">
              {v}
            </pre>
          ) : (
            <div className="md md-compact max-h-64 overflow-auto rounded-md bg-sunken px-3 py-2" dir="auto" dangerouslySetInnerHTML={{ __html: renderAnswer(v, new Set()) }} />
          )}
        </div>
      ))}
      <button className="text-xs text-faint hover:text-muted" onClick={() => setRaw(!raw)} aria-expanded={raw}>
        {raw ? t("prop.hideRaw") : t("prop.raw")}
      </button>
      {raw && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-sunken p-2 text-[11px]" dir="ltr">
          {JSON.stringify(args, null, 2)}
        </pre>
      )}
    </div>
  );
}

/**
 * What an app or list action makes, as the person will see it (people read neither JSON nor code):
 * a proposed app running in the sandboxed frame with its files, a list's columns and rows as a table.
 */
function ProposalPreview({ p }: { p: Proposal }) {
  const a = p.args ?? {};
  if (p.tool === "write_app") return <AppProposalPreview args={a} />;
  if (p.tool === "create_list") {
    const columns = (Array.isArray(a.columns) ? a.columns : []).filter((c: any) => c && typeof c.name === "string" && c.name) as ListCol[];
    if (!columns.length) return null;
    const rows = rowObjects(a.rows);
    return (
      <div className="mt-3 space-y-1">
        <p className="text-xs text-muted">{t("prop.listPreview")}</p>
        <RowsTable columns={columns} rows={rows} />
        {!rows.length && <p className="text-xs text-faint">{t("prop.listNoRows")}</p>}
      </div>
    );
  }
  if (p.tool === "update_list") {
    const types = new Map<string, string>((Array.isArray(a.addColumns) ? a.addColumns : []).filter((c: any) => c && typeof c.name === "string").map((c: any) => [c.name, String(c.type ?? "")]));
    const added = rowObjects(a.add);
    const changed = rowObjects((Array.isArray(a.update) ? a.update : []).map((u: any) => u?.cells));
    if (!added.length && !changed.length) return null;
    return (
      <div className="mt-3 space-y-3">
        {added.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs text-muted">{t("prop.rowsAdded")}</p>
            <RowsTable columns={columnsOf(added, types)} rows={added} />
          </div>
        )}
        {changed.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs text-muted">{t("prop.rowsChanged")}</p>
            <RowsTable columns={columnsOf(changed, types)} rows={changed} />
          </div>
        )}
      </div>
    );
  }
  return null;
}

type ListCol = { name: string; type?: string };
const LIST_TYPES = new Set(["text", "number", "date", "status", "select", "person", "check"]);
const PREVIEW_ROWS = 20;
const rowObjects = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter((r) => r && typeof r === "object" && !Array.isArray(r)) : []);
/** The columns rows fill, in the order they first appear. */
const columnsOf = (rows: Record<string, unknown>[], types: Map<string, string>): ListCol[] => [...new Set(rows.flatMap((r) => Object.keys(r)))].map((name) => ({ name, type: types.get(name) }));
function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "✓" : "—";
  if (Array.isArray(v)) return joinList(v.map(String));
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Rows as a small table (React escapes every cell); the first rows only, with how many there are. */
function RowsTable({ columns, rows }: { columns: ListCol[]; rows: Record<string, unknown>[] }) {
  const shown = rows.slice(0, PREVIEW_ROWS);
  return (
    <div>
      <div className="max-h-72 overflow-auto rounded-md border border-rule">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-raised text-muted">
            <tr>
              {columns.map((c) => (
                <th key={c.name} className="whitespace-nowrap px-2 py-1.5 text-start font-medium" dir="auto">
                  {c.name}
                  {c.type && LIST_TYPES.has(c.type) && c.type !== "check" && <span className="ms-1.5 text-[10px] font-normal text-faint">{t(`list.type.${c.type}` as Key)}</span>}
                </th>
              ))}
            </tr>
          </thead>
          {shown.length > 0 && (
            <tbody className="divide-y divide-rule">
              {shown.map((r, i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.name} className="px-2 py-1 align-top text-ink" dir="auto">
                      {cellText(r[c.name])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          )}
        </table>
      </div>
      {rows.length > shown.length && <p className="mt-1 text-xs text-faint">{t("prop.listShowing", { shown: shown.length, rows: tn("count.rows", rows.length) })}</p>}
    </div>
  );
}

/**
 * A proposed app (write_app): when it carries index.html, the page running as it will be published
 * (onebase/lib/appBundle.ts builds it the same way; a new version adds its changes to the current
 * files), in the sandboxed frame with no network. Its calls for data are answered here: nothing is
 * read or saved in a preview. Then the files it writes, with their sizes.
 */
function AppProposalPreview({ args }: { args: any }) {
  const changes = (args?.files && typeof args.files === "object" ? args.files : {}) as Record<string, string | null>;
  const entries = Object.entries(changes);
  const hasIndex = typeof changes["index.html"] === "string";
  const appId = typeof args?.appId === "string" && args.appId ? args.appId : null;
  const openArtifact = useMutation(api.artifacts.open);
  const [base, setBase] = useState<Record<string, string> | null>(hasIndex && appId ? null : {});
  useEffect(() => {
    if (!hasIndex || !appId) return;
    let live = true;
    const keep = (files: unknown) => live && setBase(files && typeof files === "object" ? (files as Record<string, string>) : {});
    openArtifact({ artifactId: appId as any }).then(
      (r: any) => {
        try {
          keep(JSON.parse(r?.content ?? "").files);
        } catch {
          keep({});
        }
      },
      () => keep({}),
    );
    return () => {
      live = false;
    };
  }, [hasIndex, appId]);
  const page = useMemo(() => {
    if (!hasIndex || !base) return null;
    const files: Record<string, string> = { ...base };
    for (const [path, c] of entries) {
      if (c === null) delete files[path];
      else if (typeof c === "string") files[path] = c;
    }
    const lists: PageConfig["lists"] = {};
    for (const [alias, g] of Object.entries((args?.data && typeof args.data === "object" ? args.data : {}) as Record<string, any>)) lists[alias] = { write: g?.write ?? "none", read: g?.read ?? "none", columns: [] };
    const u = args?.uses && typeof args.uses === "object" ? args.uses : {};
    const can = { ask: u.ask === "signedIn" || u.ask === "anyone", connect: (Array.isArray(u.connect) ? u.connect : []).map((id: unknown) => ({ id: String(id), name: String(id) })), store: u.store === true, upload: u.upload === true };
    return bundleHtml(files, { visitor: { signedIn: true, name: null }, lists, can, test: true }, { title: String(args?.title ?? ""), footer: null });
  }, [hasIndex, base, args]);
  // The frame's policy lets run exactly the page's scripts, by hash (computed here, as the server does).
  const [ready, setReady] = useState<{ html: string; app: { hashes: string[] } } | null>(null);
  useEffect(() => {
    if (!page) return;
    let live = true;
    void Promise.all(page.scripts.map(scriptHash)).then((hashes) => live && setReady({ html: page.html, app: { hashes } }));
    return () => {
      live = false;
    };
  }, [page]);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const answer = (e: MessageEvent) => {
      const w = frame.current?.contentWindow;
      const m = e.data;
      if (!w || e.source !== w || !m || m.os !== 1 || typeof m.id !== "number") return;
      w.postMessage({ os: 1, id: m.id, ok: false, error: t("prop.appPreviewNoData") }, "*");
    };
    window.addEventListener("message", answer);
    return () => window.removeEventListener("message", answer);
  }, []);
  if (!entries.length) return null;
  return (
    <div className="mt-3 space-y-2">
      {hasIndex && (
        <div className="space-y-1">
          <p className="text-xs text-muted">{t("prop.appPreview")}</p>
          <div className="overflow-hidden rounded-md border border-rule">
            {ready ? <SandboxedFrame frameRef={frame} title={t("prop.appPreview")} html={ready.html} app={ready.app} className="h-96" /> : <div className="h-96 animate-pulse bg-sunken" />}
          </div>
          <p className="text-xs text-faint">{t("prop.appPreviewNote")}</p>
        </div>
      )}
      <div className="space-y-1">
        <p className="text-xs text-muted">{t("artifact.appFiles")}</p>
        <ul className="divide-y divide-rule rounded-md border border-rule text-xs">
          {entries.map(([path, c]) => (
            <li key={path} className="flex items-center gap-2 px-2 py-1">
              <bdi dir="ltr" className="min-w-0 flex-1 truncate font-mono">
                {path}
              </bdi>
              {isPrivate(path) && <span className="shrink-0 text-[10px] text-warning">{t("artifact.serverOnly")}</span>}
              <span className="num shrink-0 text-faint">{c === null ? t("prop.fileRemoved") : formatSize(new TextEncoder().encode(String(c)).length)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** «ينتهي بعد 23 ساعة»: the full date stays in the tooltip. */
function expiresIn(at: number) {
  const m = Math.max(0, Math.round((at - Date.now()) / 60_000));
  if (m < 60) return t("prop.expires", { in: tn("count.minutes", m) });
  const h = Math.round(m / 60);
  if (h < 48) return t("prop.expires", { in: tn("count.hours", h) });
  return t("prop.expires", { in: tn("count.days", Math.round(h / 24)) });
}

function ProposalCard({ p, onOpenArtifact }: { p: Proposal; onOpenArtifact: (id: string) => void }) {
  const confirm = useAction(api.chat.confirmProposal);
  const cancel = useMutation(api.chat.cancelProposal);
  const undo = useMutation(api.chat.undo);
  const [kept, setKept] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = p.state === "pending";
  const [open, setOpen] = useState(pending);
  const st = proposalState(p.state);
  const view = ACTION_VIEW[p.tool];
  const title = view?.title(p.args ?? {}) ?? toolLabel(p.tool, p.label).replace(/…$/, "");
  const summary = proposalSummary(p).filter((l) => !l.startsWith(`${t("prop.f.title")}:`) || !view);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`rounded-lg border bg-surface text-sm ${pending ? "border-warning/40 shadow-sm" : "border-line"}`}>
      <div className="flex items-start gap-3 p-3">
        <span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md ${pending ? "bg-warning-soft text-warning" : "bg-raised text-muted"}`}>
          <Icon name={view?.icon ?? "play"} size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium" dir="auto">
              {title}
            </span>
            <span className={`rounded px-2 py-0.5 text-xs ${st.tone}`}>{p.auto && p.state === "executed" ? t("prop.autoDone") : pending ? (p.mine === false ? t("prop.waitsRequester") : t("prop.waitsYou")) : st.label}</span>
            {p.auto && p.state === "executed" && <span className="meta">{p.rule ? t("prop.byRule", { rule: ruleLabel(p.rule) }) : p.tool === "notify_colleague" ? t("prop.inThisChat") : p.tool === "connect" ? t("prop.byAdminPermission") : t("prop.inYourSpace")}</span>}
            {p.tier === 3 && pending && <span className="badge-warning">{t("prop.sensitive")}</span>}
          </div>
          {pending && p.stale && (
            <p className="mt-1 text-xs text-warning" role="status">
              {t("prop.stale")}
              {p.mine !== false && ` ${t("prop.askAgain")}`}
            </p>
          )}
          {pending && !p.stale && view?.effect && <p className="mt-1 text-xs text-muted">{view.effect(p.args ?? {})}</p>}
          {summary.length > 0 && (
            <ul className="mt-1 text-xs text-muted">
              {summary.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
        </div>
        <button className="btn-ghost h-8 shrink-0 px-2 text-xs" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? t("prop.hidePreview") : t("prop.preview")}
          <Icon name={open ? "up" : "down"} size={13} />
        </button>
      </div>
      {open && (
        <div className="px-3 pb-1">
          <ProposalPreview p={p} />
          <ActionArgs args={p.args} skip={view?.shown} labels={view?.labels} />
        </div>
      )}
      <div className="px-3 pb-3">
        {p.state === "executed" && p.display ? (
          <p className="mt-1 text-sm text-ink">{say(p.display).replace(/\s*#\/(list|tasks)\/\w+$/, "").replace(/\s*https?:\/\/\S+\/p\/[\w-]+$/, "")}</p>
        ) : p.result &&
          (p.state === "executed" ? (
            <details className="mt-1 text-xs text-muted">
              <summary className="cursor-pointer">{t("prop.output")}</summary>
              <pre className="mt-1 max-h-72 overflow-auto rounded bg-raised p-2 font-mono text-[11px] leading-5" dir="ltr">
                {p.result}
              </pre>
            </details>
          ) : (
            <p className="mt-1 whitespace-pre-wrap text-xs text-muted">{say(p.result)}</p>
          ))}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {(p.undoable ?? p.auto) && p.state === "executed" && p.mine !== false && (
            <button className="btn-secondary h-8" disabled={busy} onClick={() => void run(async () => setKept(((await undo({ proposalId: p.id })) as { kept: string[] }).kept))}>
              <Icon name="retry" size={14} /> {t("prop.undo")}
            </button>
          )}
          {pending && p.mine !== false && (
            <>
              <button className="btn-primary h-8" disabled={busy || !!p.stale} onClick={() => void run(() => confirm({ proposalId: p.id }))}>
                <Icon name="check" size={14} /> {busy ? t("prop.state.running") : t(view?.confirm ?? "prop.run")}
              </button>
              <button className="btn-ghost h-8" disabled={busy} onClick={() => void run(() => cancel({ proposalId: p.id }))}>
                {t("prop.noThanks")}
              </button>
              <span className="ms-auto text-xs text-faint num" title={new Date(p.expiresAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}>
                {expiresIn(p.expiresAt)}
              </span>
            </>
          )}
          {pending && p.stale && (p.args?.artifactId || p.args?.appId) && <OutputChip artifactId={String(p.args.artifactId ?? p.args.appId)} onOpen={onOpenArtifact} />}
          {p.artifactIds.map((id) => (
            <OutputChip key={id} artifactId={id} onOpen={onOpenArtifact} />
          ))}
          {p.state === "executed" && p.tool === "publish_output" && /\/p\/[\w-]+/.test(p.display ?? "") && <PublishedLinks url={(p.display ?? "").match(/https?:\/\/\S+\/p\/[\w-]+/)?.[0] ?? ""} listId={p.args?.form?.listId} />}
          {p.state === "executed" && /#\/tasks\/\w+$/.test(p.display ?? "") && (
            <a className="btn-secondary h-8" href={(p.display ?? "").match(/#\/tasks\/\w+$/)![0]}>
              <Icon name="tasks" size={14} /> {t("prop.openTask")}
            </a>
          )}
          {p.state === "executed" && /#\/list\/\w+$/.test(p.display ?? "") && (
            <a className="btn-secondary h-8" href={(p.display ?? "").match(/#\/list\/\w+$/)![0]}>
              <Icon name="table" size={14} /> {t("prop.openList")}
            </a>
          )}
        </div>
        {error && <p className="mt-1 text-xs text-negative">{error}</p>}
        {kept.length > 0 && <p className="mt-1 text-xs text-muted">{t("prop.kept", { names: joinList(kept) })}</p>}
      </div>
    </div>
  );
}

/**
 * Everything one answer already did, as one card: a row per kind of action (three analysis runs are
 * one row «×3»), each with its result line, its links and «تراجع». The details (what was sent, the
 * output) open per row. A single action is the same card with one row.
 */
function DoneActions({ ps, onOpenArtifact }: { ps: Proposal[]; onOpenArtifact: (id: string) => void }) {
  const undo = useMutation(api.chat.undo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [kept, setKept] = useState<string[]>([]);
  if (!ps.length) return null;
  // Same tool and same state: one row, in the order they first ran.
  const rows: Proposal[][] = [];
  for (const p of ps) {
    const hit = rows.find((r) => r[0]!.tool === p.tool && r[0]!.state === p.state);
    if (hit) hit.push(p);
    else rows.push([p]);
  }
  const undoable = (p: Proposal) => (p.undoable ?? p.auto) && p.state === "executed" && p.mine !== false;
  const undoAll = async (items: Proposal[]) => {
    setBusy(true);
    setError("");
    try {
      const k: string[] = [];
      // Newest first, so a later change is taken back before the one it built on.
      for (const p of [...items].reverse()) k.push(...((await undo({ proposalId: p.id })) as { kept: string[] }).kept);
      setKept(k);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const all = ps.filter(undoable);
  const auto = ps.every((p) => p.auto);
  return (
    <div className="rounded-lg border border-line bg-surface text-sm">
      {rows.length > 1 && (
        <div className="flex items-center gap-2 border-b border-rule px-3 py-2 text-xs text-muted">
          <Icon name="check" size={14} className="text-positive" />
          <span>
            {t(auto ? "prop.assistantDid" : "prop.did", { what: tn("count.actions", ps.length) })}
            {auto && ps.some((p) => p.tool !== "notify_colleague") && ps.every((p) => p.tool !== "connect") ? ` ${t("prop.inYourSpace")}` : ""}
          </span>
          {all.length > 1 && (
            <button className="btn-ghost ms-auto h-7 px-2 text-xs" disabled={busy} onClick={() => void undoAll(all)}>
              <Icon name="undo" size={13} /> {t("prop.undoAll")}
            </button>
          )}
        </div>
      )}
      <ul className="divide-y divide-rule">
        {rows.map((items) => (
          <DoneRow key={items[0]!.id} items={items} single={rows.length === 1} busy={busy} onUndo={() => void undoAll(items.filter(undoable))} onOpenArtifact={onOpenArtifact} />
        ))}
      </ul>
      {(error || kept.length > 0) && (
        <div className="border-t border-rule px-3 py-2 text-xs">
          {error && <p className="text-negative">{error}</p>}
          {kept.length > 0 && <p className="text-muted">{t("prop.kept", { names: joinList(kept) })}</p>}
        </div>
      )}
    </div>
  );
}

function DoneRow({ items, single, busy, onUndo, onOpenArtifact }: { items: Proposal[]; single: boolean; busy: boolean; onUndo: () => void; onOpenArtifact: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const p = items[items.length - 1]!;
  const view = ACTION_VIEW[p.tool];
  const title = view?.title(p.args ?? {}) ?? toolLabel(p.tool, p.label).replace(/…$/, "");
  const ok = p.state === "executed";
  const st = proposalState(p.state, "");
  const clean = (d: string) => say(d).replace(/\s*#\/(list|tasks)\/\w+$/, "").replace(/\s*https?:\/\/\S+\/p\/[\w-]+$/, "");
  // One line under the title: what happened. Repeated runs say how many; the details hold each one.
  const line = items.length > 1 ? (p.tool === "run_analysis" ? t("prop.runsOn", { runs: tn("count.runs", items.length), files: tn("count.files", new Set(items.flatMap((x) => x.args?.fileIds ?? [])).size || 1) }) : "") : p.display ? clean(p.display) : "";
  const lists = [...new Set(items.map((x) => (x.display ?? "").match(/#\/list\/\w+$/)?.[0]).filter(Boolean))] as string[];
  const taskLinks = [...new Set(items.map((x) => (x.display ?? "").match(/#\/tasks\/\w+$/)?.[0]).filter(Boolean))] as string[];
  const outputs = [...new Set(items.flatMap((x) => x.artifactIds))];
  const canUndo = items.some((x) => (x.undoable ?? x.auto) && x.state === "executed" && x.mine !== false);
  return (
    <li>
      <div className="flex items-start gap-3 px-3 py-2.5">
        <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md ${ok ? "bg-raised text-muted" : "bg-negative-soft text-negative"}`}>
          <Icon name={view?.icon ?? "play"} size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium" dir="auto">
              {title}
            </span>
            {items.length > 1 && <span className="num rounded bg-raised px-1.5 text-xs text-muted">×{items.length}</span>}
            {!ok && <span className={`rounded px-1.5 py-0.5 text-xs ${st.tone}`}>{st.label}</span>}
            {single && ok && p.auto && <span className="meta">{t("prop.autoDone")}{p.tool === "notify_colleague" ? "" : p.tool === "connect" ? ` ${t("prop.byAdminPermission")}` : ` ${t("prop.inYourSpace")}`}</span>}
          </div>
          {line && (
            <p className="mt-0.5 text-xs text-muted" dir="auto">
              {line}
            </p>
          )}
          {(lists.length > 0 || outputs.length > 0 || taskLinks.length > 0) && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {outputs.map((id) => (
                <OutputLink key={id} artifactId={id} onOpen={onOpenArtifact} />
              ))}
              {taskLinks.map((href) => (
                <a key={href} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2 text-xs hover:bg-sunken" href={href}>
                  <Icon name="tasks" size={13} /> {t("prop.openTask")}
                </a>
              ))}
              {lists.map((href) => (
                <a key={href} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2 text-xs hover:bg-sunken" href={href}>
                  <Icon name="table" size={13} /> {t("prop.openList")}
                </a>
              ))}
            </div>
          )}
          {ok && p.tool === "publish_output" && /\/p\/[\w-]+/.test(p.display ?? "") && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <PublishedLinks url={(p.display ?? "").match(/https?:\/\/\S+\/p\/[\w-]+/)?.[0] ?? ""} listId={p.args?.form?.listId} />
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {canUndo && (
            <button className="btn-ghost h-7 px-2 text-xs" disabled={busy} onClick={onUndo} title={items.length > 1 ? t("prop.undoRowHint") : undefined}>
              <Icon name="undo" size={13} /> {t("prop.undo")}
            </button>
          )}
          <button className="btn-ghost h-7 w-7 justify-center px-0" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? t("prop.hideDetails") : t("prop.details")} title={open ? t("prop.hideDetails") : t("prop.details")}>
            <Icon name={open ? "up" : "down"} size={14} />
          </button>
        </div>
      </div>
      {open && (
        <div className="space-y-3 px-3 pb-3 ps-[3.25rem]">
          {items.map((x, i) => (
            <div key={x.id} className={items.length > 1 ? "rounded-md border border-rule p-2" : ""}>
              {items.length > 1 && <p className="text-xs font-medium text-muted num">#{i + 1}{x.display ? ` · ${clean(x.display)}` : ""}</p>}
              {proposalSummary(x)
                .filter((l) => !l.startsWith(`${t("prop.f.title")}:`) && !l.startsWith(`${t("prop.f.output")}:`))
                .map((l) => (
                  <p key={l} className="text-xs text-muted">
                    {l}
                  </p>
                ))}
              <ProposalPreview p={x} />
              <ActionArgs args={x.args} skip={view?.shown} labels={view?.labels} />
              {x.result && (
                <details className="mt-2 text-xs text-muted">
                  <summary className="cursor-pointer">{t("prop.output")}</summary>
                  <pre className="mt-1 max-h-72 overflow-auto rounded bg-raised p-2 font-mono text-[11px] leading-5" dir="ltr">
                    {x.result}
                  </pre>
                </details>
              )}
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

/** A small link to an output, for rows (the full chip is for cards). */
function OutputLink(props: { artifactId: string; onOpen: (id: string) => void }) {
  return (
    <OutputGone key={props.artifactId} fallback={<GoneChip small />}>
      <OutputLinkInner {...props} />
    </OutputGone>
  );
}

function OutputLinkInner({ artifactId, onOpen }: { artifactId: string; onOpen: (id: string) => void }) {
  const meta = useQuery(api.artifacts.versions, { artifactId: artifactId as any });
  const a = meta?.artifact;
  return (
    <button className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-line px-2 text-xs hover:bg-sunken" onClick={() => onOpen(artifactId)}>
      <Icon name="file" size={13} />
      <span className="truncate">{a?.title ?? t("prop.theOutput")}</span>
      {a && <span className="num text-faint">· {t("prop.version", { n: a.currentVersion })}</span>}
    </button>
  );
}

/** "المحادثات": every chat of mine, searchable. */
export function ChatsPage({ go }: { go: (path: string) => void }) {
  const [q, setQ] = useState("");
  const threads = useQuery(api.chat.threads, { q });
  return (
    <div className="mx-auto w-full max-w-[760px] px-4 py-6 lg:py-9">
      <div className="flex items-center gap-3">
        <h1 className="page-title">{t("nav.chats")}</h1>
        <button className="btn-primary ms-auto" onClick={() => go("/new")}>
          <Icon name="plus" /> {t("nav.newChat")}
        </button>
      </div>
      <label className="relative mt-5 block">
        <Icon name="search" className="pointer-events-none absolute start-3 top-2.5 text-muted" />
        <input className="input h-10 w-full ps-9" placeholder={t("chats.search")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("chats.searchLabel")} />
      </label>
      <p className="mt-4 text-xs text-muted num">{threads ? tn("count.chats", threads.length) : " "}</p>
      <ul className="mt-2">
        {threads === undefined && <li className="py-3 text-sm text-muted">{t("common.loading")}</li>}
        {threads?.length === 0 && <li className="rounded-lg border border-dashed border-control p-4 text-sm text-muted">{q ? t("chats.noMatch") : t("chats.none")}</li>}
        {threads?.map((t) => (
          <li key={t.threadId}>
            <a href={`#/chat/${t.threadId}`} className="flex min-h-[60px] items-center gap-3 border-b border-rule px-2 py-2 hover:bg-sunken">
              {t.pinned && <Icon name="pin" size={14} className="shrink-0 text-primary" aria-label={tr("chats.pinned")} />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]">{t.title}</span>
                <span className="block truncate text-xs text-muted">
                  {[t.spaceName, t.shared ? (t.mine ? tr("chat.shared") : tr("chat.sharedBy", { name: t.ownerName ?? tr("common.colleague") })) : null, t.taskId ? tr("chats.task") : null, t.scheduled ? tr("chat.scheduled") : null].filter(Boolean).join(" · ") || tr("chats.free")}
                </span>
              </span>
              <span className="shrink-0 text-xs text-muted num">{relTime(t.lastAt)}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function relTime(ms: number) {
  const d = Date.now() - ms;
  if (d < 60_000) return t("time.now");
  if (d < 3600_000) return t("time.minAgo", { n: Math.floor(d / 60_000) });
  if (d < 86_400_000) return t("time.hourAgo", { n: Math.floor(d / 3600_000) });
  if (d < 7 * 86_400_000) return t("time.dayAgo", { n: Math.floor(d / 86_400_000) });
  return new Date(ms).toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

export function Page({ title, sub, actions, children }: { title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 py-6 lg:px-8 lg:py-9">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="page-title">{title}</h1>
        <span className="ms-auto flex gap-2">{actions}</span>
      </div>
      {sub && <p className="mt-1 text-muted">{sub}</p>}
      <div className="mt-6">{children}</div>
    </div>
  );
}

/** A question bubble. A long paste (a document, a skill) is folded to its first lines, with «عرض الكل». */
const FOLD_CHARS = 900;
const FOLD_LINES = 14;
function UserText({ text }: { text: string }) {
  const lines = text.split("\n");
  const long = text.length > FOLD_CHARS * 1.4 || lines.length > FOLD_LINES * 1.5;
  const [open, setOpen] = useState(false);
  const shown = !long || open ? text : lines.slice(0, FOLD_LINES).join("\n").slice(0, FOLD_CHARS);
  return (
    <div className="max-w-[85%] rounded-2xl rounded-ss-md bg-raised px-4 py-2.5 text-[15px] leading-7">
      <div className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${long && !open ? "max-h-[22rem] overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]" : ""}`} dir="auto">
        {shown}
      </div>
      {long && (
        <button className="mt-1 text-xs font-medium text-primary hover:underline" onClick={() => setOpen(!open)}>
          {open ? t("chat.fold") : t("chat.showAll", { n: text.length })}
        </button>
      )}
    </div>
  );
}
