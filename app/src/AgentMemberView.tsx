// plans/21 (the agent is a member): «بانتظارك», the writes member agents asked for that wait for
// me (I'm the agent's responsible person or the target space's manager), and the agent's page:
// its spaces and role, who is responsible, its tasks, what it did, and the stop switch.

import { useState } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText } from "./lib";
import { Icon } from "./icons";
import { Page, relTime } from "./ChatView";
import { ask } from "./ui";
import { t } from "./i18n";
import { DelegationSection } from "./DelegationSection";

const ROLE: Record<string, string> = { manager: "مدير", member: "عضو", reader: "قارئ" };
const STATUS: Record<string, string> = { todo: "جديدة", doing: "قيد العمل", review: "للمراجعة", done: "منجزة" };

function left(ms: number) {
  const h = Math.max(0, Math.round((ms - Date.now()) / 3_600_000));
  return h < 1 ? "تنتهي خلال أقل من ساعة" : `تنتهي بعد ${h} ساعة`;
}

export function WaitingPage({ go }: { go: (path: string) => void }) {
  const items = useQuery(api.agentMembers.waiting);
  return (
    <Page title="بانتظارك" sub={items ? (items.length ? `${items.length} طلب ينتظر قرارك` : "لا شيء ينتظرك") : " "}>
      <ul className="max-w-[760px] space-y-3">
        {items === undefined && <li className="text-sm text-muted">جارٍ التحميل…</li>}
        {items?.length === 0 && (
          <li className="rounded-lg border border-dashed border-control p-4 text-sm text-muted">
            حين يطلب وكيل أنت مسؤول عنه، أو وكيل يعمل في مساحة تديرها، أن يكتب شيئاً (ملفاً، سجلاً، تعليقاً…)، يظهر طلبه هنا لتنفّذه أو تلغيه.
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
          <p className="font-medium">{p.label.replace(/…$/, "")}</p>
          <p className="mt-0.5 text-xs text-muted">
            {p.agentId ? (
              <a className="link" href={`#/agent/${p.agentId}`}>
                {p.agentName}
              </a>
            ) : (
              p.agentName
            )}{" "}
            <span className="badge">وكيل</span>
            {p.spaceName && ` · في ${p.spaceName}`} · {p.why === "responsible" ? "أنت المسؤول عنه" : "أنت مدير المساحة"} · {relTime(p.createdAt)} · {left(p.expiresAt)}
          </p>
          {p.preview && <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-ink">{p.preview}</p>}
          {(p.task || p.threadId) && (
            <p className="mt-2 flex flex-wrap gap-3 text-xs">
              {p.task && (
                <button className="link" onClick={() => go(`/tasks/${p.task!._id}`)}>
                  المهمة: {p.task.title}
                </button>
              )}
              {p.threadId && (
                <button className="link" onClick={() => go(`/chat/${p.threadId}`)}>
                  ما عمله الوكيل
                </button>
              )}
            </p>
          )}
          {!p.running && <p className="mt-2 text-xs text-warning">الوكيل متوقف؛ شغّله من صفحته قبل التنفيذ.</p>}
          {error && <p className="alert-negative mt-2">{error}</p>}
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        <button className="btn-primary h-9" disabled={busy} onClick={() => void run(() => confirm({ proposalId: p.id }))}>
          نفّذ
        </button>
        <button className="btn-secondary h-9" disabled={busy} onClick={() => void run(() => cancel({ proposalId: p.id }))}>
          ألغِ
        </button>
      </div>
    </li>
  );
}

export function AgentPage({ agentId, go }: { agentId: string; go: (path: string) => void }) {
  const data = useQuery(api.agentMembers.page, { agentId });
  const setRunning = useMutation(api.agentMembers.setRunning);
  const [error, setError] = useState("");
  if (data === undefined) return <Page title="الوكيل">جارٍ التحميل…</Page>;
  const toggle = async () => {
    const stop = data.running;
    if (stop && !(await ask("إيقاف الوكيل؟ يتوقف ما يعمل عليه الآن، ولا يبدأ مهمة جديدة حتى تشغّله.", { danger: true, confirmLabel: "أوقفه" }))) return;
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
        {rows.map((t) => (
          <li key={t._id}>
            <button className="flex w-full items-center gap-2 py-2 text-start text-sm hover:bg-sunken" onClick={() => go(`/tasks/${t._id}`)}>
              <span className="min-w-0 flex-1 truncate">{t.title}</span>
              {t.pending > 0 && <span className="badge-warning">{t.pending} بانتظار موافقة</span>}
              <span className="badge">{STATUS[t.status] ?? t.status}</span>
              <span className="text-xs text-muted">{t.spaceName}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  return (
    <Page
      title={data.name}
      sub={
        <>
          <span className="badge">وكيل</span> {data.description}
        </>
      }
      actions={
        data.canStop && (
          <button className={data.running ? "btn-secondary" : "btn-primary"} onClick={() => void toggle()}>
            <Icon name={data.running ? "pause" : "play"} size={16} /> {data.running ? "أوقف الوكيل" : "شغّل الوكيل"}
          </button>
        )
      }
    >
      {error && <p className="alert-negative mb-4">{error}</p>}
      <div className="grid max-w-[900px] gap-4 md:grid-cols-2">
        <section className="card space-y-2 p-4 text-sm">
          <h2 className="font-medium">الحالة</h2>
          <p>{data.running ? "يعمل" : "متوقف: لا يبدأ مهام جديدة ولا يُنفَّذ ما طلبه."}</p>
          <p className="text-muted">المسؤول عنه: {data.responsible ? (data.responsible.me ? "أنت" : data.responsible.name) : "—"}</p>
          <p className="text-muted">المستوى: {data.level}</p>
          {data.turnsToday !== null && (
            <p className="text-muted">
              عمل اليوم: <span className="num">{data.turnsToday}</span> من <span className="num">{data.dailyTurns}</span>
            </p>
          )}
          <p className="text-xs text-muted">{t("agentPage.how")}</p>
        </section>
        <section className="card space-y-2 p-4 text-sm">
          <h2 className="font-medium">المساحات</h2>
          {data.spaces.length === 0 ? (
            <p className="text-muted">لم يُضف إلى أي مساحة بعد. يضيفه مدير المساحة من «الأعضاء».</p>
          ) : (
            <ul className="space-y-1">
              {data.spaces.map((s) => (
                <li key={s._id} className="flex items-center gap-2">
                  <button className="link" onClick={() => go(`/space/${s._id}`)}>
                    {s.name}
                  </button>
                  <span className="badge">{ROLE[s.role] ?? s.role}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <DelegationSection agentId={agentId} />
        <section className="card space-y-2 p-4 md:col-span-2">
          <h2 className="font-medium">بانتظار موافقة</h2>
          {taskList(data.tasks.waiting, "لا شيء.")}
          <h2 className="pt-2 font-medium">مهام مفتوحة</h2>
          {taskList(data.tasks.open, "لا مهام مفتوحة.")}
          <h2 className="pt-2 font-medium">أنجزها</h2>
          {taskList(data.tasks.done, "لم ينجز مهام بعد.")}
        </section>
        <section className="card space-y-2 p-4 text-sm md:col-span-2">
          <h2 className="font-medium">ما فعله مؤخراً</h2>
          {data.actions.length === 0 ? (
            <p className="text-muted">لا شيء بعد.</p>
          ) : (
            <ul className="divide-y divide-rule">
              {data.actions.map((a, i) => (
                <li key={i} className="flex items-center gap-2 py-1.5">
                  <span className={a.ok ? "" : "text-negative"}>{a.label}</span>
                  {a.spaceName && <span className="text-xs text-muted">في {a.spaceName}</span>}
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
