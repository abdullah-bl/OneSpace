// «المستويات» (admin, plans/08 §D): like Claude's plans, set per employee. Each level says which
// model, whether «تفكير عميق» is allowed, which tools, how many agents a request may be split
// across, and how many questions a day. Everyone without a level of their own gets the default;
// with no levels at all, nobody is limited.

import { useState } from "react";
import { useMutation, useQuery } from "onebase/react";
import { api, errorText } from "./lib";
import { Icon } from "./icons";
import { EmptyState, PageHeader, ask } from "./ui";
import { joinList, t, tn } from "./i18n";

type Draft = { levelId?: string; name: string; description: string; model: "main" | "fast"; deep: boolean; tools: string[] | null; sources: string[] | null; spaceIds: string[]; subagents: number; memory: boolean; dailyQuestions: number };
const NEW: Draft = { name: "", description: "", model: "main", deep: false, tools: null, sources: null, spaceIds: [], subagents: 0, memory: true, dailyQuestions: 100 };

export function LevelsView() {
  const data = useQuery(api.levels.list);
  const save = useMutation(api.levels.save);
  const remove = useMutation(api.levels.remove);
  const setDefault = useMutation(api.levels.setDefault);
  const assign = useMutation(api.levels.assign);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const run = (p: Promise<unknown>) => p.then(() => setError("")).catch((e) => setError(errorText(e)));

  if (!data) return null;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setEditing((e) => (e ? { ...e, [k]: v } : e));
  const def = data.levels.find((l) => l.isDefault);
  const summary = (l: (typeof data.levels)[number]) =>
    [
      l.model === "fast" ? t("levels.summary.fastOnly") : l.deep ? t("levels.summary.mainDeep") : t("levels.summary.main"),
      l.tools ? tn("agents.count.tools", l.tools.length) : t("levels.summary.allTools"),
      ...(l.spaceIds.length ? [t("levels.summary.forMembers", { names: joinList(l.spaceIds.map((id) => data.spaces.find((x) => x._id === id)?.name ?? t("levels.spaceFallback"))) })] : []),
      ...(data.sources.length ? [l.sources ? (l.sources.length ? t("levels.summary.someConnectors", { n: l.sources.length }) : t("levels.summary.noConnectors")) : t("levels.summary.allConnectors")] : []),
      l.subagents >= 2 ? tn("levels.count.upToAgentsPerRequest", l.subagents) : t("levels.summary.oneAgent"),
      ...(l.memory ? [] : [t("levels.summary.noMemory")]),
      l.dailyQuestions ? tn("levels.count.dailyQuestions", l.dailyQuestions) : t("levels.summary.noDailyLimit"),
    ].join(" · ");

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("levels.title")}
        subtitle={t("levels.subtitle")}
        actions={
          <button className="btn-primary" onClick={() => setEditing({ ...NEW })}>
            <Icon name="plus" /> {t("levels.new")}
          </button>
        }
      />
      {error && <p className="alert-negative">{error}</p>}

      {editing && (
        <section className="card animate-rise space-y-4 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              <span className="label">{t("common.name")}</span>
              <input className="input w-full" value={editing.name} maxLength={40} onChange={(e) => set("name", e.target.value)} placeholder={t("levels.namePlaceholder")} />
            </label>
            <label className="text-sm">
              <span className="label">{t("levels.description")}</span>
              <input className="input w-full" value={editing.description} maxLength={300} onChange={(e) => set("description", e.target.value)} placeholder={t("levels.descriptionPlaceholder")} />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm">
              <span className="label">{t("agents.model")}</span>
              <select className="input w-full" value={editing.model} onChange={(e) => set("model", e.target.value as Draft["model"])}>
                <option value="main">{t("agents.model.mainOption")}</option>
                <option value="fast">{t("levels.model.fastOnlyOption")}</option>
              </select>
            </label>
            <label className="text-sm">
              <span className="label">{t("levels.subagents")}</span>
              <select className="input w-full" value={editing.subagents} onChange={(e) => set("subagents", Number(e.target.value))}>
                <option value={0}>{t("common.no")}</option>
                {Array.from({ length: data.maxSubagents - 1 }, (_, i) => i + 2).map((n) => (
                  <option key={n} value={n}>
                    {tn("levels.count.upToAgents", n)}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="label">{t("levels.dailyQuestions")}</span>
              <input className="input w-full num" type="number" min={0} max={10000} value={editing.dailyQuestions} onChange={(e) => set("dailyQuestions", Number(e.target.value))} />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={editing.deep && editing.model === "main"} disabled={editing.model === "fast"} onChange={(e) => set("deep", e.target.checked)} />
            {t("levels.deep")} {editing.model === "fast" && <span className="meta">{t("levels.deepFastNote")}</span>}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={editing.memory} onChange={(e) => set("memory", e.target.checked)} />
            {t("levels.memory")}
          </label>
          <fieldset className="space-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={editing.tools === null} onChange={(e) => set("tools", e.target.checked ? null : data.tools.map((x) => x.name))} />
              {t("levels.allTools")}
            </label>
            {editing.tools !== null && (
              <div className="grid gap-1 ps-6 sm:grid-cols-2">
                {data.tools.map((tool) => (
                  <label key={tool.name} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={editing.tools!.includes(tool.name)}
                      onChange={(e) => set("tools", e.target.checked ? [...editing.tools!, tool.name] : editing.tools!.filter((x) => x !== tool.name))}
                    />
                    {tool.label}
                    {tool.writes && <span className="badge">{t("levels.writes")}</span>}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          {data.spaces.length > 0 && (
            <fieldset className="space-y-2 text-sm">
              <legend className="mb-1 font-medium">{t("levels.team")}</legend>
              <p className="text-xs text-muted">{t("levels.teamHint")}</p>
              <div className="flex flex-wrap gap-1.5">
                {data.spaces.map((sp) => {
                  const on = editing.spaceIds.includes(sp._id);
                  return (
                    <button type="button" key={sp._id} aria-pressed={on} onClick={() => set("spaceIds", on ? editing.spaceIds.filter((x) => x !== sp._id) : [...editing.spaceIds, sp._id])} className={`h-8 rounded-full border px-3 text-xs ${on ? "border-primary bg-primary-soft text-primary" : "border-line hover:border-control"}`}>
                      {sp.name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
          {data.sources.length > 0 && (
            <fieldset className="space-y-2 text-sm">
              <legend className="mb-1 font-medium">{t("levels.connectors")}</legend>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={editing.sources === null} onChange={(e) => set("sources", e.target.checked ? null : [])} />
                {t("levels.allSources")}
              </label>
              {editing.sources !== null && (
                <div className="grid gap-1 ps-6 sm:grid-cols-2">
                  {data.sources.map((d) => (
                    <label key={d._id} className="flex items-center gap-2">
                      <input type="checkbox" checked={editing.sources!.includes(d._id)} onChange={(e) => set("sources", e.target.checked ? [...editing.sources!, d._id] : editing.sources!.filter((x) => x !== d._id))} />
                      {d.name}
                      {!d.enabled && <span className="badge">{t("status.disabled")}</span>}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          )}
          <div className="flex gap-2">
            <button
              className="btn-primary"
              disabled={!editing.name.trim()}
              onClick={() =>
                void save({ ...(editing.levelId ? { levelId: editing.levelId } : {}), name: editing.name, description: editing.description, model: editing.model, deep: editing.deep, tools: editing.tools, sources: editing.sources, spaceIds: editing.spaceIds, subagents: editing.subagents, memory: editing.memory, dailyQuestions: editing.dailyQuestions })
                  .then(() => (setEditing(null), setError("")))
                  .catch((e) => setError(errorText(e)))
              }
            >
              {t("levels.save")}
            </button>
            <button className="btn-ghost" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </section>
      )}

      {data.levels.length === 0 && !editing ? (
        <EmptyState icon="users" title={t("levels.empty.title")} action={<button className="btn-secondary" onClick={() => setEditing({ ...NEW })}>{t("levels.empty.action")}</button>}>
          {t("levels.empty.body")}
        </EmptyState>
      ) : (
        <ul className="card divide-y divide-rule">
          {data.levels.map((l) => (
            <li key={l._id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{l.name}</span>
                  {l.isDefault && <span className="badge-primary">{t("levels.default")}</span>}
                  <span className="meta">{tn("levels.count.employees", l.members)}</span>
                </div>
                <div className="meta">{summary(l)}</div>
                {l.description && <div className="text-sm text-muted">{l.description}</div>}
              </div>
              {!l.isDefault && (
                <button className="btn-ghost" onClick={() => run(setDefault({ levelId: l._id }))}>
                  {t("agents.makeDefault")}
                </button>
              )}
              <button className="btn-ghost" onClick={() => setEditing({ levelId: l._id, name: l.name, description: l.description, model: l.model, deep: l.deep, tools: l.tools, sources: l.sources, spaceIds: l.spaceIds, subagents: l.subagents, memory: l.memory, dailyQuestions: l.dailyQuestions })}>
                {t("common.edit")}
              </button>
              <button className="btn-danger" onClick={() => void ask(t("levels.deleteConfirm", { name: l.name }), { danger: true, confirmLabel: t("common.delete") }).then((ok) => { if (ok) void run(remove({ levelId: l._id })); })}>
                {t("common.delete")}
              </button>
            </li>
          ))}
        </ul>
      )}

      {data.levels.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">{t("levels.employees")}</h2>
          <p className="text-xs text-muted">{t("levels.employeesHint")}</p>
          <ul className="card divide-y divide-rule">
            {data.users.map((u) => (
              <li key={u._id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{u.name}</span>
                {u.effective.via === "team" && !u.levelId && <span className="badge">{t("levels.fromTeam", { name: u.effective.name })}</span>}
                <Usage used={u.usedToday} limit={u.effective.dailyQuestions} />
                <select className="input w-56" aria-label={t("levels.levelOf", { name: u.name })} value={u.levelId ?? ""} onChange={(e) => run(assign({ userId: u._id, levelId: e.target.value || null }))}>
                  <option value="">{!u.levelId && u.effective.via === "team" ? t("levels.auto", { name: u.effective.name }) : def ? t("levels.defaultNamed", { name: def.name }) : t("levels.unlimited")}</option>
                  {data.levels.map((l) => (
                    <option key={l._id} value={l._id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Usage({ used, limit }: { used: number; limit: number }) {
  if (!limit) return <span className="w-28 text-xs text-muted num">{t("levels.usedToday", { n: used })}</span>;
  const pct = Math.min(100, Math.round((used / limit) * 100));
  return (
    <span className="flex w-28 items-center gap-2" title={t("levels.usageTitle", { used, limit })}>
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken">
        <span className={`block h-full rounded-full ${pct >= 100 ? "bg-negative" : pct >= 80 ? "bg-warning" : "bg-primary"}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="text-xs text-muted num">
        {used}/{limit}
      </span>
    </span>
  );
}
