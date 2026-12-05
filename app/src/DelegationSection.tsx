// plans/21 §2: «التفويض» on a member agent's page. The admin writes rules for what the agent does
// without asking (allow / ask / block, where, ceilings); its responsible person reads them. The
// server decides every call (onebase/delegations.ts); this screen only edits the rules.

import { useState } from "react";
import { useMutation, useQuery } from "onebase/react";
import { api, errorText } from "./lib";
import { Icon } from "./icons";
import { ask } from "./ui";
import { joinList, t, type Key } from "./i18n";

type Mode = "allow" | "ask" | "block";
const MODES: Mode[] = ["allow", "ask", "block"];
const ACTIONS = ["*", "create", "edit", "delete", "share", "run", "message"] as const;
const THINGS = ["output", "list", "task", "memory", "skill", "message", "official", "public", "record"] as const;

/** What a card and the agent's page keep of a rule (delegations.RuleSnapshot). */
export type RuleSnapshot = { id: string; action: string; things: string[]; spaces: string[]; connector?: string; allSpaces: boolean };

/** A rule in one plain line, in the screen's language. A block or ask that names no kind of thing reaches everything. */
export function ruleLabel(r: RuleSnapshot, mode: Mode = "allow"): string {
  if (r.connector !== undefined) return r.action === "tool:*" ? t("deleg.connectorAll", { name: r.connector }) : t("deleg.connectorTool", { tool: r.action.slice(5), name: r.connector });
  return t("deleg.rule", {
    action: t(`deleg.action.${r.action}` as Key),
    things: r.things.length ? joinList(r.things.map((x) => t(`deleg.thing.${x}` as Key))) : mode === "allow" ? t("deleg.anyThing") : t("deleg.everything"),
    where: r.allSpaces ? t("deleg.allSpaces") : t("deleg.inSpaces", { spaces: joinList(r.spaces.map((s) => `«${s}»`)) }),
  });
}

function ModePicker({ value, onChange, label }: { value: Mode; onChange: (m: Mode) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex shrink-0 overflow-hidden rounded-md border border-line text-xs">
      {MODES.map((m) => {
        const on = value === m;
        return (
          <button
            type="button"
            role="radio"
            aria-checked={on}
            key={m}
            onClick={() => onChange(m)}
            className={`h-8 px-2.5 ${on ? (m === "block" ? "bg-negative-soft text-negative" : m === "ask" ? "bg-warning-soft text-warning" : "bg-primary-soft text-primary") : "hover:bg-sunken"} ${m !== "allow" ? "border-s border-line" : ""}`}
          >
            {t(`deleg.mode.${m}` as Key)}
          </button>
        );
      })}
    </div>
  );
}

const modeBadge = (m: Mode) => (m === "block" ? "badge-negative" : m === "ask" ? "badge-warning" : "badge-primary");

type Draft = {
  ruleId?: string;
  kind: "spaces" | "connector";
  action: string;
  things: string[];
  spaceIds: string[];
  connectorId: string;
  tool: string;
  mode: Mode;
  perDay: string;
  rowsPerRun: string;
  field: string;
  max: string;
};

const EMPTY: Draft = { kind: "spaces", action: "create", things: [], spaceIds: [], connectorId: "", tool: "*", mode: "allow", perDay: "", rowsPerRun: "", field: "", max: "" };

export function DelegationSection({ agentId }: { agentId: string }) {
  const data = useQuery(api.delegations.list, { agentId });
  const remove = useMutation(api.delegations.remove);
  const setOutside = useMutation(api.delegations.setOutsideAsks);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  if (!data) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const edit = (r: (typeof data.rules)[number]) =>
    setDraft({
      ruleId: r._id,
      kind: r.where.kind,
      action: r.where.kind === "connector" ? "tool" : r.action,
      things: r.where.kind === "spaces" ? (r.where.things ?? []) : [],
      spaceIds: r.where.kind === "spaces" ? ((r.where.spaceIds ?? []) as string[]) : [],
      connectorId: r.where.kind === "connector" ? r.where.connectorId : "",
      tool: r.where.kind === "connector" ? r.action.slice(5) : "*",
      mode: r.mode,
      perDay: r.limit?.perDay !== undefined ? String(r.limit.perDay) : "",
      rowsPerRun: r.limit?.rowsPerRun !== undefined ? String(r.limit.rowsPerRun) : "",
      field: r.limit?.field ?? "",
      max: r.limit?.max !== undefined ? String(r.limit.max) : "",
    });
  return (
    <section className="card space-y-3 p-4 text-sm md:col-span-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">{t("deleg.title")}</h2>
          <p className="mt-0.5 text-xs text-muted">{t("deleg.intro")}</p>
        </div>
        {data.canEdit && !draft && (
          <button className="btn-secondary h-8 shrink-0" onClick={() => setDraft(EMPTY)}>
            <Icon name="plus" size={14} /> {t("deleg.add")}
          </button>
        )}
      </div>
      {error && <p className="alert-negative">{error}</p>}
      {data.rules.length === 0 ? (
        <p className="text-muted">{t("deleg.none")}</p>
      ) : (
        <ul className="divide-y divide-rule">
          {data.rules.map((r) => (
            <li key={r._id} className="flex flex-wrap items-center gap-2 py-2">
              <span className={modeBadge(r.mode)}>{t(`deleg.mode.${r.mode}` as Key)}</span>
              <span className="min-w-0 flex-1">{ruleLabel(r.snapshot, r.mode)}</span>
              {r.limit?.perDay !== undefined && <span className="badge">{t("deleg.limit.perDay", { n: r.limit.perDay })}</span>}
              {r.limit?.rowsPerRun !== undefined && <span className="badge">{t("deleg.limit.rows", { n: r.limit.rowsPerRun })}</span>}
              {r.limit?.field && <span className="badge">{t("deleg.limit.field", { field: r.limit.field, max: r.limit.max ?? 0 })}</span>}
              {r.mode === "allow" && <span className="text-xs text-muted">{t("deleg.usedToday", { n: r.usedToday })}</span>}
              {data.canEdit && (
                <>
                  <button className="btn-ghost h-7 px-2 text-xs" onClick={() => edit(r)}>
                    {t("deleg.edit")}
                  </button>
                  <button
                    className="btn-ghost h-7 px-2 text-xs text-negative"
                    onClick={() => void (async () => (await ask(t("deleg.removeAsk"), { danger: true, confirmLabel: t("deleg.remove") })) && run(() => remove({ ruleId: r._id })))()}
                  >
                    {t("deleg.remove")}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {draft && data.canEdit && <RuleEditor agentId={agentId} draft={draft} setDraft={setDraft} />}
      <p className="text-xs text-muted">{t("deleg.named")}</p>
      {data.canEdit ? (
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" className="mt-0.5" checked={data.outsideAsks} onChange={(e) => void run(() => setOutside({ agentId, on: e.target.checked }))} />
          <span>{t("deleg.outside")}</span>
        </label>
      ) : (
        <p className="text-xs text-muted">{t("deleg.readOnly")}</p>
      )}
    </section>
  );
}

function RuleEditor({ agentId, draft, setDraft }: { agentId: string; draft: Draft; setDraft: (d: Draft | null) => void }) {
  const opts = useQuery(api.delegations.options, { agentId });
  const save = useMutation(api.delegations.save);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const d = draft;
  const set = (patch: Partial<Draft>) => setDraft({ ...d, ...patch });
  const toggle = (list: string[], x: string) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const limit = { perDay: num(d.perDay), rowsPerRun: num(d.rowsPerRun), ...(d.field.trim() ? { field: d.field.trim(), max: num(d.max) } : {}) };
      const clean = Object.fromEntries(Object.entries(limit).filter(([, v]) => v !== undefined));
      await save({
        agentId,
        ...(d.ruleId ? { ruleId: d.ruleId } : {}),
        action: d.kind === "connector" ? `tool:${d.tool || "*"}` : d.action,
        where: d.kind === "connector" ? { kind: "connector", connectorId: d.connectorId } : { kind: "spaces", spaceIds: d.spaceIds, things: d.things },
        mode: d.mode,
        ...(Object.keys(clean).length ? { limit: clean } : {}),
      });
      setDraft(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const connector = opts?.connectors.find((c) => c._id === d.connectorId);
  return (
    <div className="space-y-3 rounded-lg border border-line bg-sunken/40 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <ModePicker value={d.mode} onChange={(mode) => set({ mode })} label={t("deleg.title")} />
        <div role="radiogroup" className="inline-flex overflow-hidden rounded-md border border-line text-xs">
          {(["spaces", "connector"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={d.kind === k} onClick={() => set({ kind: k })} className={`h-8 px-2.5 ${d.kind === k ? "bg-raised font-medium" : "hover:bg-sunken"} ${k === "connector" ? "border-s border-line" : ""}`}>
              {t(`deleg.kind.${k}` as Key)}
            </button>
          ))}
        </div>
      </div>
      {d.kind === "spaces" ? (
        <>
          <label className="block">
            <span className="label">{t("deleg.f.action")}</span>
            <select className="input w-full" value={d.action} onChange={(e) => set({ action: e.target.value })}>
              {ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {t(`deleg.action.${a}` as Key)}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend className="label">{t("deleg.f.things")}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {THINGS.map((x) => (
                <label key={x} className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={d.things.includes(x)} onChange={() => set({ things: toggle(d.things, x) })} />
                  {t(`deleg.thing.${x}` as Key)}
                </label>
              ))}
            </div>
            {d.things.length === 0 && <p className="mt-1 text-xs text-muted">{t("deleg.anyThingHint")}</p>}
          </fieldset>
          <fieldset>
            <legend className="label">{t("deleg.f.spaces")}</legend>
            <label className="flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={d.spaceIds.length === 0} onChange={() => set({ spaceIds: [] })} />
              {t("deleg.f.allSpaces")}
            </label>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {opts?.spaces.map((s) => (
                <label key={s._id} className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={d.spaceIds.includes(s._id)} onChange={() => set({ spaceIds: toggle(d.spaceIds, s._id) })} />
                  {s.name}
                  {s.sensitive && <span className="badge-warning">{t("deleg.sensitive")}</span>}
                  {!s.role && <span className="text-faint">({t("deleg.notMember")})</span>}
                </label>
              ))}
            </div>
          </fieldset>
        </>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label">{t("deleg.f.connector")}</span>
            <select className="input w-full" value={d.connectorId} onChange={(e) => set({ connectorId: e.target.value, tool: "*" })}>
              <option value="">—</option>
              {opts?.connectors.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.name}
                </option>
              ))}
            </select>
            {opts && opts.connectors.length === 0 && <span className="mt-1 block text-xs text-muted">{t("deleg.noConnectors")}</span>}
          </label>
          <label className="block">
            <span className="label">{t("deleg.f.tool")}</span>
            <select className="input w-full" value={d.tool} onChange={(e) => set({ tool: e.target.value })} disabled={!connector}>
              <option value="*">{t("deleg.f.allTools")}</option>
              {connector?.tools.map((x) => (
                <option key={x.name} value={x.name}>
                  {x.title}
                  {x.undo ? "" : ` · ${t("deleg.noUndo")}`} · {t("deleg.connectorSays", { perm: t(`deleg.mode.${x.permission}` as Key) })}
                </option>
              ))}
            </select>
            {connector && connector.tools.length === 0 && <span className="mt-1 block text-xs text-muted">{t("deleg.noTools")}</span>}
          </label>
        </div>
      )}
      {d.mode === "allow" && (
        <fieldset>
          <legend className="label">{t("deleg.f.limits")}</legend>
          <div className="grid gap-2 sm:grid-cols-4">
            <label className="block text-xs">
              {t("deleg.f.perDay")}
              <input className="input w-full num" inputMode="numeric" value={d.perDay} onChange={(e) => set({ perDay: e.target.value.replace(/[^\d]/g, "") })} />
            </label>
            <label className="block text-xs">
              {t("deleg.f.rowsPerRun")}
              <input className="input w-full num" inputMode="numeric" value={d.rowsPerRun} onChange={(e) => set({ rowsPerRun: e.target.value.replace(/[^\d]/g, "") })} />
            </label>
            <label className="block text-xs">
              {t("deleg.f.field")}
              <input className="input w-full" value={d.field} onChange={(e) => set({ field: e.target.value })} />
            </label>
            <label className="block text-xs">
              {t("deleg.f.max")}
              <input className="input w-full num" inputMode="decimal" value={d.max} onChange={(e) => set({ max: e.target.value.replace(/[^\d.\-]/g, "") })} />
            </label>
          </div>
        </fieldset>
      )}
      {error && <p className="alert-negative">{error}</p>}
      <div className="flex gap-2">
        <button className="btn-primary h-9" disabled={busy || (d.kind === "connector" && !d.connectorId)} onClick={() => void submit()}>
          {busy ? t("common.saving") : t("common.save")}
        </button>
        <button className="btn-ghost h-9" disabled={busy} onClick={() => setDraft(null)}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
