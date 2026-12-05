// A space is a project (UX redesign): the page opens on what you do with it — start a chat that
// knows the space (its instructions and files), and pick up your earlier chats in it — with the
// space's knowledge beside it (instructions, files, members) and its tasks. The secondary work of
// a space (all files, outputs, records, templates and documents, members, its audit log) sits in
// the tabs. Chats in a space are private to whoever started them.

import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "onebase/react";
import { api, badge, errorText, formatDate, formatSize, roleLabel, spaceName, uploadBytes, type SpaceInfo } from "./lib";
import { Icon } from "./icons";
import { AuditTable } from "./AuditView";
import { STATUS, TaskBoard } from "./TasksView";
import { Menu, type MenuItem, ask } from "./ui";
import { SpaceInstructions } from "./SpaceInstructions";
import { SpaceMemory } from "./MemoryView";
import { SpaceSkills } from "./SpaceSkills";
import { OutputsTab } from "./ArtifactPanel";
import { RecordsTab } from "./RecordsView";
import { DocumentsTab } from "./DocumentsView";
import { SpaceLists } from "./ListView";
import { askAboutFile, Page, relTime, startChatWith } from "./ChatView";
import { TriggersPanel } from "./TriggersView";
import { joinList, say, t, tn, tx } from "./i18n";

/** "المساحات": my personal space and the shared spaces I can read. */
export function SpacesPage({ spaces }: { spaces: SpaceInfo[] }) {
  const personal = spaces.filter((s) => s.kind === "personal");
  const shared = spaces.filter((s) => s.kind === "shared");
  const row = (s: SpaceInfo) => {
    const b = badge(s);
    return (
      <li key={s._id}>
        <a href={`#/space/${s._id}`} className="flex min-h-[64px] items-center gap-3 border-b border-rule px-2 py-3 hover:bg-sunken">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-raised text-ink">
            <Icon name={b.icon} size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-medium">{spaceName(s)}</span>
            <span className="block truncate text-xs text-muted">
              {b.label} · {roleLabel(s.myRole)}
              {s.sensitive ? ` · ${t("spaceView.sensitiveOpen")}` : ""}
            </span>
          </span>
          <Icon name="chevron" size={16} className="text-muted" />
        </a>
      </li>
    );
  };
  return (
    <Page title={t("nav.spaces")} sub={t("spaceView.listSub")}>
      <div className="max-w-[760px]">
        <ul>{personal.map(row)}</ul>
        <h2 className="mt-8 section-title">{t("spaceView.sharedSpaces")}</h2>
        <p className="text-sm text-muted num">{shared.length ? tn("spaceView.spaces", shared.length) : t("spaceView.noShared")}</p>
        <ul className="mt-2">{shared.map(row)}</ul>
      </div>
    </Page>
  );
}

type Tab = { id: string; label: string; show: boolean };

export function SpaceView({ space, spaces, tab, go }: { space: SpaceInfo; spaces: SpaceInfo[]; tab: string; go: (p: string) => void }) {
  // Tasks are for the space's named members (not "everyone" readers); the server enforces it too.
  const hasTasks = space.kind === "shared" && ["manager", "member", "reader"].includes(space.myRole);
  const shared = space.kind === "shared";
  const tabs: Tab[] = [
    // My own space has no chats of its own (they're all in «المحادثات»): its first tab is its home.
    { id: "overview", label: space.kind === "personal" ? t("spaceView.tab.home") : t("spaceView.tab.chats"), show: true },
    { id: "files", label: t("spaceView.tab.files"), show: true },
    { id: "tasks", label: t("spaceView.tab.tasks"), show: hasTasks },
    { id: "lists", label: t("spaceView.tab.lists"), show: true },
    { id: "outputs", label: t("spaceView.tab.outputs"), show: true },
    { id: "records", label: t("spaceView.tab.records"), show: shared },
    { id: "documents", label: t("spaceView.tab.documents"), show: shared },
    { id: "members", label: t("spaceView.tab.members"), show: shared },
    { id: "triggers", label: t("triggers.tab"), show: shared && space.canManage },
    { id: "audit", label: t("spaceView.tab.audit"), show: shared && space.canManage },
  ];
  const current = tabs.find((x) => x.id === tab && x.show)?.id ?? "overview";
  const b = badge(space);
  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 py-6 lg:px-8 lg:py-9">
      <header className="flex flex-wrap items-start gap-4">
        <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-xl ${space.kind === "personal" ? "bg-primary-soft text-primary" : "bg-active text-ink"}`}>
          <Icon name={space.kind === "personal" ? "user" : "folder"} size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="page-title">{spaceName(space)}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
            <span className="inline-flex items-center gap-1">
              <Icon name={b.icon} size={13} /> {b.label}
            </span>
            <span aria-hidden="true">·</span>
            <span>{roleLabel(space.myRole)}</span>
            {space.kind === "personal" && (
              <>
                <span aria-hidden="true">·</span>
                <span>{t("spaceView.onlyYou")}</span>
              </>
            )}
            {space.sensitive && <span className="badge-warning">{t("spaceView.sensitiveBadge")}</span>}
          </div>
        </div>
        {current !== "overview" && (
          <button className="btn-primary" onClick={() => startChatWith({ spaceId: space._id })}>
            <Icon name="plus" /> {space.kind === "personal" ? t("spaceView.newChat") : t("spaceView.chatInSpace")}
          </button>
        )}
      </header>
      <nav className="tabs mt-5" aria-label={t("spaceView.tabsLabel")}>
        {tabs
          .filter((x) => x.show)
          .map((x) => (
            <a
              key={x.id}
              href={`#/space/${space._id}${x.id === "overview" ? "" : "/" + x.id}`}
              className={current === x.id ? "tab-active" : "tab"}
              aria-current={current === x.id ? "page" : undefined}
            >
              {x.label}
            </a>
          ))}
      </nav>
      <div className="mt-6">
        {current === "overview" && <Overview space={space} hasTasks={hasTasks} go={go} />}
        {current === "files" && <FilesPanel space={space} spaces={spaces} />}
        {current === "lists" && <SpaceLists spaceId={space._id} go={go} />}
        {current === "outputs" && <OutputsTab space={space} spaces={spaces} />}
        {current === "records" && shared && <RecordsTab space={space} />}
        {current === "documents" && shared && <DocumentsTab space={space} />}
        {current === "members" && shared && <MembersPanel space={space} />}
        {current === "audit" && space.canManage && <AuditTable args={{ spaceId: space._id }} />}
        {current === "triggers" && shared && space.canManage && <TriggersPanel spaceId={space._id} />}
        {current === "tasks" && hasTasks && <TaskBoard space={space} />}
      </div>
    </div>
  );
}

const fileIcon = (name: string) => (/\.(csv|xlsx?|json)$/i.test(name) ? "table" : /\.(png|jpe?g|gif|webp|svg)$/i.test(name) ? "eye" : "file");
const CHATS_SHOWN = 8;

/** The project page: start or continue a chat here; the space's knowledge and tasks beside it. */
function Overview({ space, hasTasks, go }: { space: SpaceInfo; hasTasks: boolean; go: (p: string) => void }) {
  const threads = useQuery(api.chat.spaceThreads, { spaceId: space._id });
  const files = useQuery(api.files.list, { spaceId: space._id as any });
  const ingest = useQuery(api.ingest.statuses, { spaceId: space._id as any });
  const tasks = useQuery(api.tasks.board, hasTasks ? { spaceId: space._id as any } : "skip");
  const members = useQuery(api.spaces.members, space.kind === "shared" ? { spaceId: space._id as any } : "skip");
  const [allChats, setAllChats] = useState(false);
  const openTasks = (tasks ?? []).filter((x: any) => x.status !== "done");
  const ready = (files ?? []).filter((f) => (ingest?.find((x) => x.fileId === f._id)?.state ?? "ready") === "ready");
  // Quick starts from what's in the space: its newest ready files, and a whole-space summary.
  const quick = [
    ...(ready.length > 1 ? [{ label: t("spaceView.quickNew"), text: t("spaceView.quickNewPrompt") }] : []),
    ...ready
      .filter((f) => fileIcon(f.name) !== "eye")
      .slice(0, 2)
      .map((f) => (fileIcon(f.name) === "table" ? { label: t("spaceView.quickAnalyze", { name: f.name }), text: t("spaceView.quickAnalyzePrompt"), file: f } : { label: t("spaceView.quickSummarize", { name: f.name }), text: t("spaceView.quickSummarizePrompt"), file: f })),
  ];
  const shownChats = allChats ? threads : threads?.slice(0, CHATS_SHOWN);
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section className="min-w-0">
        <button
          className="group flex w-full items-center gap-3 rounded-xl border border-control bg-surface px-4 py-4 text-start shadow-[0_2px_10px_rgba(0,0,0,0.04)] transition-colors hover:border-ink"
          onClick={() => startChatWith({ spaceId: space._id })}
        >
          <Icon name="chat" size={18} className="text-muted" />
          <span className="flex-1 text-muted">{space.kind === "personal" ? t("spaceView.askPersonal") : t("spaceView.askShared")}</span>
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary text-white transition-transform group-hover:scale-105">
            <Icon name="send" size={16} />
          </span>
        </button>
        {quick.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {quick.map((q) => (
              <button
                key={q.label}
                className="flex h-8 max-w-full items-center gap-1.5 rounded-full border border-line px-3 text-sm text-muted transition-colors hover:border-control hover:text-ink"
                onClick={() =>
                  startChatWith({
                    spaceId: space._id,
                    text: q.text.trim(),
                    mentions: "file" in q && q.file ? [{ kind: "file", id: q.file._id, name: q.file.name, spaceId: space._id }] : [],
                  })
                }
              >
                <Icon name={"file" in q && q.file ? fileIcon(q.file.name) : "search"} size={13} />
                <span className="truncate">{q.label}</span>
              </button>
            ))}
          </div>
        )}

        {space.kind === "personal" && (
          <p className="mt-6 flex items-start gap-2 text-sm leading-6 text-muted">
            <Icon name="chat" size={15} className="mt-1 shrink-0" />
            <span>
              {tx("spaceView.personalNote", {
                link: (
                  <a href="#/chats" className="text-primary hover:underline">
                    {t("spaceView.chatsLink")}
                  </a>
                ),
              })}
            </span>
          </p>
        )}
        {(space.kind === "shared" || !!threads?.length) && (
        <>
        <div className="mt-8 flex items-baseline gap-2">
          <h2 className="section-title">{space.kind === "personal" ? t("spaceView.pastChats") : t("spaceView.chatsHere")}</h2>
          {threads && <span className="meta num">{threads.length}</span>}
          <span className="meta ms-auto inline-flex items-center gap-1">
            {space.kind === "shared" ? (
              <>
                <Icon name="users" size={12} /> {t("spaceView.sharedOrPrivate")}
              </>
            ) : (
              <>
                <Icon name="lock" size={12} /> {t("spaceView.notSeen")}
              </>
            )}
          </span>
        </div>
        {threads?.length === 0 && (
          <p className="mt-3 rounded-xl border border-dashed border-control p-5 text-center text-sm text-muted">
            {space.kind === "personal" ? t("spaceView.noChatsPersonal") : t("spaceView.noChatsShared")}
          </p>
        )}
        {!!threads?.length && (
          <ul className="card mt-3 divide-y divide-rule overflow-hidden">
            {shownChats!.map((th) => (
              <li key={th.threadId}>
                <a href={`#/chat/${th.threadId}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-sunken">
                  <Icon name={th.scheduled ? "clock" : th.shared ? "users" : space.kind === "shared" ? "lock" : "chat"} size={16} className="shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{th.title}</span>
                    {th.scheduled ? (
                      <span className="block text-xs text-muted">{t("spaceView.scheduled")}</span>
                    ) : space.kind === "shared" ? (
                      <span className="block text-xs text-muted">{th.shared ? (th.mine ? t("spaceView.sharedByYou") : t("spaceView.sharedBy", { name: th.ownerName ?? t("common.colleague") })) : t("spaceView.privateToYou")}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-xs text-muted num">{relTime(th.lastAt)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {threads && threads.length > CHATS_SHOWN && (
          <button className="btn-ghost mt-2 text-sm text-muted" onClick={() => setAllChats(!allChats)}>
            {allChats ? t("spaceView.less") : t("spaceView.showAll", { n: threads.length })}
          </button>
        )}
        </>
        )}
      </section>

      <aside className="space-y-4">
        {space.kind === "shared" ? (
          <Panel title={t("spaceView.instrTitle")} hint={t("spaceView.instrHint")}>
            <SpaceInstructions space={space} />
          </Panel>
        ) : null}
        {space.kind === "shared" ? (
          <>
            <Panel title={t("spaceView.skillsTitle")} hint={t("spaceView.skillsHint")}>
              <SpaceSkills spaceId={space._id} />
            </Panel>
            <Panel title={t("spaceView.memoryTitle")} hint={t("spaceView.memoryHint")}>
              <SpaceMemory spaceId={space._id} />
            </Panel>
          </>
        ) : (
          <section className="rounded-xl bg-sunken p-4 text-sm">
            <div className="flex items-center gap-2 font-medium">
              <Icon name="lock" size={15} /> {t("spaceView.personalTitle")}
            </div>
            <p className="mt-1.5 leading-6 text-muted">{t("spaceView.personalBody")}</p>
            <a href="#/memory" className="mt-2 inline-flex items-center gap-1 text-primary hover:underline">
              <Icon name="memory" size={14} /> {t("spaceView.memoryLink")}
            </a>
          </section>
        )}
        <Panel
          title={t("spaceView.tab.files")}
          count={files?.length}
          action={
            <a href={`#/space/${space._id}/files`} className="btn-ghost h-7 px-2 text-xs">
              {space.canWrite ? (
                <>
                  <Icon name="plus" size={13} /> {t("spaceView.upload")}
                </>
              ) : (
                t("spaceView.all")
              )}
            </a>
          }
        >
          {files?.length === 0 && <p className="text-sm text-muted">{space.canWrite ? t("spaceView.noFilesWrite") : t("spaceView.noFilesRead")}</p>}
          <ul className="-mx-2">
            {files?.slice(0, 6).map((f) => {
              const st = ingest?.find((x) => x.fileId === f._id);
              const pending = st && st.state !== "ready";
              return (
                <li key={f._id} className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-sunken">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-active text-muted">
                    <Icon name={fileIcon(f.name)} size={15} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm" title={f.name}>
                      {f.name}
                    </span>
                    <span className="block text-[11px] text-faint num">
                      {pending ? say(st!.label) : `${formatSize(f.size)} · ${relTime(f.updatedAt)}`}
                    </span>
                  </span>
                  {!pending && (
                    <button className="btn-ghost h-7 shrink-0 px-2 text-xs opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100" onClick={() => askAboutFile(f._id, f.name, space._id)} aria-label={t("spaceView.askAbout", { name: f.name })}>
                      <Icon name="chat" size={13} /> {t("spaceView.ask")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {files && files.length > 6 && (
            <a href={`#/space/${space._id}/files`} className="mt-2 block text-xs text-muted hover:text-ink num">
              {t("spaceView.showAll", { n: files.length })}
            </a>
          )}
        </Panel>
        {hasTasks && (
          <Panel
            title={t("spaceView.openTasks")}
            count={tasks ? openTasks.length : undefined}
            action={
              <a href={`#/space/${space._id}/tasks`} className="btn-ghost h-7 px-2 text-xs">
                {t("spaceView.board")}
              </a>
            }
          >
            {tasks && openTasks.length === 0 && <p className="text-sm text-muted">{t("spaceView.noOpenTasks")}</p>}
            <ul className="-mx-2">
              {openTasks.slice(0, 5).map((task: any) => (
                <li key={task._id}>
                  <button className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-start text-sm hover:bg-sunken" onClick={() => go(`/tasks/${task._id}`)}>
                    <span className="min-w-0 flex-1 truncate">{task.title}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${STATUS[task.status]?.tone ?? ""}`}>{STATUS[task.status]?.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {members && members.length > 0 && (
          <Panel
            title={t("spaceView.tab.members")}
            count={members.length}
            action={
              <a href={`#/space/${space._id}/members`} className="btn-ghost h-7 px-2 text-xs">
                {t("spaceView.all")}
              </a>
            }
          >
            <ul className="flex flex-wrap gap-1.5">
              {members.slice(0, 12).map((m) => (
                <li key={m.userId} className="flex items-center gap-1.5 rounded-full bg-sunken py-0.5 pe-2.5 ps-0.5 text-xs" title={roleLabel(m.role)}>
                  <span className="grid h-5 w-5 place-items-center rounded-full bg-active text-[10px]">{(m.name ?? m.email ?? t("spaceView.unknownInitial")).charAt(0)}</span>
                  {m.name ?? m.email}
                  {m.agent && <span className="text-muted">· {t("spaceView.agent")}</span>}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </aside>
    </div>
  );
}

function Panel({ title, hint, count, action, children }: { title: string; hint?: string; count?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-medium">
            {title}
            {count !== undefined && <span className="ms-1.5 text-xs font-normal text-muted num">{count}</span>}
          </h2>
          {hint && <p className="text-[11px] text-faint">{hint}</p>}
        </div>
        <span className="ms-auto">{action}</span>
      </div>
      {children}
    </section>
  );
}

function FilesPanel({ space, spaces }: { space: SpaceInfo; spaces: SpaceInfo[] }) {
  const files = useQuery(api.files.list, { spaceId: space._id as any });
  const ingest = useQuery(api.ingest.statuses, { spaceId: space._id as any });
  const generateUploadUrl = useMutation(api.files.generateUploadUrl);
  const upload = useMutation(api.files.upload);
  const uploadVersion = useMutation(api.files.uploadVersion);
  const [notice, setNotice] = useState("");
  const requestDownload = useMutation(api.files.requestDownload);
  const remove = useMutation(api.files.remove);
  const removeDuplicates = useMutation(api.files.removeDuplicates);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [transfer, setTransfer] = useState<{ fileId: string; name: string } | null>(null);
  const [openVersions, setOpenVersions] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<string | null>(null);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  };

  const download = (fileId: string, version?: number, inline = false) =>
    run("download", async () => {
      const link = await requestDownload({ fileId: fileId as any, version, inline });
      if (inline) window.open(link, "_blank", "noopener");
      else window.location.assign(link);
    });

  return (
    <div className="space-y-3">
      {space.canWrite && (
        <div className="flex items-center gap-2">
          <button className="btn-primary" disabled={!!busy} onClick={() => input.current?.click()}>
            {t("spaceView.uploadFiles")}
          </button>
          {busy && <span className="text-xs text-muted">{t("spaceView.working")}</span>}
          {(() => {
            // Copies of a file already here (same content): one button removes them, keeping the first.
            const dups = (files ?? []).filter((f: any) => f.duplicateOf).length;
            return dups > 0 ? (
              <button
                className="btn-secondary ms-auto"
                disabled={!!busy}
                onClick={() =>
                  void ask(t("spaceView.dedupeAsk", { count: tn("spaceView.dupes", dups) }), {
                    danger: true,
                    confirmLabel: t("spaceView.dedupeConfirm"),
                    detail: t("spaceView.dedupeDetail"),
                  }).then((ok) => {
                    if (ok) void run("dedupe", async () => setNotice(t("spaceView.dedupeDone", { count: tn("spaceView.dupes", await removeDuplicates({ spaceId: space._id as any })) })));
                  })
                }
              >
                {t("spaceView.dedupeButton", { n: dups })}
              </button>
            ) : null;
          })()}
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const list = [...(e.target.files ?? [])];
              e.target.value = "";
              setNotice("");
              void run("upload", async () => {
                const told: string[] = [];
                for (const file of list) {
                  const storageId = await uploadBytes(() => generateUploadUrl({}), file);
                  // Same name, maybe new content: a new version keeps one file in the list (the old one stays in its history).
                  const named = (files ?? []).find((f: any) => f.name === file.name);
                  if (named && (await ask(t("spaceView.sameNameAsk", { name: file.name }), { confirmLabel: t("spaceView.newVersion"), detail: t("spaceView.sameNameDetail") }))) {
                    const r = await uploadVersion({ fileId: named._id as any, storageId: storageId as any });
                    if (r === named.version) told.push(t("spaceView.unchanged", { name: file.name }));
                    continue;
                  }
                  const r = await upload({ storageId: storageId as any, name: file.name, spaceId: space._id as any });
                  if (r.reused) told.push(r.name === file.name ? t("spaceView.reused", { name: file.name }) : t("spaceView.reusedAs", { name: file.name, other: r.name }));
                }
                setNotice(joinList(told));
              });
            }}
          />
          <input
            ref={versionInput}
            type="file"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              const fileId = versionTarget.current;
              if (!file || !fileId) return;
              void run("version", async () => {
                const storageId = await uploadBytes(() => generateUploadUrl({}), file);
                await uploadVersion({ fileId: fileId as any, storageId: storageId as any });
              });
            }}
          />
        </div>
      )}
      {error && <p className="rounded-lg bg-negative-soft p-2 text-sm text-negative">{error}</p>}
      {notice && <p className="rounded-lg bg-sunken p-2 text-sm text-muted" role="status">{notice}.</p>}
      {/* No overflow-hidden: each row's ⋯ menu must be able to open past the card. */}
      <div className="card">
        <table className="w-full">
          <thead className="border-b border-line">
            <tr>
              <th className="th">{t("common.name")}</th>
              <th className="th hidden sm:table-cell">{t("spaceView.size")}</th>
              <th className="th hidden md:table-cell">{t("spaceView.modified")}</th>
              <th className="th w-px"></th>
            </tr>
          </thead>
          <tbody>
            {files === undefined && (
              <tr>
                <td className="td text-faint" colSpan={4}>{t("common.loading")}</td>
              </tr>
            )}
            {files?.length === 0 && (
              <tr>
                <td className="td text-faint" colSpan={4}>{t("spaceView.noFiles")}</td>
              </tr>
            )}
            {files?.map((f) => (
              <FileRow
                key={f._id}
                f={f}
                ingest={ingest?.find((x) => x.fileId === f._id)}
                space={space}
                showVersions={openVersions === f._id}
                onToggleVersions={() => setOpenVersions(openVersions === f._id ? null : f._id)}
                onDownload={(v, inline) => download(f._id, v, inline)}
                onNewVersion={() => {
                  versionTarget.current = f._id;
                  versionInput.current?.click();
                }}
                onTransfer={() => setTransfer({ fileId: f._id, name: f.name })}
                onDelete={() => {
                  void ask(t("spaceView.deleteAsk", { name: f.name }), { danger: true, confirmLabel: t("common.delete") }).then((ok) => { if (ok) void run("delete", () => remove({ fileId: f._id as any })); })
                }}
              />
            ))}
          </tbody>
        </table>
      </div>
      {transfer && <TransferDialog file={transfer} from={space} spaces={spaces} onClose={() => setTransfer(null)} />}
    </div>
  );
}

function FileRow(props: {
  f: { _id: string; name: string; size: number; version: number; updatedAt: number; uploadedByName: string | null; mime: string; duplicateOf?: string | null };
  ingest?: { state: string; label: string; error: string | null; note: string | null; ocr: boolean; steering?: string | null };
  space: SpaceInfo;
  showVersions: boolean;
  onToggleVersions: () => void;
  onDownload: (version?: number, inline?: boolean) => void;
  onNewVersion: () => void;
  onTransfer: () => void;
  onDelete: () => void;
}) {
  const { f, space } = props;
  const versions = useQuery(api.files.versions, props.showVersions ? { fileId: f._id as any } : "skip");
  const previewable = /^(image\/|application\/pdf|text\/plain)/.test(f.mime);
  const ready = props.ingest?.state === "ready";
  const icon = /\.(csv|xlsx?|json)$/i.test(f.name) ? "table" : f.mime.startsWith("image/") ? "eye" : "file";
  const items: MenuItem[] = [
    ...(previewable ? [{ label: t("spaceView.open"), icon: "eye" as const, onSelect: () => props.onDownload(undefined, true) }] : []),
    { label: t("spaceView.download"), icon: "download", onSelect: () => props.onDownload() },
    ...(f.version > 1 ? [{ label: props.showVersions ? t("spaceView.hideVersions") : t("spaceView.versionsN", { n: f.version }), icon: "clock" as const, onSelect: props.onToggleVersions }] : []),
    ...(space.canWrite ? [{ label: t("spaceView.uploadVersion"), icon: "retry" as const, onSelect: props.onNewVersion }] : []),
    { label: t("spaceView.transfer"), icon: "folder", onSelect: props.onTransfer },
    ...(space.canWrite ? (["divider", { label: t("common.delete"), icon: "x", danger: true, onSelect: props.onDelete }] as MenuItem[]) : []),
  ];
  return (
    <>
      <tr className="group border-t border-rule transition-colors first:border-t-0 hover:bg-sunken">
        <td className="td">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-active text-muted">
              <Icon name={icon} size={16} />
            </span>
            <div className="min-w-0">
              <button className="block max-w-full truncate text-start font-medium hover:underline" title={previewable ? t("spaceView.open") : t("spaceView.download")} onClick={() => props.onDownload(undefined, previewable)}>
                {f.name}
              </button>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                <IngestBadge fileId={f._id} ingest={props.ingest} canWrite={space.canWrite} />
                {f.duplicateOf && (
                  <span className="badge-warning" title={t("spaceView.dupOf", { name: f.duplicateOf })}>
                    {t("spaceView.dup")}
                  </span>
                )}
                {f.version > 1 && (
                  <button className="badge hover:bg-active" onClick={props.onToggleVersions} title={t("spaceView.versions")}>
                    {t("spaceView.versionBadge", { n: f.version })}
                  </button>
                )}
                <span className="num sm:hidden">{formatSize(f.size)}</span>
              </div>
            </div>
          </div>
        </td>
        <td className="td hidden text-sm text-muted num sm:table-cell">{formatSize(f.size)}</td>
        <td className="td hidden text-sm text-muted md:table-cell" title={formatDate(f.updatedAt)}>
          <span className="num">{relTime(f.updatedAt)}</span>
          {f.uploadedByName && <span className="block text-xs text-faint">{f.uploadedByName}</span>}
        </td>
        <td className="td">
          <div className="flex items-center justify-end gap-1">
            {ready && (
              <button className="btn-ghost h-8 px-2.5 text-sm" title={t("spaceView.askTitle")} onClick={() => askAboutFile(f._id, f.name, space._id)}>
                <Icon name="chat" size={15} /> {t("spaceView.ask")}
              </button>
            )}
            <Menu label={t("spaceView.fileOptions", { name: f.name })} items={items} />
          </div>
        </td>
      </tr>
      {props.showVersions && (
        <tr className="bg-sunken">
          <td className="td" colSpan={4}>
            <div className="space-y-1">
              {versions?.map((v) => (
                <div key={v.version} className="flex items-center gap-3 text-xs">
                  <span className="font-bold">{t("spaceView.versionRow", { n: v.version })}</span>
                  <span>{v.name}</span>
                  <span className="text-muted">{formatSize(v.size)}</span>
                  <span className="text-muted">{formatDate(v.uploadedAt)}</span>
                  <button className="text-ink hover:underline" onClick={() => props.onDownload(v.version)}>{t("spaceView.download")}</button>
                </div>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function TransferDialog({ file, from, spaces, onClose }: { file: { fileId: string; name: string }; from: SpaceInfo; spaces: SpaceInfo[]; onClose: () => void }) {
  const targets = spaces.filter((s) => s._id !== from._id && s.canWrite);
  const [to, setTo] = useState(targets[0]?._id ?? "");
  const [error, setError] = useState("");
  const move = useMutation(api.files.move);
  const copy = useMutation(api.files.copy);
  const target = targets.find((x) => x._id === to);
  const audience = !target
    ? ""
    : target.kind === "personal"
      ? t("spaceView.audMe")
      : target.everyone
        ? t("spaceView.audEveryone", { name: target.name })
        : t("spaceView.audMembers", { name: target.name });
  const act = async (fn: (args: { fileId: any; toSpaceId: any }) => Promise<unknown>) => {
    try {
      await fn({ fileId: file.fileId as any, toSpaceId: to as any });
      onClose();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div className="fixed inset-0 z-10 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div className="card w-full max-w-md space-y-3 p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="section-title">{t("spaceView.transferTitle", { name: file.name })}</h2>
        {targets.length === 0 ? (
          <p className="text-sm text-muted">{t("spaceView.noTargets")}</p>
        ) : (
          <>
            <select className="input w-full" value={to} onChange={(e) => setTo(e.target.value)}>
              {targets.map((x) => (
                <option key={x._id} value={x._id}>
                  {badge(x).icon} {x.kind === "personal" ? t("space.mine") : x.name}
                </option>
              ))}
            </select>
            <p className="rounded-lg bg-raised p-2 text-sm text-ink">{t("spaceView.audience", { who: audience })}</p>
            {from.sensitive && <p className="rounded-lg bg-warning-soft p-2 text-sm text-warning">{t("spaceView.sensitiveOut")}</p>}
          </>
        )}
        {error && <p className="text-sm text-negative">{error}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>{t("common.cancel")}</button>
          {targets.length > 0 && from.canWrite && <button className="btn-ghost" onClick={() => act(move)}>{t("spaceView.move")}</button>}
          {targets.length > 0 && <button className="btn-primary" onClick={() => act(copy)}>{t("spaceView.copy")}</button>}
        </div>
      </div>
    </div>
  );
}

function MembersPanel({ space }: { space: SpaceInfo }) {
  const members = useQuery(api.spaces.members, { spaceId: space._id as any });
  const candidates = useQuery(api.spaces.candidates, space.canManage ? { spaceId: space._id as any } : "skip");
  const add = useMutation(api.spaces.addMember);
  const setRole = useMutation(api.spaces.setMemberRole);
  const remove = useMutation(api.spaces.removeMember);
  const [pick, setPick] = useState("");
  const [role, setNewRole] = useState<"member" | "reader" | "manager">("member");
  const [error, setError] = useState("");
  // A member agent («وكيل», plans/21) is a member or a reader, never the space's manager.
  const pickedAgent = !!candidates?.find((c) => c.userId === pick)?.agent;
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div className="space-y-3">
      {space.everyone && <p className="text-sm text-muted">{t("spaceView.everyoneNote")}</p>}
      {space.canManage && (
        <div className="card flex flex-wrap items-center gap-2 p-3">
          <select className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">{t("spaceView.pickEmployee")}</option>
            {candidates?.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.agent ? t("spaceView.agentOption", { name: c.name ?? "" }) : (c.name ?? c.email)}
              </option>
            ))}
          </select>
          <select className="input" value={role} onChange={(e) => setNewRole(e.target.value as any)}>
            <option value="member">{t("spaceView.memberLong")}</option>
            <option value="reader">{t("role.reader")}</option>
            {!pickedAgent && <option value="manager">{t("role.manager")}</option>}
          </select>
          <button className="btn-primary" disabled={!pick || (pickedAgent && role === "manager")} onClick={() => run(async () => { await add({ spaceId: space._id as any, userId: pick as any, role }); setPick(""); })}>
            {t("common.add")}
          </button>
        </div>
      )}
      {error && <p className="rounded-lg bg-negative-soft p-2 text-sm text-negative">{error}</p>}
      <div className="card divide-y divide-rule">
        {members?.map((m) => (
          <div key={m.userId} className="flex items-center gap-3 p-3 text-sm">
            <div className="flex-1">
              <div className="font-bold">
                {m.name ?? m.email} {m.agent && <span className="badge-primary font-normal" title={t("spaceView.agentTitle")}>{t("spaceView.agent")}</span>}
              </div>
              {m.email && <div className="text-xs text-muted" dir="ltr">{m.email}</div>}
            </div>
            {space.canManage ? (
              <>
                <select className="input" value={m.role} onChange={(e) => run(() => setRole({ spaceId: space._id as any, userId: m.userId as any, role: e.target.value as any }))}>
                  {!m.agent && <option value="manager">{t("role.manager")}</option>}
                  <option value="member">{t("role.member")}</option>
                  <option value="reader">{t("role.reader")}</option>
                </select>
                <button className="btn-danger" onClick={() => void ask(t("spaceView.removeAsk", { name: m.name ?? m.email ?? "" }), { danger: true, confirmLabel: t("common.remove") }).then((ok) => { if (ok) void run(() => remove({ spaceId: space._id as any, userId: m.userId as any })); })}>
                  {t("common.remove")}
                </button>
              </>
            ) : (
              <span className="text-xs text-muted">{roleLabel(m.role)}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Ingest state for the AI index: قيد المعالجة · جاهز · فشل (with the reason and a retry), and an OCR mark. */
function IngestBadge({ fileId, ingest, canWrite }: { fileId: string; ingest?: { state: string; label: string; error: string | null; note: string | null; ocr: boolean; steering?: string | null }; canWrite: boolean }) {
  const retry = useMutation(api.ingest.retry);
  if (!ingest) return null;
  const color =
    ingest.state === "ready" ? "bg-positive-soft text-positive" : ingest.state === "failed" ? "bg-negative-soft text-negative" : ingest.state === "skipped" ? "bg-raised text-muted" : "bg-raised text-ink";
  return (
    <span className="inline-flex items-center gap-1 align-middle text-[11px] font-normal">
      {/* "Ready" is the normal state: only the other states are worth a badge. */}
      {ingest.state !== "ready" && (
        <span className={`rounded px-1.5 ${color}`} title={ingest.error ?? ingest.note ?? ""}>
          {say(ingest.label)}
        </span>
      )}
      {ingest.ocr && <span className="rounded bg-warning-soft px-1.5 text-warning" title={t("spaceView.ocrTitle")}>OCR</span>}
      {ingest.steering && (
        <span className="rounded bg-warning-soft px-1.5 text-warning" title={t("spaceView.steeringTitle", { text: ingest.steering })}>
          {t("spaceView.steering")}
        </span>
      )}
      {ingest.state === "failed" && ingest.error && <span className="text-negative">{say(ingest.error)}</span>}
      {ingest.state === "failed" && canWrite && (
        <button className="text-ink hover:underline" onClick={() => void retry({ fileId: fileId as any })}>
          {t("spaceView.retry")}
        </button>
      )}
    </span>
  );
}
