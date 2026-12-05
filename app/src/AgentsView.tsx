// Workspace admin: agents (Phase 6, redesigned). An agent is a role: when it's used (the router reads
// that), how it works (instructions), how it answers (open / documents only), and where it looks.
// Tools are «كل الأدوات» by default: a tool never grants access by itself (it runs as the employee,
// writes to shared places wait for «نفّذ», and the employee's level caps tools), so hand-picking
// is only for agents that must not do something. Edits go to a draft; «جرّب» runs the draft on test
// questions as the admin; «انشر» makes it the next version. Every change is audited and any
// earlier version can be published again.

import { useEffect, useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate, type SpaceInfo } from "./lib";
import { Icon } from "./icons";
import { Menu, type MenuItem, ask } from "./ui";
import { joinList, t, tn, type Key } from "./i18n";

type Config = {
  name: string;
  description: string;
  instructions: string;
  toolMode?: "all" | "custom";
  allowedTools: string[];
  dataScope: "everyone" | "member" | "all";
  modelRole: "main" | "fast";
  maxSteps: number;
  visibility: { kind: "workspace" | "spaces"; spaceIds: string[] };
  grounding?: "open" | "documents";
  lightRouting?: boolean;
};

const EMPTY: Config = {
  name: "",
  description: "",
  instructions: "",
  toolMode: "all",
  allowedTools: [],
  dataScope: "all",
  modelRole: "main",
  maxSteps: 10,
  visibility: { kind: "workspace", spaceIds: [] },
  grounding: "open",
};

const SCOPES: { value: Config["dataScope"]; title: Key; detail: Key }[] = [
  { value: "all", title: "agents.scope.all", detail: "agents.scope.allDetail" },
  { value: "member", title: "agents.scope.member", detail: "agents.scope.memberDetail" },
  { value: "everyone", title: "agents.scope.everyone", detail: "agents.scope.everyoneDetail" },
];

type AgentRow = NonNullable<ReturnType<typeof useQuery<typeof api.agents.list>>>[number];

export function AgentsView(_props: { spaces: SpaceInfo[] }) {
  const agents = useQuery(api.agents.list);
  const seed = useMutation(api.agents.seedStarterAgents);
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const [error, setError] = useState("");
  const current = agents?.find((a) => a._id === selected) ?? null;
  const open = selected === "new" || !!current;

  return (
    <div className="@container">
      <header className="mb-6 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="page-title">{t("agents.title")}</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-muted">{t("agents.subtitle")}</p>
        </div>
        <button className="btn-primary" onClick={() => setSelected("new")}>
          <Icon name="plus" /> {t("agents.new")}
        </button>
      </header>
      {error && <p className="alert-negative mb-4">{error}</p>}

      <div className="flex flex-col gap-5 @4xl:flex-row @4xl:items-start">
        {/* The list: always beside the editor on wide screens; on narrow ones, until an agent is opened. */}
        <aside className={`shrink-0 @4xl:sticky @4xl:top-6 @4xl:block @4xl:w-72 ${open ? "hidden" : ""}`}>
          <ul className="card divide-y divide-rule overflow-hidden">
            {agents?.map((a) => {
              const cfg = (a.live ?? a.draft) as Config | null;
              const on = selected === a._id;
              return (
                <li key={a._id}>
                  <button onClick={() => setSelected(a._id)} aria-current={on ? "true" : undefined} className={`flex w-full items-start gap-3 px-3 py-3 text-start transition-colors ${on ? "bg-primary-soft" : "hover:bg-active"}`}>
                    <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${on ? "bg-primary text-white" : "bg-active text-muted"}`}>
                      <Icon name="bot" size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium">{cfg?.name}</span>
                        {a.isDefault && <span className="badge-primary">{t("agents.badge.default")}</span>}
                        {a.member && <span className="badge-primary">{t("agents.badge.member")}</span>}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted">{cfg?.description || "—"}</span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {a.version ? <span className="badge">{t("agents.version", { n: a.version })}</span> : <span className="badge-warning">{t("agents.badge.unpublished")}</span>}
                        {a.draft && a.version > 0 && <span className="badge-warning">{t("agents.badge.draft")}</span>}
                        {!a.enabled && <span className="badge-negative">{t("status.disabled")}</span>}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {agents && !["default", "policies", "grades", "analysis"].every((k) => agents.some((a) => a.key === k)) && (
            <button className="btn-ghost mt-2 w-full justify-center text-xs" onClick={() => void seed({}).catch((e) => setError(errorText(e)))}>
              {t("agents.seed")}
            </button>
          )}
        </aside>

        <section className={`min-w-0 flex-1 ${open ? "" : "hidden @4xl:block"}`}>
          {open && (
            <button className="btn-ghost mb-2 h-8 px-2 text-sm @4xl:hidden" onClick={() => setSelected(null)}>
              <Icon name="next" size={14} /> {t("agents.all")}
            </button>
          )}
          {selected === "new" && <Editor key="new" agent={null} onCreated={(id) => setSelected(id)} />}
          {current && <Editor key={current._id} agent={current} onCreated={() => {}} />}
          {!open && (
            <div className="grid min-h-64 place-items-center rounded-xl border border-dashed border-line p-8 text-center text-sm text-muted">
              <div>
                <Icon name="bot" size={22} className="mx-auto mb-2 text-faint" />
                {t("agents.pick")}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** A titled block of the editor. */
function Section({ title, hint, children, aside }: { title: string; hint?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-rule py-5 first:border-t-0 first:pt-0">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{title}</h3>
          {hint && <p className="mt-0.5 text-xs leading-5 text-muted">{hint}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Two or three mutually exclusive choices shown as cards. */
function Choice<T extends string>({ value, options, onChange }: { value: T; options: { value: T; title: string; detail: string; badge?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className={`grid gap-2 ${options.length === 3 ? "@2xl:grid-cols-3" : "@lg:grid-cols-2"}`} role="radiogroup">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`rounded-xl border p-3 text-start transition-colors ${on ? "border-primary bg-primary-soft" : "border-line hover:border-control"}`}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${on ? "border-primary" : "border-control"}`}>{on && <span className="h-2 w-2 rounded-full bg-primary" />}</span>
              {o.title}
              {o.badge && <span className="badge-positive ms-auto">{o.badge}</span>}
            </span>
            <span className="mt-1 block ps-6 text-xs leading-5 text-muted">{o.detail}</span>
          </button>
        );
      })}
    </div>
  );
}

function Editor({ agent, onCreated }: { agent: AgentRow | null; onCreated: (id: string) => void }) {
  const [tab, setTab] = useState<"setup" | "test" | "versions">("setup");
  const create = useMutation(api.agents.create);
  const saveDraft = useMutation(api.agents.saveDraft);
  const discard = useMutation(api.agents.discardDraft);
  const publish = useMutation(api.agents.publish);
  const setEnabled = useMutation(api.agents.setEnabled);
  const setDefault = useMutation(api.agents.setDefault);
  const initial = () => ({ ...EMPTY, ...((agent?.draft ?? agent?.live ?? EMPTY) as Config), toolMode: ((agent?.draft ?? agent?.live) as Config | undefined)?.toolMode ?? (agent ? "custom" : "all") });
  const [form, setForm] = useState<Config>(initial);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial());

  useEffect(() => setForm(initial()), [agent?._id, agent?.version, JSON.stringify(agent?.draft ?? null)]);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await fn();
      if (done) setNote(done);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const set = <K extends keyof Config>(k: K, v: Config[K]) => setForm((f) => ({ ...f, [k]: v }));
  const name = agent ? ((agent.live ?? agent.draft) as Config | null)?.name : t("agents.new");

  const [making, setMaking] = useState(false);
  const actions: MenuItem[] = [];
  if (agent) {
    if (!agent.isDefault && agent.live && agent.enabled) actions.push({ label: t("agents.makeDefault"), icon: "check", onSelect: () => void run(() => setDefault({ agentId: agent._id }), t("agents.madeDefault")) });
    if (agent.draft && agent.live) actions.push({ label: t("agents.discardDraft"), icon: "retry", onSelect: () => void ask(t("agents.discardConfirm"), { danger: true, confirmLabel: t("agents.discard") }).then((ok) => { if (ok) void run(() => discard({ agentId: agent._id })); })});
    if (!agent.isDefault) actions.push({ label: agent.enabled ? t("agents.disable") : t("agents.enable"), icon: agent.enabled ? "pause" : "play", danger: agent.enabled, onSelect: () => void run(() => setEnabled({ agentId: agent._id, enabled: !agent.enabled })) });
    if (!agent.isDefault && agent.live && !agent.member) actions.push({ label: t("agents.makeMember"), icon: "users", onSelect: () => setMaking(true) });
  }

  return (
    <div className="card @container">
      <div className="space-y-3 px-5 pt-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-bold">{name}</h2>
            <p className="mt-1 text-xs text-muted">
              {!agent ? t("agents.newDraftHint") : agent.version ? t(agent.draft ? "agents.usingVersionDraft" : "agents.usingVersion", { n: agent.version }) : t("agents.notPublishedHint")}
            </p>
          </div>
          {agent && agent.draft && (
            <button
              className="btn-primary shrink-0"
              disabled={busy || dirty}
              title={dirty ? t("agents.saveDraftFirst") : ""}
              onClick={() =>
                void ask(agent.version ? t("agents.publishDraftConfirm") : t("agents.publishAgentConfirm"), { confirmLabel: t("agents.publish") }).then((ok) => {
                  if (ok) void run(() => publish({ agentId: agent._id }), t("agents.published"));
                })
              }
            >
              {agent.version ? t("agents.publishDraft") : t("agents.publish")}
            </button>
          )}
          {actions.length > 0 && <Menu label={t("agents.options")} items={actions} />}
        </div>
        {agent && (agent.member || making) && <MemberBox agent={agent} onDone={() => setMaking(false)} />}
        {agent && (
          <nav className="tabs">
            {(
              [
                ["setup", "agents.tab.setup"],
                ["test", "agents.tab.test"],
                ["versions", "agents.tab.versions"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} className={tab === k ? "tab-active" : "tab"} onClick={() => setTab(k)}>
                {t(label)}
              </button>
            ))}
          </nav>
        )}
      </div>

      {tab === "setup" && (
        <>
          <div className="px-5 pt-5">
            <AiDraft form={form} onDraft={(d) => setForm((f) => ({ ...f, ...d, modelRole: f.modelRole ?? "main" }))} onError={setError} onNote={setNote} />
            <Section title={t("agents.basics")}>
              <label className="block text-sm">
                <span className="label">{t("common.name")}</span>
                <input className="input w-full" value={form.name} maxLength={80} onChange={(e) => set("name", e.target.value)} placeholder={t("agents.namePlaceholder")} />
              </label>
              <label className="block text-sm">
                <span className="label">{t("agents.whenUsed")}</span>
                <textarea className="textarea w-full" rows={2} dir="auto" value={form.description} maxLength={500} onChange={(e) => set("description", e.target.value)} placeholder={t("agents.whenUsedPlaceholder")} />
                <span className="mt-1 block text-xs text-faint">{t("agents.whenUsedHint")}</span>
              </label>
            </Section>

            <Section title={t("agents.instructions")} hint={t("agents.instructionsHint")}>
              <textarea className="textarea min-h-44 w-full leading-7" dir="auto" value={form.instructions} maxLength={8000} onChange={(e) => set("instructions", e.target.value)} placeholder={t("agents.instructionsPlaceholder")} />
            </Section>

            <Section title={t("agents.tools")} hint={t("agents.toolsHint")}>
              <Choice
                value={form.toolMode ?? "custom"}
                onChange={(v) => set("toolMode", v)}
                options={[
                  { value: "all", title: t("agents.toolMode.all"), detail: t("agents.toolMode.allDetail"), badge: t("agents.recommended") },
                  { value: "custom", title: t("agents.toolMode.custom"), detail: t("agents.toolMode.customDetail") },
                ]}
              />
              <ToolList form={form} onChange={(tools) => set("allowedTools", tools)} />
            </Section>

            <Section title={t("agents.answer")}>
              <Choice
                value={form.grounding ?? "documents"}
                onChange={(v) => set("grounding", v)}
                options={[
                  { value: "open", title: t("agents.grounding.open"), detail: t("agents.grounding.openDetail") },
                  { value: "documents", title: t("agents.grounding.documents"), detail: t("agents.grounding.documentsDetail") },
                ]}
              />
            </Section>

            <Section title={t("agents.where")} hint={t("agents.whereHint")}>
              <Choice value={form.dataScope} onChange={(v) => set("dataScope", v)} options={SCOPES.map((s) => ({ value: s.value, title: t(s.title), detail: t(s.detail) }))} />
            </Section>

            <Advanced form={form} set={set} />
          </div>

          <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-b-[inherit] border-t border-line bg-surface/95 px-5 py-3 backdrop-blur">
            {error ? <p className="min-w-0 flex-1 text-sm text-negative">{error}</p> : note ? <p className="min-w-0 flex-1 text-sm text-positive">{note}</p> : <p className="min-w-0 flex-1 text-xs text-muted">{dirty ? t("agents.unsaved") : agent?.draft ? t("agents.draftSavedHint") : t("agents.noChanges")}</p>}
            {!agent ? (
              <button className="btn-primary" disabled={busy || !form.name.trim()} onClick={() => void run(async () => onCreated((await create({ config: form as any })) as string), t("agents.savedAsDraft"))}>
                {t("agents.saveAsDraft")}
              </button>
            ) : (
              <>
                <button className="btn-secondary" disabled={busy || !dirty} onClick={() => void run(() => saveDraft({ agentId: agent._id, config: form as any }), t("agents.draftSaved"))}>
                  {t("agents.saveDraft")}
                </button>
                <button
                  className="btn-primary"
                  disabled={busy || (!dirty && !agent.draft)}
                  title={!dirty && !agent.draft ? t("agents.nothingToPublish") : ""}
                  onClick={() =>
                    void ask(t("agents.savePublishConfirm"), { confirmLabel: t("agents.savePublish") }).then((ok) => {
                      if (ok)
                        void run(async () => {
                          if (dirty) await saveDraft({ agentId: agent._id, config: form as any });
                          await publish({ agentId: agent._id });
                        }, t("agents.published"));
                    })
                  }
                >
                  {t("agents.savePublish")}
                </button>
              </>
            )}
          </div>
        </>
      )}
      {agent && tab === "test" && (
        <div className="p-5">
          <TestPanel agent={agent} />
        </div>
      )}
      {agent && tab === "versions" && (
        <div className="p-5">
          <History agentId={agent._id} />
        </div>
      )}
    </div>
  );
}

/** «صمّم / حسّن بالذكاء الاصطناعي»: fills the form only; nothing is saved or published. */
/**
 * plans/21: a member agent («وكيل») has its own account, joins spaces, takes tasks, and every
 * write it wants waits for its responsible person. Here the admin makes one and picks that person.
 */
function MemberBox({ agent, onDone }: { agent: AgentRow; onDone: () => void }) {
  const people = useQuery(api.admin.users);
  const makeMember = useMutation(api.agentMembers.makeMember);
  const setResponsible = useMutation(api.agentMembers.setResponsible);
  const [who, setWho] = useState<string>(agent.member?.responsibleId ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = (people ?? []).filter((p) => p.status === "active");
  const save = async () => {
    if (!who) return;
    setBusy(true);
    setError("");
    try {
      if (agent.member) await setResponsible({ agentId: agent._id, responsibleId: who as any });
      else await makeMember({ agentId: agent._id, responsibleId: who as any });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-line bg-active/40 p-3 text-sm">
      {agent.member ? (
        <p className="mb-2">
          {t("agents.member.is")}{" "}
          <a className="link" href={`#/agent/${agent._id}`}>
            {t("agents.member.page")}
          </a>
        </p>
      ) : (
        <p className="mb-2">{t("agents.member.about")}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-muted" htmlFor={`resp-${agent._id}`}>
          {t("agents.member.responsible")}
        </label>
        <select id={`resp-${agent._id}`} className="input h-9 w-auto min-w-48" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">{t("agents.member.pick")}</option>
          {active.map((p) => (
            <option key={p._id} value={p._id}>
              {p.name ?? p.email}
            </option>
          ))}
        </select>
        <button className="btn-primary h-9" disabled={busy || !who || who === agent.member?.responsibleId} onClick={() => void save()}>
          {agent.member ? t("common.save") : t("agents.makeMember")}
        </button>
        {!agent.member && (
          <button className="btn-ghost h-9" onClick={onDone}>
            {t("common.cancel")}
          </button>
        )}
      </div>
      {error && <p className="alert-negative mt-2">{error}</p>}
    </div>
  );
}

function AiDraft({ form, onDraft, onError, onNote }: { form: Config; onDraft: (d: Partial<Config>) => void; onError: (e: string) => void; onNote: (n: string) => void }) {
  const draftWithAI = useAction(api.agentDrafts.draftWithAI);
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const improving = !!form.instructions.trim();
  const go = async () => {
    setBusy(true);
    onError("");
    try {
      const d = await draftWithAI({ goal, ...(improving ? { current: { name: form.name, description: form.description, instructions: form.instructions, allowedTools: form.toolMode === "all" ? [] : form.allowedTools } } : {}) });
      onDraft(d as Partial<Config>);
      setGoal("");
      onNote(t("agents.ai.note"));
    } catch (e) {
      onError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-5 flex items-center gap-2 rounded-xl border border-line bg-sunken p-1.5 ps-3 focus-within:border-primary">
      <Icon name="bot" size={17} className="shrink-0 text-primary" />
      <input
        className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
        value={goal}
        dir="auto"
        onChange={(e) => setGoal(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (goal.trim() || improving) && !busy && void go()}
        placeholder={improving ? t("agents.ai.improvePlaceholder") : t("agents.ai.designPlaceholder")}
        aria-label={t("agents.ai.label")}
      />
      <button className="btn-primary shrink-0" disabled={busy || (!goal.trim() && !improving)} onClick={() => void go()}>
        {busy ? t("agents.ai.writing") : improving ? t("agents.ai.improve") : t("agents.ai.design")}
      </button>
    </div>
  );
}

/** The registry, grouped: reads run directly, writes are proposed or run by tier. */
function ToolList({ form, onChange }: { form: Config; onChange: (tools: string[]) => void }) {
  const tools = useQuery(api.agents.toolRegistry);
  if (!tools) return null;
  const all = (form.toolMode ?? "custom") === "all";
  const groups = [
    { title: t("agents.tools.read"), hint: t("agents.tools.readHint"), items: tools.filter((x) => !x.requiresConfirmation) },
    { title: t("agents.tools.write"), hint: t("agents.tools.writeHint"), items: tools.filter((x) => x.requiresConfirmation) },
  ];
  const on = (n: string) => all || form.allowedTools.includes(n);
  return (
    <div className={`grid gap-3 @2xl:grid-cols-2 ${all ? "opacity-60" : ""}`}>
      {groups.map((g) => (
        <div key={g.title} className="rounded-xl border border-line">
          <div className="border-b border-rule px-3 py-2">
            <div className="text-xs font-medium">{g.title}</div>
            <div className="text-[11px] leading-4 text-faint">{g.hint}</div>
          </div>
          <ul className="divide-y divide-rule">
            {g.items.map((t) => (
              <li key={t.name}>
                <label className={`flex items-center gap-2.5 px-3 py-2 text-sm ${all ? "" : "cursor-pointer hover:bg-sunken"}`} title={t.description}>
                  <input
                    type="checkbox"
                    disabled={all}
                    checked={on(t.name)}
                    onChange={() => onChange(form.allowedTools.includes(t.name) ? form.allowedTools.filter((x) => x !== t.name) : [...form.allowedTools, t.name])}
                  />
                  <span className="min-w-0">{t.label.replace(/…$/, "")}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Advanced({ form, set }: { form: Config; set: <K extends keyof Config>(k: K, v: Config[K]) => void }) {
  const sharedSpaces = useQuery(api.admin.spaces);
  const toggleSpace = (id: string) =>
    set("visibility", { kind: "spaces", spaceIds: form.visibility.spaceIds.includes(id) ? form.visibility.spaceIds.filter((s) => s !== id) : [...form.visibility.spaceIds, id] });
  return (
    <details className="group border-t border-rule py-5">
      <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
        <Icon name="down" size={14} className="text-muted transition-transform group-open:rotate-180" />
        {t("agents.advanced")}
        <span className="meta font-normal">
          {form.modelRole === "main" ? t("agents.model.main") : t("agents.model.fast")} · {tn("agents.count.rounds", form.maxSteps)} · {form.visibility.kind === "workspace" ? t("agents.wholeWorkspaceShort") : tn("agents.count.spaces", form.visibility.spaceIds.length)}
        </span>
      </summary>
      <div className="mt-4 space-y-4">
        <div className="grid gap-3 @lg:grid-cols-2">
          <label className="text-sm">
            <span className="label">{t("agents.model")}</span>
            <select className="input w-full" value={form.modelRole} onChange={(e) => set("modelRole", e.target.value as Config["modelRole"])}>
              <option value="main">{t("agents.model.mainOption")}</option>
              <option value="fast">{t("agents.model.fastOption")}</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="label">{t("agents.maxSteps")}</span>
            <input className="input num w-full" type="number" min={1} max={20} value={form.maxSteps} onChange={(e) => set("maxSteps", Number(e.target.value))} />
          </label>
        </div>
        {form.modelRole === "main" && (
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={!!form.lightRouting} onChange={(e) => set("lightRouting", e.target.checked || undefined)} />
            <span>
              {t("agents.lightRouting")}
              <span className="block text-xs text-muted">{t("agents.lightRoutingHint")}</span>
            </span>
          </label>
        )}
        <div className="space-y-2 text-sm">
          <span className="label">{t("agents.whoFor")}</span>
          <Choice
            value={form.visibility.kind}
            onChange={(k) => set("visibility", { kind: k, spaceIds: k === "workspace" ? [] : form.visibility.spaceIds })}
            options={[
              { value: "workspace", title: t("agents.vis.workspace"), detail: t("agents.vis.workspaceDetail") },
              { value: "spaces", title: t("agents.vis.spaces"), detail: t("agents.vis.spacesDetail") },
            ]}
          />
          {form.visibility.kind === "spaces" && (
            <div className="flex flex-wrap gap-2">
              {sharedSpaces?.map((sp) => (
                <label key={sp._id} className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${form.visibility.spaceIds.includes(sp._id) ? "border-primary bg-primary-soft" : "border-line"}`}>
                  <input type="checkbox" className="sr-only" checked={form.visibility.spaceIds.includes(sp._id)} onChange={() => toggleSpace(sp._id)} />
                  {form.visibility.spaceIds.includes(sp._id) && <Icon name="check" size={12} />}
                  {sp.name}
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
    </details>
  );
}

/** «التجربة»: the draft (or the published version if there is no draft) on the admin's questions. */
function TestPanel({ agent }: { agent: AgentRow }) {
  const results = useQuery(api.agents.testResults, { agentId: agent._id });
  const setQuestions = useMutation(api.agents.setTestQuestions);
  const runTests = useMutation(api.agents.runTests);
  const [text, setText] = useState(agent.testQuestions.join("\n"));
  const [error, setError] = useState("");
  const saved = text.split("\n").map((q) => q.trim()).filter(Boolean);
  const dirty = JSON.stringify(saved) !== JSON.stringify(agent.testQuestions);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{agent.draft ? t("agents.test.draft") : t("agents.test.live")}</p>
      <textarea className="textarea min-h-28 w-full" dir="auto" placeholder={t("agents.test.placeholder")} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex gap-2">
        <button className="btn-secondary" disabled={!dirty} onClick={() => void setQuestions({ agentId: agent._id, questions: saved }).catch((e) => setError(errorText(e)))}>
          {t("agents.test.save")}
        </button>
        <button
          className="btn-primary"
          disabled={dirty || !agent.testQuestions.length}
          title={dirty ? t("agents.test.saveFirst") : ""}
          onClick={() => {
            setError("");
            void runTests({ agentId: agent._id }).catch((e) => setError(errorText(e)));
          }}
        >
          <Icon name="play" size={14} /> {t("agents.test.run")}
        </button>
      </div>
      {error && <p className="alert-negative">{error}</p>}
      <div className="space-y-2">
        {results?.map((r) => (
          <div key={r.threadId} className="rounded-xl border border-line p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.question}</span>
              <span className="meta ms-auto">{formatDate(r.at)}</span>
            </div>
            {r.toolRuns.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {r.toolRuns.map((tr, i) => (
                  <span key={i} className={tr.ok ? "badge" : "badge-negative"} title={tr.summary}>
                    {tr.name}
                    {tr.ok ? "" : ` · ${t("agents.test.refused")}`}
                  </span>
                ))}
              </div>
            )}
            {r.answer && <div className="mt-2 whitespace-pre-wrap leading-7 text-muted">{r.answer}</div>}
            {r.error && <div className="mt-2 text-negative">{r.error}</div>}
            {r.citations.length > 0 && <div className="meta mt-2">{t("agents.test.sources", { list: joinList(r.citations.map((c) => `[${c.n}] ${c.fileName}`)) })}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function History({ agentId }: { agentId: string }) {
  const versions = useQuery(api.agents.versions, { agentId });
  const revert = useMutation(api.agents.revert);
  const [error, setError] = useState("");
  if (!versions) return null;
  if (!versions.length) return <p className="text-sm text-muted">{t("agents.history.none")}</p>;
  return (
    <div className="space-y-2">
      {error && <p className="alert-negative">{error}</p>}
      <ol className="space-y-2">
        {versions.map((v) => {
          const cfg = v.config as Config;
          return (
            <li key={v.version} className="rounded-xl border border-line p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t("agents.version", { n: v.version })}</span>
                {v.current && <span className="badge-primary">{t("agents.history.current")}</span>}
                {v.revertedFrom !== null && <span className="meta">{t("agents.history.from", { n: v.revertedFrom })}</span>}
                <span className="meta">
                  {formatDate(v.publishedAt)} · {v.publishedBy ?? "—"} · {cfg.toolMode === "all" ? t("agents.toolMode.all") : tn("agents.count.tools", cfg.allowedTools.length)}
                </span>
                {!v.current && (
                  <button className="btn-ghost ms-auto text-xs" onClick={() => void ask(t("agents.history.revertConfirm", { n: v.version })).then((ok) => { if (ok) void revert({ agentId, version: v.version }).catch((e) => setError(errorText(e))); })}>
                    {t("agents.history.revert")}
                  </button>
                )}
              </div>
              <details className="mt-1">
                <summary className="meta cursor-pointer">{t("agents.instructions")}</summary>
                <pre className="mt-1 whitespace-pre-wrap font-[inherit] text-xs leading-6 text-muted">{cfg.instructions || "—"}</pre>
              </details>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
