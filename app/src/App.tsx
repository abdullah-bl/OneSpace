// The shell (UX redesign, app/UX.md): a Claude-like sidebar — "محادثة جديدة", then المحادثات,
// المساحات, المهام and الإشارات, the recent chats — and a user menu at the bottom holding what is
// rarely used (بياناتي, التحليل, and for admins/managers الإدارة, الوكلاء, سجل التدقيق).
// Routes live in the URL hash so back/forward and links work: #/new, #/chat/<id>, #/chats,
// #/spaces, #/space/<id>[/<tab>|/new], #/tasks[/<taskId>], #/schedules, #/mentions, #/me, …

import { ConnectedAccountsView, ConnectFinish } from "./ConnectedAccounts";
import { Component, useEffect, useState, type ReactNode } from "react";
import { useAction, useAuthActions, useMutation, useOnebaseAuth, useQuery } from "onebase/react";
import { api, errorText, spaceName, useSignInMethods, type SpaceInfo } from "./lib";
import { clearPickedLang, getLang, pickedLang, pickLangBeforeSignIn, setLang, t, t as tr, type Key, type Lang, say } from "./i18n";
import { Icon, Mark, type IconName } from "./icons";
import { ChatScreen, ChatsPage, relTime, startChatWith } from "./ChatView";
import { ListPage, ListsPage } from "./ListView";
import { OpenPublication, PublishedPage } from "./PublishView";
import { SkillsView } from "./SkillsView";
import { MemoryView } from "./MemoryView";
import { SpaceView, SpacesPage } from "./SpaceView";
import { TasksPage } from "./TasksView";
import { MentionsPage } from "./MentionsView";
import { AgentPage, WaitingPage } from "./AgentMemberView";
import { NotificationBell } from "./NotificationBell";
import { AdminConsole } from "./AdminConsole";
import { CommandPalette, useCommandPalette } from "./CommandPalette";
import { HelpView } from "./HelpView";
import { WorksView } from "./WorksView";
import { MyRecordsView } from "./MyRecordsView";
import { ConfirmHost, tell } from "./ui";
import { hasUnsaved, leaveUnsaved } from "./unsaved";

export function App() {
  const { isLoading, isAuthenticated, error } = useOnebaseAuth() as { isLoading: boolean; isAuthenticated: boolean; error?: string | null };
  if (isLoading) return <Centered>{t("common.loading")}</Centered>;
  return (
    <>
      {isAuthenticated ? <Gate /> : <Login ssoError={error ? t("auth.ssoFailed") : ""} />}
      <ConfirmHost />
    </>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 text-muted">{children}</div>;
}

function Login({ ssoError }: { ssoError: string }) {
  const { signIn } = useAuthActions();
  const methods = useSignInMethods();
  const [flow, setFlow] = useState<"signIn" | "signUp">("signIn");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!methods) return <Centered>{t("common.loading")}</Centered>;
  const header = (
    <>
      <div className="flex items-center gap-2">
        <Mark size={28} />
        <h1 className="page-title">{t("app.name")}</h1>
        <LangSwitch />
      </div>
      <p className="text-sm text-muted">{flow === "signIn" ? t("auth.tagline") : t("auth.signUpTagline")}</p>
    </>
  );
  const sso = methods.sso && flow === "signIn" && (
    <button
      type="button"
      className={methods.password ? "btn-secondary w-full" : "btn-primary w-full"}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        setError("");
        try {
          await signIn(methods.sso!.id); // the browser goes to the directory and comes back signed in
        } catch (err) {
          setError(errorText(err));
          setBusy(false);
        }
      }}
    >
      <Icon name="shield" size={16} /> {methods.sso.name}
    </button>
  );
  if (!methods.password) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <div className="card w-full max-w-sm space-y-4 p-6">
          {header}
          {sso}
          {(error || ssoError) && <p className="text-sm text-negative">{error || ssoError}</p>}
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-full items-center justify-center p-4">
      <form
        className="card w-full max-w-sm space-y-4 p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setBusy(true);
          setError("");
          try {
            await signIn("password", { flow, email: form.get("email"), password: form.get("password"), ...(flow === "signUp" ? { name: form.get("name") } : {}) });
          } catch (err) {
            setError(flow === "signIn" ? t("auth.wrong") : errorText(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {header}
        {sso && (
          <>
            {sso}
            <p className="flex items-center gap-3 text-xs text-faint before:h-px before:flex-1 before:bg-rule after:h-px after:flex-1 after:bg-rule">{t("auth.orEmail")}</p>
          </>
        )}
        {flow === "signUp" && (
          <label className="block space-y-1 text-sm">
            <span>{t("auth.name")}</span>
            <input className="input w-full" name="name" required />
          </label>
        )}
        <label className="block space-y-1 text-sm">
          <span>{t("auth.email")}</span>
          <input className="input w-full" name="email" type="email" dir="ltr" required />
        </label>
        <label className="block space-y-1 text-sm">
          <span>{t("auth.password")}</span>
          <input className="input w-full" name="password" type="password" dir="ltr" minLength={8} required />
        </label>
        {(error || ssoError) && <p className="text-sm text-negative">{error || ssoError}</p>}
        <button className="btn-primary w-full" disabled={busy}>
          {flow === "signIn" ? t("auth.signIn") : t("auth.createAccount")}
        </button>
        {methods.signUp ? (
          <button type="button" className="btn-ghost w-full" onClick={() => setFlow(flow === "signIn" ? "signUp" : "signIn")}>
            {flow === "signIn" ? t("auth.toSignUp") : t("auth.toSignIn")}
          </button>
        ) : (
          <p className="text-center text-xs text-muted">{t("auth.noAccount")}</p>
        )}
      </form>
    </div>
  );
}

/** The sign-in screen's language switch: the other language, named in itself. */
function LangSwitch() {
  const other: Lang = getLang() === "ar" ? "en" : "ar";
  return (
    <button type="button" className="btn-ghost ms-auto h-8 px-2 text-xs" lang={other} onClick={() => pickLangBeforeSignIn(other)}>
      <Icon name="globe" size={14} /> {other === "en" ? "English" : "العربية"}
    </button>
  );
}

function Gate() {
  const me = useQuery(api.account.me);
  const { signOut } = useAuthActions();
  const saveLang = useMutation(api.account.setLanguage);
  // The page follows the account's language. A language picked on the sign-in screen becomes the
  // account's own when it has none yet.
  useEffect(() => {
    if (!me) return;
    const picked = pickedLang();
    if (picked && !me.langChosen) return void saveLang({ lang: picked }).catch(() => {});
    clearPickedLang();
    setLang(me.lang);
  }, [me?.lang, me?.langChosen]);
  if (me === undefined) return <Centered>{t("common.loading")}</Centered>;
  if (me === null) return <Centered>{t("auth.sessionEnded")}</Centered>;
  if (me.status !== "active" || !me.workspaceRole) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <div className="card max-w-md space-y-3 p-6">
          <h1 className="page-title">{me.status === "disabled" ? t("auth.disabledTitle") : t("auth.pendingTitle")}</h1>
          <p className="text-sm text-muted">
            {me.status === "disabled" ? t("auth.disabledBody") : t("auth.pendingBody")}
          </p>
          <p className="text-xs text-muted" dir="ltr">
            {me.email}
          </p>
          <button className="btn-secondary" onClick={() => void signOut()}>
            {t("auth.signOut")}
          </button>
        </div>
      </div>
    );
  }
  if (me.mustChangePassword) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-4">
        <ChangePassword required />
        <button className="btn-ghost text-sm" onClick={() => void signOut()}>
          {t("auth.signOut")}
        </button>
      </div>
    );
  }
  return <Shell me={me} />;
}

// ---------------------------------------------------------------- routing

function readHash(): string[] {
  const h = window.location.hash.replace(/^#\/?/, "");
  return h ? h.split("/").map(decodeURIComponent) : [];
}

function useRoute(): [string[], (path: string) => void] {
  const [parts, setParts] = useState(readHash);
  useEffect(() => {
    // Old links: /chat?taskId=… ("اعمل عليها مع الوكيل" from Phase 6).
    const taskId = new URLSearchParams(window.location.search).get("taskId");
    if (taskId) {
      window.history.replaceState(null, "", `/#/task-chat/${encodeURIComponent(taskId)}`);
      setParts(readHash());
    }
    let at = window.location.hash;
    let allowed: string | null = null; // the one move the person said yes to
    const on = () => {
      const next = window.location.hash;
      if (next === at) return;
      if (hasUnsaved() && next !== allowed) {
        // Back where the draft is, until the person says to leave it.
        window.history.replaceState(null, "", at || "#/");
        void leaveUnsaved().then((ok) => {
          if (!ok) return;
          allowed = next;
          window.location.hash = next;
        });
        return;
      }
      at = next;
      allowed = null;
      setParts(readHash());
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [parts, (path: string) => (window.location.hash = "#" + path)];
}

type Me = { name: string | null; email: string | null; workspaceRole: string | null; workspaceName: string | null; lang: Lang };

function Shell({ me }: { me: Me }) {
  const spaces = useQuery(api.spaces.mine);
  const [route, go] = useRoute();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useCommandPalette();
  const isAdmin = me.workspaceRole === "admin";
  const managesAny = !!spaces?.some((s) => s.kind === "shared" && s.canManage);

  // TasksView's "اعمل عليها مع الوكيل" dispatches this event.
  useEffect(() => {
    const onTask = (e: Event) => go(`/task-chat/${(e as CustomEvent<string>).detail}`);
    window.addEventListener("onespace:task-chat", onTask);
    return () => window.removeEventListener("onespace:task-chat", onTask);
  }, []);
  useEffect(() => setMenuOpen(false), [route.join("/")]);

  const [head, a, b] = route;
  const section = head === "chat" || head === "new" || !head ? "chat" : head === "space" ? "spaces" : head;
  const sidebar = <Sidebar me={me} spaces={spaces ?? []} route={route} section={section} go={go} isAdmin={isAdmin} managesAny={managesAny} />;

  let screen: ReactNode;
  if (!spaces) screen = <Centered>{t("common.loading")}</Centered>;
  else if (!head || head === "new") screen = <ChatScreen key={`new-${route.join("/")}`} threadId={null} spaces={spaces} go={go} />;
  else if (head === "chat" && a) screen = <ChatScreen key={a} threadId={a} spaces={spaces} go={go} />;
  else if (head === "task-chat" && a) screen = <TaskChat taskId={a} go={go} />;
  else if (head === "chats") screen = <ChatsPage go={go} />;
  else if (head === "spaces") screen = <SpacesPage spaces={spaces} />;
  else if (head === "space" && a) {
    const space = spaces.find((s) => s._id === a);
    if (!space) screen = <NotAvailable />;
    // My own space has no chats of its own: a new chat there is the general chat with «مساحتي» mentioned.
    else if (b === "new") screen = space.kind === "personal" ? <ChatScreen key={`new-space-${a}`} threadId={null} mentionSpace={space} spaces={spaces} go={go} /> : <ChatScreen key={`new-space-${a}`} threadId={null} spaceId={a} spaces={spaces} go={go} />;
    else screen = <SpaceView key={a} space={space} spaces={spaces} tab={b ?? "overview"} go={go} />;
  } else if (head === "tasks") screen = <TasksPage tab="mine" taskId={a ?? null} go={go} spaces={spaces} />;
  else if (head === "schedules") screen = <TasksPage tab="scheduled" taskId={null} go={go} spaces={spaces} />;
  else if (head === "mentions") screen = <MentionsPage go={go} />;
  else if (head === "waiting") screen = <WaitingPage go={go} />;
  else if (head === "agent" && a) screen = <AgentPage key={a} agentId={a} go={go} />;
  else if (head === "me") screen = <Wide><MyRecordsView /></Wide>;
  else if (head === "memory") screen = <Wide><MemoryView /></Wide>;
  else if (head === "accounts") screen = <Wide><ConnectedAccountsView /></Wide>;
  else if (head === "connected" && a && b) screen = <ConnectFinish key={a} state={a} code={b} go={go} />;
  else if (head === "lists") screen = <ListsPage spaces={spaces} go={go} />;
  else if (head === "published") screen = <PublishedPage />;
  else if (head === "open" && a) screen = <OpenPublication key={a + (b ?? "")} slug={a} preview={b === "preview"} />;
  else if (head === "list" && a) screen = <ListPage key={a} listId={a} go={go} />;
  else if (head === "skills")
    screen = (
      <SkillsView
        onTry={(s) => {
          startChatWith({ text: `/${s.name} `, skill: s });
          go("/new");
        }}
      />
    );
  else if (head === "works" || head === "analysis") screen = <Wide><WorksView spaces={spaces} /></Wide>;
  else if (head === "help") screen = <Wide><HelpView article={a ?? null} isAdmin={isAdmin} /></Wide>;
  else if (head === "admin" && (isAdmin || managesAny)) screen = <AdminConsole page={a ?? (isAdmin ? "overview" : "audit")} isAdmin={isAdmin} spaces={spaces} go={go} />;
  // Old addresses of the admin pages, before «إدارة المنصة» grouped them.
  else if ((head === "agents" || head === "levels") && isAdmin) screen = <AdminConsole page={head} isAdmin={isAdmin} spaces={spaces} go={go} />;
  else if (head === "audit" && (isAdmin || managesAny)) screen = <AdminConsole page="audit" isAdmin={isAdmin} spaces={spaces} go={go} />;
  else screen = <NotAvailable />;

  return (
    <div className="flex h-full flex-col lg:flex-row">
      {/* Phone and tablet: a 48px bar; the sidebar opens as a full-screen sheet. */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-ground px-2 lg:hidden">
        <button className="btn-ghost w-10 px-0" aria-label={t("nav.menu")} onClick={() => setMenuOpen(true)}>
          <Icon name="menu" size={20} />
        </button>
        <a href="#/" className="flex items-center gap-2 font-medium">
          <Mark size={22} /> {t("app.name")}
        </a>
        <span className="ms-auto" />
        <button className="btn-ghost w-10 px-0" aria-label={t("nav.search")} onClick={() => setSearchOpen(true)}>
          <Icon name="search" size={20} />
        </button>
        <NotificationBell go={go} />
        <button className="btn-ghost w-10 px-0" aria-label={t("nav.newChat")} onClick={() => go("/new")}>
          <Icon name="plus" size={20} />
        </button>
      </div>
      {menuOpen && (
        <div className="fixed inset-0 z-40 flex bg-ground lg:hidden">
          <div className="flex w-full flex-col">{sidebar}</div>
          <button className="btn-ghost absolute end-2 top-2 w-10 px-0" aria-label={t("nav.closeMenu")} onClick={() => setMenuOpen(false)}>
            <Icon name="x" size={20} />
          </button>
        </div>
      )}
      <aside className="hidden w-[264px] shrink-0 flex-col border-e border-line lg:flex">{sidebar}</aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-surface">
        <ErrorBoundary key={route.join("/")}>{screen}</ErrorBoundary>
      </main>
      {searchOpen && <CommandPalette onClose={() => setSearchOpen(false)} go={go} isAdmin={isAdmin} />}
    </div>
  );
}

function Wide({ children }: { children: ReactNode }) {
  return <div className="mx-auto w-full max-w-[1100px] px-4 py-6 lg:px-8 lg:py-9">{children}</div>;
}

function NotAvailable() {
  return (
    <Wide>
      <h1 className="page-title">{t("common.notAvailable")}</h1>
      <p className="mt-2 text-muted">{t("common.notAvailableBody")}</p>
      <a className="btn-secondary mt-4" href="#/">
        {t("nav.newChat")}
      </a>
    </Wide>
  );
}

/** "اعمل عليها مع الوكيل": opens (or creates) my thread for the task, then shows it. */
function TaskChat({ taskId, go }: { taskId: string; go: (p: string) => void }) {
  const open = useMutation(api.chat.openTaskThread);
  const [error, setError] = useState("");
  useEffect(() => {
    open({ taskId })
      .then((id) => window.location.replace(`#/chat/${id as string}`))
      .catch((err) => setError(errorText(err)));
  }, [taskId]);
  return error ? (
    <Wide>
      <p className="text-negative">{error}</p>
      <button className="btn-secondary mt-3" onClick={() => go("/tasks")}>
        {t("nav.tasks")}
      </button>
    </Wide>
  ) : (
    <Centered>{t("chat.openingTask")}</Centered>
  );
}

// ---------------------------------------------------------------- sidebar

function Sidebar(props: { me: Me; spaces: SpaceInfo[]; route: string[]; section: string; go: (p: string) => void; isAdmin: boolean; managesAny: boolean }) {
  const { me, route, section, go } = props;
  const threads = useQuery(api.chat.threads, {});
  const mentionsUnread = useQuery(api.mentions.unreadCount) ?? 0;
  const myTasks = useQuery(api.tasks.mine);
  const openTasks = (myTasks ?? []).filter((t) => t.status !== "done").length;
  const waiting = useQuery(api.agentMembers.waiting)?.length ?? 0;
  const current = route[0] === "chat" ? route[1] : null;
  const pinned = (threads ?? []).filter((t) => t.pinned);
  const recent = (threads ?? []).filter((t) => !t.pinned);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 px-4">
        <Mark size={24} />
        <span className="min-w-0">
          <span className="block text-[15px] font-medium leading-5">{t("app.name")}</span>
          <span className="block truncate text-xs text-muted">{me.workspaceName}</span>
        </span>
        <span className="ms-auto hidden lg:block">
          <NotificationBell go={go} />
        </span>
      </div>
      <div className="px-3">
        <button className="btn-primary h-10 w-full justify-start gap-2 px-3" onClick={() => go("/new")}>
          <Icon name="plus" size={18} /> {t("nav.newChat")}
        </button>
        <button className="mt-2 flex h-9 w-full items-center gap-2 rounded-md border border-line px-3 text-sm text-muted hover:border-control hover:text-ink" onClick={() => window.dispatchEvent(new Event("onespace:search"))}>
          <Icon name="search" size={16} /> {t("nav.search")}
          <kbd className="ms-auto rounded border border-line px-1.5 text-[11px]">Ctrl K</kbd>
        </button>
      </div>
      <nav className="mt-3 space-y-0.5 px-3" aria-label={t("nav.label")}>
        <NavLink href="#/chats" icon="chat" on={section === "chats"}>
          {t("nav.chats")}
        </NavLink>
        <NavLink href="#/works" icon="file" on={section === "works" || section === "analysis"}>
          {t("nav.works")}
        </NavLink>
        <NavLink href="#/spaces" icon="folder" on={section === "spaces"}>
          {t("nav.spaces")}
        </NavLink>
        <NavLink href="#/tasks" icon="tasks" on={section === "tasks" || section === "schedules"} count={openTasks}>
          {t("nav.tasks")}
        </NavLink>
        <NavLink href="#/lists" icon="table" on={section === "lists" || section === "list"}>
          {t("nav.lists")}
        </NavLink>
        <NavLink href="#/mentions" icon="at" on={section === "mentions"} count={mentionsUnread}>
          {t("nav.mentions")}
        </NavLink>
        {waiting > 0 && (
          <NavLink href="#/waiting" icon="clock" on={section === "waiting"} count={waiting}>
            {t("nav.waiting")}
          </NavLink>
        )}
        {props.isAdmin && (
          <NavLink href="#/admin" icon="gear" on={section === "admin" || section === "agents" || section === "levels" || section === "audit"}>
            {t("nav.admin")}
          </NavLink>
        )}
      </nav>
      <div className="mt-5 flex min-h-0 flex-1 flex-col">
        {pinned.length > 0 && (
          <>
            <div className="px-6 pb-1 text-xs text-muted">{t("nav.pinned")}</div>
            <ul className="shrink-0 px-3 pb-3">
              {pinned.map((t) => (
                <ThreadLink key={t.threadId} t={t} current={current} />
              ))}
            </ul>
          </>
        )}
        <div className="flex items-center px-6 pb-1 text-xs text-muted">
          {t("nav.recent")}
          {recent.length > 12 && (
            <a href="#/chats" className="ms-auto hover:text-ink">
              {t("nav.seeAll")}
            </a>
          )}
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {threads && recent.length === 0 && <li className="px-3 py-2 text-xs text-muted">{t("nav.noChats")}</li>}
          {recent.slice(0, 30).map((t) => (
            <ThreadLink key={t.threadId} t={t} current={current} />
          ))}
        </ul>
      </div>
      <UserMenu {...props} />
    </div>
  );
}

/** A chat in the sidebar; hovering shows a pin button (pinned chats stay at the top). */
function ThreadLink({ t, current }: { t: { threadId: string; title: string; spaceName: string | null; lastAt: number; pinned: boolean; shared?: boolean; mine?: boolean; ownerName?: string | null }; current: string | null }) {
  const setPinned = useMutation(api.chat.setPinned);
  return (
    <li className="group relative">
      <a
        href={`#/chat/${t.threadId}`}
        className={`flex h-8 items-center gap-2 rounded-md pe-8 ps-3 text-sm ${current === t.threadId ? "bg-active text-ink" : "text-ink hover:bg-active"}`}
        title={`${t.title}${t.spaceName ? ` · ${say(t.spaceName)}` : ""}${t.shared ? ` · ${t.mine === false ? tr("chat.sharedBy", { name: t.ownerName ?? tr("common.colleague") }) : tr("chat.shared")}` : ""} · ${relTime(t.lastAt)}`}
      >
        {t.shared && <Icon name="users" size={13} className="shrink-0 text-faint" aria-label={tr("chat.shared")} />}
        <span className="truncate">{t.title}</span>
      </a>
      {t.mine !== false && (
      <button
        className={`absolute end-1 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded text-muted hover:bg-surface hover:text-ink opacity-0 focus:opacity-100 group-hover:opacity-100`}
        aria-label={t.pinned ? tr("nav.unpinThread", { title: t.title }) : tr("nav.pinThread", { title: t.title })}
        title={t.pinned ? tr("chat.unpin") : tr("chat.pin")}
        onClick={() => void setPinned({ threadId: t.threadId, pinned: !t.pinned }).catch((e) => void tell(errorText(e)))}
      >
        <Icon name={t.pinned ? "x" : "pin"} size={14} />
      </button>
      )}
    </li>
  );
}

function NavLink({ href, icon, on, count, children }: { href: string; icon: IconName; on: boolean; count?: number; children: ReactNode }) {
  return (
    <a href={href} className={`flex h-9 items-center gap-2.5 rounded-md px-3 text-sm ${on ? "bg-active font-medium text-ink" : "text-ink hover:bg-active"}`} aria-current={on ? "page" : undefined}>
      <Icon name={icon} size={16} />
      {children}
      {!!count && <span className="ms-auto text-xs text-muted num">{count}</span>}
    </a>
  );
}

function UserMenu({ me, isAdmin, managesAny, go }: { me: Me; isAdmin: boolean; managesAny: boolean; go: (p: string) => void }) {
  const { signOut } = useAuthActions();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const methods = useSignInMethods();
  const level = useQuery(api.levels.mine);
  const item = (label: string, path: string) => (
    <button
      key={path}
      className="block w-full rounded-md px-3 py-2 text-start text-sm hover:bg-active"
      onClick={() => {
        setOpen(false);
        go(path);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="relative shrink-0 border-t border-line p-3">
      {open && (
        <div className="absolute inset-x-3 bottom-full z-20 mb-1 rounded-lg border border-line bg-surface p-1 shadow-[0_8px_24px_rgba(0,0,0,0.08)]" role="menu">
          {level?.configured && (
            <div className="mb-1 rounded-md bg-sunken px-3 py-2 text-xs text-muted">
              {t("menu.level")} <span className="font-medium text-ink">{level.name}</span>
              {level.dailyQuestions > 0 && <span className="num"> · {t("menu.questionsLeft", { left: Math.max(0, level.dailyQuestions - level.usedToday), total: level.dailyQuestions })}</span>}
            </div>
          )}
          {item(t("menu.memory"), "/memory")}
          {item(t("menu.skills"), "/skills")}
          {item(t("menu.published"), "/published")}
          {item(t("menu.myData"), "/me")}
          {item(t("menu.accounts"), "/accounts")}
          {item(t("menu.scheduled"), "/schedules")}
          {item(t("menu.help"), "/help")}
          {(isAdmin || managesAny) && <div className="my-1 border-t border-rule" />}
          {isAdmin && item(t("nav.admin"), "/admin")}
          {!isAdmin && managesAny && item(t("menu.audit"), "/admin/audit")}
          <div className="my-1 border-t border-rule" />
          <LanguagePicker current={me.lang} />
          {methods?.password && (
            <button
              className="block w-full rounded-md px-3 py-2 text-start text-sm hover:bg-active"
              onClick={() => {
                setOpen(false);
                setChanging(true);
              }}
            >
              {t("menu.changePassword")}
            </button>
          )}
          <button className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-start text-sm hover:bg-active" onClick={() => void signOut()}>
            <Icon name="logout" size={16} /> {t("auth.signOut")}
          </button>
        </div>
      )}
      <button className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-active" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-active text-sm font-medium">{(me.name ?? me.email ?? "?").trim().charAt(0)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{me.name ?? me.email}</span>
          <span className="block truncate text-xs text-muted">{t(ROLE_KEY[me.workspaceRole ?? ""] ?? "role.employee")}</span>
        </span>
        <Icon name="up" size={14} className="text-muted" />
      </button>
      {changing && (
        <div className="fixed inset-0 z-[100] grid place-items-center bg-black/30 p-4 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && setChanging(false)}>
          <ChangePassword onDone={() => setChanging(false)} onCancel={() => setChanging(false)} />
        </div>
      )}
    </div>
  );
}

const ROLE_KEY: Record<string, Key> = { admin: "role.admin", member: "role.member" };

/** «اللغة» in the user menu: the person's own screen language, kept on their account. */
function LanguagePicker({ current }: { current: Lang }) {
  const save = useMutation(api.account.setLanguage);
  const choose = (lang: Lang) => {
    if (lang === current) return;
    void save({ lang })
      .then(() => setLang(lang))
      .catch((e) => void tell(errorText(e)));
  };
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 text-sm" role="group" aria-label={t("menu.language")}>
      <Icon name="globe" size={16} className="text-muted" />
      <span className="flex-1">{t("menu.language")}</span>
      <span className="inline-flex rounded-md border border-line p-0.5 text-xs">
        {(["ar", "en"] as const).map((l) => (
          <button key={l} lang={l} className={`h-6 rounded px-2 ${l === current ? "bg-active text-ink" : "text-muted hover:text-ink"}`} aria-pressed={l === current} onClick={() => choose(l)}>
            {l === "ar" ? "العربية" : "English"}
          </button>
        ))}
      </span>
    </div>
  );
}

/**
 * The signed-in user's own password: the current one, then the new one twice. Shown from the user
 * menu, and on its own after an admin gave a temporary password (`required`).
 */
function ChangePassword({ required = false, onDone, onCancel }: { required?: boolean; onDone?: () => void; onCancel?: () => void }) {
  const change = useAction(api.passwords.change);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      role="dialog"
      aria-modal={!required}
      aria-labelledby="pw-title"
      className="card w-full max-w-sm space-y-4 p-6"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const next = String(form.get("next") ?? "");
        if (next !== String(form.get("again") ?? "")) return setError(t("pw.mismatch"));
        setBusy(true);
        setError("");
        try {
          await change({ current: String(form.get("current") ?? ""), next });
          if (!required) void tell(t("pw.changedTitle"), t("pw.changedBody"));
          onDone?.();
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h1 id="pw-title" className="page-title">
        {required ? t("pw.chooseNew") : t("menu.changePassword")}
      </h1>
      {required && <p className="text-sm text-muted">{t("pw.tempNote")}</p>}
      <label className="block space-y-1 text-sm">
        <span>{required ? t("pw.temp") : t("pw.current")}</span>
        <input className="input w-full" name="current" type="password" dir="ltr" autoComplete="current-password" required autoFocus />
      </label>
      <label className="block space-y-1 text-sm">
        <span>{t("pw.new")}</span>
        <input className="input w-full" name="next" type="password" dir="ltr" autoComplete="new-password" minLength={8} required />
        <span className="block text-xs text-muted">{t("pw.min", { n: 8 })}</span>
      </label>
      <label className="block space-y-1 text-sm">
        <span>{t("pw.again")}</span>
        <input className="input w-full" name="again" type="password" dir="ltr" autoComplete="new-password" minLength={8} required />
      </label>
      {error && <p className="text-sm text-negative">{error}</p>}
      <div className="flex gap-2">
        <button className="btn-primary flex-1" disabled={busy}>
          {busy ? t("common.saving") : t("common.save")}
        </button>
        {onCancel && (
          <button type="button" className="btn-ghost" onClick={onCancel}>
            {t("common.cancel")}
          </button>
        )}
      </div>
    </form>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  render() {
    if (this.state.error)
      return (
        <div className="mx-auto max-w-[760px] p-6">
          <p className="rounded-md bg-negative-soft p-3 text-sm text-negative">{errorText(this.state.error)}</p>
        </div>
      );
    return this.props.children;
  }
}

export { spaceName };
