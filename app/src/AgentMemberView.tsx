// plans/21 (the agent is a member): «بانتظارك», the writes member agents asked for that wait for
// me (I'm the agent's responsible person or the target space's manager), and the agent's page:
// its spaces and role, who is responsible, its tasks, what it did, and the stop switch.

import { useState } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText } from "./lib";
import { Icon } from "./icons";
import { Page, relTime } from "./ChatView";
import { ask } from "./ui";
import { say, t, tn, toolLabel, tx, type Key } from "./i18n";
import { renderAnswer } from "./markdown";
import { DelegationSection } from "./DelegationSection";
import { WaitMark } from "./TasksView";

const ROLE: Record<string, Key> = { manager: "agentMember.role.manager", member: "agentMember.role.member", reader: "agentMember.role.reader" };
const STATUS: Record<string, Key> = { new: "agentMember.status.todo", inProgress: "agentMember.status.doing", review: "agentMember.status.review", done: "agentMember.status.done" };

function left(ms: number) {
  const h = Math.max(0, Math.round((ms - Date.now()) / 3_600_000));
  return h < 1 ? t("agentMember.endsSoon") : t("agentMember.endsIn", { time: tn("count.hours", h) });
}

export function WaitingPage({ go }: { go: (path: string) => void }) {
  const items = useQuery(api.agentMembers.waiting);
  return (
    <Page title={t("agentMember.waiting.title")} sub={items ? (items.length ? tn("agentMember.waiting.count", items.length) : t("agentMember.waiting.none")) : " "}>
      <ul className="max-w-[760px] space-y-3">
        {items === undefined && <li className="text-sm text-muted">{t("common.loading")}</li>}
        {items?.length === 0 && (
          <li className="rounded-lg border border-dashed border-control p-4 text-sm text-muted">
            {t("agentMember.waiting.empty")}
          </li>
        )}
        {items?.map((p) => <WaitingItem key={p.id} p={p} go={go} />)}
      </ul>
    </Page>
  );
}

type Waiting = NonNullable<ReturnType<typeof useQuery<typeof api.agentMembers.waiting>>>[number];

function WaitingItem({ p, go }: { p: Waiting; go: (path: string) => void }) {
  const confirm = useAction(api.chat.confirmProposal);
  const cancel = useMutation(api.chat.cancelProposal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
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
    <li className="card p-4 text-sm">
      <div className="flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-warning-soft text-warning">
          <Icon name="bot" size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium">{toolLabel(p.tool, p.label).replace(/…$/, "")}</p>
          <p className="mt-0.5 text-xs text-muted">
            {p.agentId ? (
              <a className="link" href={`#/agent/${p.agentId}`}>
                {say(p.agentName)}
              </a>
            ) : (
              say(p.agentName)
            )}{" "}
            <span className="badge">{t("agentMember.badge")}</span>
            {p.spaceName && ` · ${t("agentMember.inSpace", { space: say(p.spaceName) })}`} · {p.why === "responsible" ? t("agentMember.whyResponsible") : t("agentMember.whyManager")} · {relTime(p.createdAt)} · {left(p.expiresAt)}
          </p>
          {(p.preview.title || p.preview.body) && (
            <div className="mt-2 rounded-md border border-line p-3">
              {p.preview.title && <p className="font-medium text-ink">{p.preview.title}</p>}
              {p.preview.body && (
                <div className={`md relative mt-1 overflow-hidden text-ink ${open ? "" : "max-h-40"}`}>
                  <div dangerouslySetInnerHTML={{ __html: renderAnswer(p.preview.body, new Set()) }} />
                  {!open && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-surface" />}
                </div>
              )}
              {p.preview.body.length > 300 && (
                <button className="link mt-1 text-xs" onClick={() => setOpen(!open)}>
                  {open ? t("agentMember.showLess") : t("agentMember.showAll")}
                </button>
              )}
            </div>
          )}
          {(p.task || p.threadId) && (
            <p className="mt-2 flex flex-wrap gap-3 text-xs">
              {p.task && (
                <button className="link" onClick={() => go(`/tasks/${p.task!._id}`)}>
                  {t("agentMember.task", { title: p.task.title })}
                </button>
              )}
              {p.threadId && (
                <button className="link" onClick={() => go(`/chat/${p.threadId}`)}>
                  {t("agentMember.whatItDid")}
                </button>
              )}
            </p>
          )}
          {!p.running && <p className="mt-2 text-xs text-warning">{t("agentMember.stoppedRun")}</p>}
          {error && <p className="alert-negative mt-2">{error}</p>}
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        <button className="btn-primary h-9" disabled={busy} onClick={() => void run(() => confirm({ proposalId: p.id }))}>
          {t("agentMember.run")}
        </button>
        <button className="btn-secondary h-9" disabled={busy} onClick={() => void run(() => cancel({ proposalId: p.id }))}>
          {t("agentMember.cancel")}
        </button>
      </div>
    </li>
  );
}

export function AgentPage({ agentId, go }: { agentId: string; go: (path: string) => void }) {
  const data = useQuery(api.agentMembers.page, { agentId });
  const setRunning = useMutation(api.agentMembers.setRunning);
  const [error, setError] = useState("");
  if (data === undefined) return <Page title={t("agentMember.pageTitle")}>{t("common.loading")}</Page>;
  const toggle = async () => {
    const stop = data.running;
    if (stop && !(await ask(t("agentMember.stopAsk"), { danger: true, confirmLabel: t("agentMember.stopConfirm") }))) return;
    setError("");
    try {
      await setRunning({ agentId, running: !stop });
    } catch (e) {
      setError(errorText(e));
    }
  };
  const taskList = (rows: typeof data.tasks.open, empty: string) =>
    rows.length === 0 ? (
      <p className="text-sm text-muted">{empty}</p>
    ) : (
      <ul className="divide-y divide-rule">
        {rows.map((task) => (
          <li key={task._id}>
            <button className="flex w-full items-center gap-2 py-2 text-start text-sm hover:bg-sunken" onClick={() => go(`/tasks/${task._id}`)}>
              <span className="min-w-0 flex-1 truncate">{task.title}</span>
              <WaitMark wait={task.wait} stuck={task.stuck} />
              {task.pending > 0 &&<span className="badge-warning">{t("agentMember.pendingN", { n: task.pending })}</span>}
              <span className="badge">{STATUS[task.status] ? t(STATUS[task.status]!) : task.status}</span>
              <span className="text-xs text-muted">{say(task.spaceName)}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  return (
    <Page
      title={say(data.name)}
      sub={
        <>
          <span className="badge">{t("agentMember.badge")}</span> {data.description}
        </>
      }
      actions={
        data.canStop && (
          <button className={data.running ? "btn-secondary" : "btn-primary"} onClick={() => void toggle()}>
            <Icon name={data.running ? "pause" : "play"} size={16} /> {data.running ? t("agentMember.stop") : t("agentMember.start")}
          </button>
        )
      }
    >
      {error && <p className="alert-negative mb-4">{error}</p>}
      <div className="grid max-w-[900px] gap-4 md:grid-cols-2">
        <section className="card space-y-2 p-4 text-sm">
          <h2 className="font-medium">{t("agentMember.state")}</h2>
          <p>{data.running ? t("agentMember.running") : t("agentMember.stoppedBody")}</p>
          <p className="text-muted">{t("agentMember.responsible", { name: data.responsible ? (data.responsible.me ? t("agentMember.you") : data.responsible.name) : "—" })}</p>
          <p className="text-muted">{t("agentMember.level", { level: data.level })}</p>
          {data.turnsToday !== null && (
            <p className="text-muted">
              {tx("agentMember.today", { done: <span className="num">{data.turnsToday}</span>, max: <span className="num">{data.dailyTurns}</span> })}
            </p>
          )}
          <p className="text-xs text-muted">{t("agentPage.how")}</p>
        </section>
        <section className="card space-y-2 p-4 text-sm">
          <h2 className="font-medium">{t("agentMember.spaces")}</h2>
          {data.spaces.length === 0 ? (
            <p className="text-muted">{t("agentMember.noSpaces")}</p>
          ) : (
            <ul className="space-y-1">
              {data.spaces.map((s) => (
                <li key={s._id} className="flex items-center gap-2">
                  <button className="link" onClick={() => go(`/space/${s._id}`)}>
                    {s.name}
                  </button>
                  <span className="badge">{ROLE[s.role] ? t(ROLE[s.role]!) : s.role}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <DelegationSection agentId={agentId} />
        <section className="card space-y-2 p-4 md:col-span-2">
          <h2 className="font-medium">{t("agentMember.waitingApproval")}</h2>
          {taskList(data.tasks.waiting, t("agentMember.nothing"))}
          <h2 className="pt-2 font-medium">{t("agentMember.openTasks")}</h2>
          {taskList(data.tasks.open, t("agentMember.noOpen"))}
          <h2 className="pt-2 font-medium">{t("agentMember.doneTasks")}</h2>
          {taskList(data.tasks.done, t("agentMember.noDone"))}
        </section>
        <section className="card space-y-2 p-4 text-sm md:col-span-2">
          <h2 className="font-medium">{t("agentMember.recent")}</h2>
          {data.actions.length === 0 ? (
            <p className="text-muted">{t("agentMember.nothingYet")}</p>
          ) : (
            <ul className="divide-y divide-rule">
              {data.actions.map((a, i) => (
                <li key={i} className="flex items-center gap-2 py-1.5">
                  <span className={a.ok ? "" : "text-negative"}>{say(a.label)}</span>
                  {a.spaceName && <span className="text-xs text-muted">{t("agentMember.inSpace", { space: a.spaceName })}</span>}
                  {a.rule && <span className="text-xs text-muted">· {a.rule}</span>}
                  <span className="ms-auto text-xs text-muted">{relTime(a.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Page>
  );
}
