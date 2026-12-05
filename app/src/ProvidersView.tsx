// «مزوّدو النماذج» (admin console): the model servers, and which model plays each role.
// Backend: onebase/providers.ts. API keys are write-only: the page shows only whether one is set.

import { useState } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate } from "./lib";
import { Icon } from "./icons";
import { ask, EmptyState, Menu, PageHeader, tell } from "./ui";
import { joinList, say, t, tn, tx, type Key } from "./i18n";

type Role = "main" | "fast" | "vision" | "decide";
const ROLES: { key: Role; title: Key; detail: Key; short: Key }[] = [
  { key: "main", title: "providers.role.main", detail: "providers.role.mainDetail", short: "providers.role.mainShort" },
  { key: "fast", title: "providers.role.fast", detail: "providers.role.fastDetail", short: "providers.role.fastShort" },
  { key: "vision", title: "providers.role.vision", detail: "providers.role.visionDetail", short: "providers.role.visionShort" },
  { key: "decide", title: "providers.role.decide", detail: "providers.role.decideDetail", short: "providers.role.decideShort" },
];
/**
 * What a model can do (onebase/lib/modelServers.ts, from the server's list on «افحص»): it orders and
 * filters each role's picker; trying the model before saving is what decides.
 */
type Kind = "chat" | "vision" | "decide" | "embed" | "rerank" | "audio" | "media";
const KIND_TAG: Partial<Record<Kind, Key>> = { vision: "providers.kind.vision", decide: "providers.kind.decide", embed: "providers.kind.embed", rerank: "providers.kind.rerank", audio: "providers.kind.audio", media: "providers.kind.media" };
function kindsOf(p: { modelInfo: { id: string; kinds: string[] }[] } | undefined, model: string): Kind[] {
  const known = p?.modelInfo.find((x) => x.id === model)?.kinds as Kind[] | undefined;
  if (known?.length) return known;
  const m = model.toLowerCase();
  if (/embed|bge-|e5-|gte-|nomic-embed|minilm/.test(m)) return ["embed"];
  if (/rerank/.test(m)) return ["rerank"];
  if (/tts|whisper|speech|phonon|audar/.test(m)) return ["audio"];
  if (/ltx|diffusion|sdxl|flux/.test(m)) return ["media"];
  return ["chat"];
}
function fits(kinds: Kind[], role: Role | "embed") {
  if (role === "embed") return kinds.includes("embed");
  if (role === "decide") return kinds.includes("decide") || kinds.includes("chat");
  return kinds.includes("chat");
}
/** The models of a provider that can be tried for a role, the most fitting first. */
function modelsFor(p: Provider | undefined, role: Role | "embed"): string[] {
  if (!p) return [];
  const best = (m: string) => {
    const k = kindsOf(p, m);
    return (role === "decide" && k.includes("decide")) || (role === "vision" && k.includes("vision")) ? 0 : 1;
  };
  return p.models.filter((m) => fits(kindsOf(p, m), role)).sort((a, b) => best(a) - best(b));
}
const tagsOf = (p: Provider | undefined, m: string) => kindsOf(p, m).map((k) => KIND_TAG[k]).filter((k): k is Key => !!k).map((k) => t(k));

const PRESETS: { label?: string; labelKey?: Key; url: string }[] = [
  { label: "llama.cpp / Unsloth", url: "http://localhost:8080/v1" },
  { label: "Ollama", url: "http://localhost:11434/v1" },
  { label: "LM Studio", url: "http://localhost:1234/v1" },
  { label: "vLLM", url: "http://localhost:8000/v1" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { labelKey: "providers.preset.openai", url: "https://api.example.com/v1" },
];
const presetLabel = (p: (typeof PRESETS)[number]) => (p.labelKey ? t(p.labelKey) : p.label!);

type Data = NonNullable<ReturnType<typeof useQuery<typeof api.providers.list>>>;
type Provider = Data["providers"][number];

export function ProvidersView() {
  const data = useQuery(api.providers.list);
  const [editing, setEditing] = useState<Provider | "new" | null>(null);
  const [error, setError] = useState("");

  return (
    <div>
      <PageHeader
        title={t("providers.title")}
        subtitle={t("providers.subtitle")}
        actions={
          editing === null && (
            <button className="btn-primary" onClick={() => setEditing("new")}>
              <Icon name="plus" /> {t("providers.new")}
            </button>
          )
        }
      />
      {error && <p className="alert-negative mb-4">{error}</p>}
      {data === undefined ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : (
        <div className="space-y-8">
          <section>
            <h2 className="section-title mb-3">{t("providers.roles")}</h2>
            <div className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-4">
              {ROLES.map((r) => (
                <RoleCard key={r.key} role={r} data={data} onError={setError} />
              ))}
              <EmbedCard data={data} onError={setError} />
            </div>
            {data.embed.mismatch && <ReindexBanner indexedWith={data.embed.indexedWith} onError={setError} />}
          </section>

          <Decisions data={data} onError={setError} />

          <section>
            <h2 className="section-title mb-3">{t("providers.providers")}</h2>
            {editing && <ProviderForm key={editing === "new" ? "new" : editing._id} provider={editing === "new" ? null : editing} onDone={() => setEditing(null)} />}
            {data.providers.length === 0 && !editing ? (
              <EmptyState icon="chip" title={t("providers.empty.title")} action={<button className="btn-primary" onClick={() => setEditing("new")}>{t("providers.empty.action")}</button>}>
                {t("providers.empty.body")}
              </EmptyState>
            ) : (
              <ul className="space-y-2">
                {data.providers.map((p) => (
                  <ProviderRow key={p._id} p={p} roles={data.roles} data={data} onEdit={() => setEditing(p)} onError={setError} />
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

const DECISIONS: { key: "route" | "cite" | "guard"; title: Key; detail: Key }[] = [
  { key: "route", title: "providers.decision.route", detail: "providers.decision.routeDetail" },
  { key: "cite", title: "providers.decision.cite", detail: "providers.decision.citeDetail" },
  { key: "guard", title: "providers.decision.guard", detail: "providers.decision.guardDetail" },
];

/** plans/12: each decision can be turned off, which returns it to the code it replaced. */
function Decisions({ data, onError }: { data: Data; onError: (e: string) => void }) {
  const setDecision = useMutation(api.providers.setDecision);
  return (
    <section>
      <h2 className="section-title mb-1">{t("providers.decisions.title")}</h2>
      <p className="mb-3 text-xs text-muted">{t("providers.decisions.hint")}</p>
      <ul className="card divide-y divide-rule">
        {DECISIONS.map((d) => (
          <li key={d.key} className="flex items-start gap-3 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t(d.title)}</p>
              <p className="text-xs text-muted">{t(d.detail)}</p>
            </div>
            <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={data.decisions[d.key]}
                onChange={(e) => {
                  onError("");
                  setDecision({ kind: d.key, on: e.target.checked }).catch((x) => onError(errorText(x)));
                }}
              />
              {data.decisions[d.key] ? t("providers.on") : t("providers.off")}
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RoleCard({ role, data }: { role: (typeof ROLES)[number]; data: Data; onError: (e: string) => void }) {
  const setRole = useMutation(api.providers.setRole);
  const tryRole = useAction(api.providers.tryRole);
  const cur = data.roles[role.key];
  const env = data.env[role.key];
  const [providerId, setProviderId] = useState<string>(cur?.providerId ?? "");
  const [model, setModel] = useState(cur?.model ?? "");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const p = data.providers.find((x) => x._id === (open ? providerId : cur?.providerId));
  const options = modelsFor(p, role.key);
  const save = async () => {
    setError("");
    setBusy(true);
    try {
      if (providerId) await tryRole({ role: role.key, providerId, model });
      else await setRole({ role: role.key, providerId: null });
      setOpen(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card p-4">
      <p className="font-medium">{t(role.title)}</p>
      <p className="text-xs text-muted">{t(role.detail)}</p>
      {!open ? (
        <>
          <p className="mt-3 truncate text-sm" dir="auto">
            {cur && p ? (
              <>
                <span className="font-medium">{cur.model}</span> <span className="text-muted">· {p.name}</span>
              </>
            ) : role.key === "decide" && data.decideFollowsFast ? (
              <span className="text-muted">{t("providers.sameAsFast")}</span>
            ) : env.configured ? (
              <>
                <span className="font-medium" dir="ltr">
                  {env.model}
                </span>{" "}
                <span className="text-muted">· {t("providers.serverSettings")}</span>
              </>
            ) : (
              <span className="text-negative">{t("providers.notSet")}</span>
            )}
          </p>
          <button
            className="btn-ghost mt-2 h-8 px-2 text-xs"
            onClick={() => {
              setProviderId(cur?.providerId ?? "");
              setModel(cur?.model ?? "");
              setError("");
              setOpen(true);
            }}
          >
            {t("providers.change")}
          </button>
        </>
      ) : (
        <div className="mt-3 space-y-2">
          <select className="input w-full text-sm" value={providerId} onChange={(e) => (setProviderId(e.target.value), setModel(""), setError(""))}>
            <option value="">{env.configured ? t("providers.serverSettingsWith", { model: env.model ?? "" }) : t("providers.serverSettings")}</option>
            {data.providers
              .filter((x) => x.enabled)
              .map((x) => (
                <option key={x._id} value={x._id}>
                  {x.name}
                </option>
              ))}
          </select>
          {providerId &&
            (options.length ? (
              <select className="input w-full text-sm" dir="ltr" value={model} onChange={(e) => (setModel(e.target.value), setError(""))}>
                <option value="">{t("providers.pickModel")}</option>
                {options.map((m) => (
                  <option key={m} value={m}>
                    {m}
                    {tagsOf(p, m).length ? ` · ${joinList(tagsOf(p, m))}` : ""}
                  </option>
                ))}
              </select>
            ) : p?.models.length ? (
              <p className="text-xs text-negative">{t("providers.noFit")}</p>
            ) : (
              <input className="input w-full text-sm" dir="ltr" placeholder={t("providers.modelName")} value={model} onChange={(e) => setModel(e.target.value)} />
            ))}
          {providerId && <p className="text-[11px] leading-4 text-muted">{role.key === "vision" ? t("providers.tryImage") : t("providers.tryShort")}</p>}
          {error && <p className="text-xs leading-5 text-negative">{error}</p>}
          <div className="flex gap-2">
            <button className="btn-primary h-8 text-xs" disabled={busy || (!!providerId && !model.trim())} onClick={() => void save()}>
              {busy ? t("providers.trying") : providerId ? t("providers.trySave") : t("common.save")}
            </button>
            <button className="btn-ghost h-8 text-xs" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ProviderRow({ p, roles: roles_, data: data_, onEdit, onError }: { p: Provider; roles: Data["roles"]; data: Data; onEdit: () => void; onError: (e: string) => void }) {
  const check = useAction(api.providers.check);
  const save = useMutation(api.providers.save);
  const remove = useMutation(api.providers.remove);
  const tryRole = useAction(api.providers.tryRole);
  const setEmbedding = useAction(api.providers.setEmbedding);
  const [busy, setBusy] = useState(false);
  const [showModels, setShowModels] = useState(false);
  const [filter, setFilter] = useState("");
  const used = ROLES.filter((r) => roles_[r.key]?.providerId === p._id).map((r) => t(r.title));
  const run = async (fn: () => Promise<unknown>) => {
    onError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      onError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="card p-4">
     <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${p.enabled ? "bg-active" : "bg-sunken text-faint"}`}>
        <Icon name="chip" size={16} />
      </span>
      <div className="min-w-56 flex-1">
        <p className="flex flex-wrap items-center gap-1.5 font-medium">
          {p.name}
          {!p.enabled && <span className="badge">{t("status.disabled")}</span>}
          {used.map((u) => (
            <span key={u} className="badge-primary">
              {u}
            </span>
          ))}
        </p>
        <p className="truncate text-xs text-muted" dir="ltr">
          {p.baseUrl}
          {p.hasKey ? " · 🔑" : ""}
          {p.flavorLabel ? ` · ${say(p.flavorLabel)}` : ""}
        </p>
        <p className="mt-0.5 text-xs">
          {!p.lastCheck ? (
            <span className="text-muted">{t("providers.notChecked")}</span>
          ) : p.lastCheck.ok ? (
            <span className="text-positive">
              {t("providers.on")} · {formatDate(p.lastCheck.at)}
            </span>
          ) : (
            <span className="text-negative">
              {say(p.lastCheck.error)} · {formatDate(p.lastCheck.at)}
            </span>
          )}
        </p>
      </div>
      {p.models.length > 0 && (
        <button className="btn-ghost h-8 text-xs" aria-expanded={showModels} onClick={() => setShowModels(!showModels)}>
          {t("providers.models")} <span className="num">{p.models.length}</span> <Icon name={showModels ? "up" : "down"} size={14} />
        </button>
      )}
      <button className="btn-secondary h-8 text-xs" disabled={busy} onClick={() => void run(() => check({ providerId: p._id }))}>
        {busy ? t("providers.checking") : t("providers.check")}
      </button>
      <Menu
        label={t("providers.optionsFor", { name: p.name })}
        items={[
          { label: t("common.edit"), icon: "pencil", onSelect: onEdit },
          { label: p.enabled ? t("providers.disable") : t("providers.enable"), icon: p.enabled ? "pause" : "play", onSelect: () => void run(() => save({ providerId: p._id, name: p.name, baseUrl: p.baseUrl, enabled: !p.enabled })) },
          "divider",
          {
            label: t("common.delete"),
            icon: "x",
            danger: true,
            onSelect: () =>
              void ask(t("providers.deleteConfirm", { name: p.name }), { danger: true, confirmLabel: t("common.delete") }).then((ok) => {
                if (ok) void run(() => remove({ providerId: p._id }));
              }),
          },
        ]}
      />
     </div>
      {showModels && (
        <div className="mt-3 border-t border-rule pt-3">
          {p.models.length > 8 && <input className="input mb-2 h-8 w-full max-w-xs text-sm" dir="ltr" placeholder={t("providers.searchModels")} value={filter} onChange={(e) => setFilter(e.target.value)} />}
          <ul className="grid gap-1 @2xl:grid-cols-2">
            {p.models
              .filter((m) => !filter || m.toLowerCase().includes(filter.toLowerCase()))
              .map((m) => {
                const roles = ROLES.filter((r) => roles_[r.key]?.providerId === p._id && roles_[r.key]?.model === m);
                return (
                  <li key={m} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-active">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" dir="ltr" title={m}>
                      {m}
                    </span>
                    {roles.map((r) => (
                      <span key={r.key} className="badge-primary">
                        {t(r.short)}
                      </span>
                    ))}
                    {data_.embed.choice?.providerId === p._id && data_.embed.choice.model === m && <span className="badge-primary">{t("providers.embedBadge")}</span>}
                    {tagsOf(p, m).map((tag) => (
                      <span key={tag} className="badge">
                        {tag}
                      </span>
                    ))}
                    {p.enabled && kindsOf(p, m).includes("embed") && (
                      <Menu
                        label={t("providers.useModel", { model: m })}
                        items={[
                          {
                            label: t("providers.useForEmbed"),
                            icon: "check" as const,
                            disabled: data_.embed.choice?.providerId === p._id && data_.embed.choice.model === m,
                            onSelect: () =>
                              void run(async () => {
                                const r = await setEmbedding({ providerId: p._id, model: m });
                                if (r.needsReindex) await tell(t("providers.embedChanged"), t("providers.embedChangedBody"));
                              }),
                          },
                        ]}
                      />
                    )}
                    {p.enabled && ROLES.some((r) => fits(kindsOf(p, m), r.key)) && (
                      <Menu
                        label={t("providers.useModel", { model: m })}
                        items={ROLES.filter((r) => fits(kindsOf(p, m), r.key)).map((r) => ({
                          label: t("providers.tryAs", { role: t(r.title) }),
                          icon: "check" as const,
                          disabled: roles.some((x) => x.key === r.key),
                          onSelect: () => void run(() => tryRole({ role: r.key, providerId: p._id, model: m })),
                        }))}
                      />
                    )}
                  </li>
                );
              })}
          </ul>
        </div>
      )}
    </li>
  );
}

function ProviderForm({ provider, onDone }: { provider: Provider | null; onDone: () => void }) {
  const save = useMutation(api.providers.save);
  const check = useAction(api.providers.check);
  const [form, setForm] = useState({ name: provider?.name ?? "", baseUrl: provider?.baseUrl ?? "", apiKey: "", clearKey: false });
  const [error, setError] = useState("");
  const [savedButFailed, setSavedButFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError("");
    setSavedButFailed(false);
    try {
      const id = (await save({ providerId: provider?._id, name: form.name, baseUrl: form.baseUrl, apiKey: form.apiKey || undefined, clearKey: form.clearKey, enabled: provider?.enabled ?? true })) as string;
      const r = await check({ providerId: id });
      if (!r.ok) {
        setError(t("providers.savedCheckFailed", { error: say(r.error) }));
        setSavedButFailed(true);
      }
      else onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card mb-4 space-y-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="font-medium">{provider ? t("providers.editNamed", { name: provider.name }) : t("providers.new")}</p>
      {!provider && (
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button type="button" key={p.url} className="h-7 rounded-full border border-line px-3 text-xs hover:border-control" onClick={() => setForm((f) => ({ ...f, name: f.name || presetLabel(p), baseUrl: p.url }))}>
              {presetLabel(p)}
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="label">{t("common.name")}</span>
          <input className="input w-full" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t("providers.namePlaceholder")} required />
        </label>
        <label className="block text-sm">
          <span className="label">{t("providers.address")}</span>
          <input className="input w-full" dir="ltr" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="http://10.0.0.5:8000/v1" required />
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className="label">{t("providers.apiKey")} {provider?.hasKey && <span className="text-xs text-muted">{t("providers.keySaved")}</span>}</span>
          <input className="input w-full" dir="ltr" type="password" autoComplete="off" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder={provider?.hasKey ? "••••••••" : t("providers.optional")} />
          {provider?.hasKey && (
            <label className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={form.clearKey} onChange={(e) => setForm({ ...form, clearKey: e.target.checked })} /> {t("providers.clearKey")}
            </label>
          )}
          <span className="mt-1 block text-xs text-faint">{t("providers.keyHint")}</span>
        </label>
      </div>
      {error && <p className="text-sm text-negative">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onDone}>
          {savedButFailed ? t("common.close") : t("common.cancel")}
        </button>
        <button className="btn-primary" disabled={busy}>
          {busy ? t("providers.savingChecking") : t("providers.saveCheck")}
        </button>
      </div>
    </form>
  );
}

function EmbedCard({ data }: { data: Data; onError: (e: string) => void }) {
  const setEmbedding = useAction(api.providers.setEmbedding);
  const [error, setError] = useState("");
  const cur = data.embed.choice;
  const p = cur ? data.providers.find((x) => x._id === cur.providerId) : null;
  const [open, setOpen] = useState(false);
  const [providerId, setProviderId] = useState<string>(cur?.providerId ?? "");
  const [model, setModel] = useState(cur?.model ?? "");
  const [busy, setBusy] = useState(false);
  const chosen = data.providers.find((x) => x._id === providerId);
  const embedModels = modelsFor(chosen, "embed");
  const save = async () => {
    setError("");
    setBusy(true);
    try {
      const r = await setEmbedding({ providerId: providerId || null, model: providerId ? model : undefined });
      setOpen(false);
      if (r.needsReindex) await tell(t("providers.embedChanged"), t("providers.embedChangedBody"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card p-4">
      <p className="font-medium">{t("providers.embed.title")}</p>
      <p className="text-xs text-muted">{tx("providers.embed.dims", { n: <span className="num">{data.embed.dimensions}</span> })}</p>
      {!open ? (
        <>
          <p className="mt-3 truncate text-sm" dir="auto">
            {cur && p ? (
              <>
                <span className="font-medium">{cur.model}</span> <span className="text-muted">· {p.name}</span>
              </>
            ) : data.embed.env.configured ? (
              <>
                <span className="font-medium" dir="ltr">
                  {data.embed.env.model}
                </span>{" "}
                <span className="text-muted">· {t("providers.serverSettings")}</span>
              </>
            ) : (
              <span className="text-negative">{t("providers.embed.notSet")}</span>
            )}
          </p>
          <button
            className="btn-ghost mt-2 h-8 px-2 text-xs"
            onClick={() => {
              setProviderId(cur?.providerId ?? "");
              setModel(cur?.model ?? "");
              setError("");
              setOpen(true);
            }}
          >
            {t("providers.change")}
          </button>
        </>
      ) : (
        <div className="mt-3 space-y-2">
          <select className="input w-full text-sm" value={providerId} onChange={(e) => (setProviderId(e.target.value), setModel(""), setError(""))}>
            <option value="">{data.embed.env.configured ? t("providers.serverSettingsWith", { model: data.embed.env.model ?? "" }) : t("providers.serverSettings")}</option>
            {data.providers
              .filter((x) => x.enabled)
              .map((x) => (
                <option key={x._id} value={x._id}>
                  {x.name}
                </option>
              ))}
          </select>
          {providerId &&
            (embedModels.length ? (
              <select className="input w-full text-sm" dir="ltr" value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">{t("providers.embed.pick")}</option>
                {embedModels.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            ) : (
              <input className="input w-full text-sm" dir="ltr" placeholder={t("providers.embed.name")} value={model} onChange={(e) => setModel(e.target.value)} />
            ))}
          <p className="text-[11px] leading-4 text-muted">{t("providers.embed.hint", { n: data.embed.dimensions })}</p>
          {error && <p className="text-xs leading-5 text-negative">{error}</p>}
          <div className="flex gap-2">
            <button className="btn-primary h-8 text-xs" disabled={busy || (!!providerId && !model.trim())} onClick={() => void save()}>
              {busy ? t("providers.trying") : t("providers.trySave")}
            </button>
            <button className="btn-ghost h-8 text-xs" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ReindexBanner({ indexedWith, onError }: { indexedWith: string | null; onError: (e: string) => void }) {
  const reindex = useMutation(api.providers.reindex);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-sm">
      <span className="min-w-0 flex-1">
        <span className="font-medium">{indexedWith ? t("providers.reindex.builtWith", { model: indexedWith }) : t("providers.reindex.built")}</span> {t("providers.reindex.body")}
      </span>
      <button
        className="btn-primary h-8 text-xs"
        disabled={busy}
        onClick={() =>
          void ask(t("providers.reindex.confirm"), { confirmLabel: t("providers.reindex.action") }).then(async (ok) => {
            if (!ok) return;
            setBusy(true);
            try {
              const n = await reindex({});
              await tell(t("providers.reindex.started"), t("providers.reindex.queued", { files: tn("count.files", n) }));
            } catch (e) {
              onError(errorText(e));
            } finally {
              setBusy(false);
            }
          })
        }
      >
        {busy ? t("providers.reindex.starting") : t("providers.reindex.action")}
      </button>
    </div>
  );
}
