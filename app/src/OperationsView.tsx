// «التشغيل» (plans/21 §8): the admin's view of member agents at work today. One line per agent —
// actions taken (allowed, asked, refused), failures, tasks open / waiting / stuck, turns used against
// its daily ceiling, last activity, the stop switch — and a line of workspace totals (lasting.operations).

import { useState } from "react";
import { useMutation, useQuery } from "onebase/react";
import { api, errorText } from "./lib";
import { Icon } from "./icons";
import { relTime } from "./ChatView";
import { ask, tell } from "./ui";
import { say, t } from "./i18n";

type Ops = NonNullable<ReturnType<typeof useQuery<typeof api.lasting.operations>>>;
type Row = Ops["rows"][number];

function Num({ n, tone }: { n: number; tone?: "warning" | "negative" }) {
  return <span className={`num ${n && tone === "warning" ? "text-warning" : n && tone === "negative" ? "text-negative" : n ? "" : "text-faint"}`}>{n}</span>;
}

function Cells({ r }: { r: Pick<Row, "allowed" | "asked" | "refused" | "failures" | "open" | "waiting" | "stuck" | "turns"> & { maxTurns?: number } }) {
  return (
    <>
      <td className="px-3 py-2.5 text-center">
        <Num n={r.allowed} />
      </td>
      <td className="px-3 py-2.5 text-center">
        <Num n={r.asked} />
      </td>
      <td className="px-3 py-2.5 text-center">
        <Num n={r.refused} tone="warning" />
      </td>
      <td className="px-3 py-2.5 text-center">
        <Num n={r.failures} tone="negative" />
      </td>
      <td className="px-3 py-2.5 text-center">
        <Num n={r.open} />
      </td>
      <td className="px-3 py-2.5 text-center">
        <Num n={r.waiting} />
      </td>
      <td className="px-3 py-2.5 text-center">
        <Num n={r.stuck} tone="warning" />
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-center">
        <span className="num">{r.turns}</span>
        {r.maxTurns !== undefined && <span className="num text-faint">/{r.maxTurns}</span>}
      </td>
    </>
  );
}

function AgentLine({ r }: { r: Row }) {
  const setRunning = useMutation(api.agentMembers.setRunning);
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (r.running && !(await ask(t("agentMember.stopAsk"), { danger: true, confirmLabel: t("agentMember.stopConfirm") }))) return;
    setBusy(true);
    try {
      await setRunning({ agentId: r.agentId, running: !r.running });
    } catch (e) {
      void tell(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <tr className="border-t border-rule">
      <td className="px-3 py-2.5">
        <a className="link font-medium" href={`#/agent/${r.agentId}`}>
          {say(r.name)}
        </a>
        <p className="text-xs text-muted">{r.responsibleName ? t("ops.responsible", { name: say(r.responsibleName) }) : "—"}</p>
      </td>
      <Cells r={r} />
      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted">{r.lastAt ? relTime(r.lastAt) : "—"}</td>
      <td className="px-3 py-2.5 text-end">
        <button className={`${r.running ? "btn-secondary" : "btn-primary"} h-8 text-xs`} disabled={busy} onClick={() => void toggle()}>
          <Icon name={r.running ? "pause" : "play"} size={14} /> {r.running ? t("agentMember.stop") : t("agentMember.start")}
        </button>
      </td>
    </tr>
  );
}

export function OperationsView() {
  const ops = useQuery(api.lasting.operations);
  return (
    <div className="space-y-6">
      <header>
        <h1 className="page-title">{t("ops.page")}</h1>
        <p className="mt-1.5 text-sm text-muted">{t("ops.sub", { n: ops?.stuckHours ?? 24 })}</p>
      </header>
      {ops === undefined ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : ops.rows.length === 0 ? (
        <p className="card p-4 text-sm text-muted">{t("ops.none")}</p>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted">
                <th className="px-3 py-2 text-start font-medium">{t("ops.col.agent")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.allowed")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.asked")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.refused")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.failures")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.open")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.waiting")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.stuck")}</th>
                <th className="px-3 py-2 font-medium">{t("ops.col.turns")}</th>
                <th className="px-3 py-2 text-start font-medium">{t("ops.col.last")}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {ops.rows.map((r) => (
                <AgentLine key={r.agentId} r={r} />
              ))}
              <tr className="border-t-2 border-line bg-sunken font-medium">
                <td className="px-3 py-2.5">
                  {t("ops.total")}
                  <p className="text-xs font-normal text-muted">{t("ops.running", { n: ops.total.running, of: ops.total.agents })}</p>
                </td>
                <Cells r={ops.total} />
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-faint">{t("ops.note", { n: ops?.maxTurns ?? 40 })}</p>
    </div>
  );
}
