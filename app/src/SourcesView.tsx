// «الموصّلات» (admin console, plans/21 §5): databases, internal systems (REST), search engines and
// MCP servers the assistant can use with the connect tool. Each connector is a list of tools; the
// admin sets each tool «مسموح دائماً», «يحتاج موافقة» or «محظور» (a group at once, or one by one).
// Backend: onebase/dataSources.ts (the table keeps its old name). Connection strings and auth
// headers are write-only; the list shows them masked. A new connector starts from the short
// directory of general kinds; one that runs as each employee's own account (OAuth,
// onebase/connectorAuth.ts) has its accounts screen: the admin's own, «افصل الجميع», and
// «اربط حساب الوكيل» for member agents.

import { useState } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate, type SpaceInfo } from "./lib";
import { Icon, type IconName } from "./icons";
import { ask, EmptyState, Menu, PageHeader, tell } from "./ui";
import { useConnectAccount } from "./ConnectedAccounts";
import { joinList, say, t, tn, tx, type Key } from "./i18n";

type Kind = "postgres" | "mysql" | "sqlite" | "http" | "search" | "mcp";
const KINDS: { key: Kind; title: Key; detail: Key; icon: IconName; url: string }[] = [
  { key: "postgres", title: "sources.kind.postgres", detail: "sources.kind.database", icon: "database", url: "postgres://onespace:password@db.local:5432/hr" },
  { key: "mysql", title: "sources.kind.mysql", detail: "sources.kind.database", icon: "database", url: "mysql://onespace:password@db.local:3306/erp" },
  { key: "sqlite", title: "sources.kind.sqlite", detail: "sources.kind.sqliteDetail", icon: "database", url: "sqlite:///data/reports.db" },
  { key: "http", title: "sources.kind.http", detail: "sources.kind.httpDetail", icon: "globe", url: "https://hr.internal/api/v1" },
  { key: "search", title: "sources.kind.search", detail: "sources.kind.searchDetail", icon: "search", url: "http://searx.local/search" },
  { key: "mcp", title: "sources.kind.mcp", detail: "sources.kind.mcpDetail", icon: "chip", url: "https://mcp.internal/mcp" },
];
const isDb = (k: Kind) => k === "postgres" || k === "mysql" || k === "sqlite";
type Entry = NonNullable<ReturnType<typeof useQuery<typeof api.dataSources.directory>>>[number];

type Data = NonNullable<ReturnType<typeof useQuery<typeof api.dataSources.list>>>;
type Source = Data["sources"][number];
type Tool = Source["tools"][number];
type Perm = Tool["permission"];
type Group = Tool["group"];

const PERMS: { key: Perm; label: Key; hint: Key }[] = [
  { key: "allow", label: "sources.perm.allow", hint: "sources.perm.allowHint" },
  { key: "ask", label: "sources.perm.ask", hint: "sources.perm.askHint" },
  { key: "block", label: "sources.perm.block", hint: "sources.perm.blockHint" },
];
const GROUPS: { key: Group; title: Key; hint: Key }[] = [
  { key: "read", title: "sources.group.read", hint: "sources.group.readHint" },
  { key: "change", title: "sources.group.change", hint: "sources.group.changeHint" },
  { key: "delete", title: "sources.group.delete", hint: "sources.group.deleteHint" },
];

export function SourcesView({ spaces }: { spaces: SpaceInfo[] }) {
  const data = useQuery(api.dataSources.list);
  const [editing, setEditing] = useState<Source | "new" | Entry | null>(null);
  const [toolsOf, setToolsOf] = useState<string | null>(null);
  const [accountsOf, setAccountsOf] = useState<string | null>(null);
  const [error, setError] = useState("");

  if (editing === "new") return <Directory onPick={(e) => setEditing(e)} onCancel={() => setEditing(null)} />;
  if (editing) {
    const isEntry = "prefill" in editing;
    return <SourceForm key={isEntry ? `new-${editing.id}` : editing._id} source={isEntry ? null : editing} entry={isEntry ? editing : null} onChangeKind={() => setEditing("new")} spaces={spaces} onDone={(id) => (setEditing(null), setToolsOf(id ?? null))} />;
  }
  const showing = toolsOf ? data?.sources.find((s) => s._id === toolsOf) : undefined;
  if (showing) return <ToolsPanel key={showing._id} s={showing} onDone={() => setToolsOf(null)} />;
  const accounts = accountsOf ? data?.sources.find((s) => s._id === accountsOf) : undefined;
  if (accounts) return <AccountsPanel key={accounts._id} s={accounts} onDone={() => setAccountsOf(null)} />;
  return (
    <div>
      <PageHeader
        title={t("sources.title")}
        subtitle={t("sources.subtitle")}
        actions={
          <button className="btn-primary" onClick={() => setEditing("new")}>
            <Icon name="plus" /> {t("sources.new")}
          </button>
        }
      />
      {error && <p className="alert-negative mb-4">{error}</p>}
      {data === undefined ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : data.sources.length === 0 ? (
        <EmptyState icon="database" title={t("sources.empty.title")} action={<button className="btn-primary" onClick={() => setEditing("new")}>{t("sources.empty.action")}</button>}>
          {t("sources.empty.body")}
        </EmptyState>
      ) : (
        <ul className="space-y-2">
          {data.sources.map((s) => (
            <SourceRow key={s._id} s={s} spaces={spaces} onEdit={() => setEditing(s)} onTools={() => setToolsOf(s._id)} onAccounts={() => setAccountsOf(s._id)} onError={setError} />
          ))}
        </ul>
      )}
      <div className="mt-6 rounded-lg bg-sunken p-4 text-xs leading-6 text-muted">
        <p className="font-medium text-ink">{t("sources.safe.title")}</p>
        <ul className="mt-1 list-disc ps-5">
          <li>{t("sources.safe.perms")}</li>
          <li>{t("sources.safe.newTools")}</li>
          <li>{t("sources.safe.db")}</li>
          <li>{t("sources.safe.systems")}</li>
          <li>{t("sources.safe.secrets")}</li>
        </ul>
      </div>
    </div>
  );
}

function SourceRow({ s, spaces, onEdit, onTools, onAccounts, onError }: { s: Source; spaces: SpaceInfo[]; onEdit: () => void; onTools: () => void; onAccounts: () => void; onError: (e: string) => void }) {
  const check = useAction(api.dataSources.check);
  const remove = useMutation(api.dataSources.remove);
  const [busy, setBusy] = useState(false);
  const kind = KINDS.find((k) => k.key === s.kind)!;
  const who = s.visibility.kind === "workspace" ? t("sources.wholeWorkspace") : joinList(s.visibility.spaceIds.map((id) => spaces.find((x) => x._id === id)?.name ?? t("sources.spaceFallback")));
  const waiting = s.tools.filter((x) => x.review).length;
  const count = (p: Perm) => s.tools.filter((x) => !x.review && x.permission === p).length;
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
    <li className="card flex flex-wrap items-start gap-x-4 gap-y-2 p-4">
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${s.enabled ? "bg-active" : "bg-sunken text-faint"}`}>
        <Icon name={kind.icon} size={16} />
      </span>
      <div className="min-w-56 flex-1">
        <p className="flex flex-wrap items-center gap-1.5 font-medium">
          {s.name} <span className="badge">{t(kind.title)}</span>
          {!s.enabled && <span className="badge">{t("status.disabled")}</span>}
          {waiting > 0 && <span className="badge-warning">{tn("sources.count.waiting", waiting)}</span>}
        </p>
        <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted">{s.description}</p>
        <p className="mt-1 text-xs text-muted">
          {t("sources.who", { who, levels: s.levels.length ? joinList(s.levels) : t("sources.noLevel") })}
        </p>
        <p className="mt-0.5 text-xs text-muted">
          {t("sources.toolsLine", { allow: count("allow"), ask: count("ask"), block: count("block") + waiting })}
          {!s.pinnedAt && ` · ${t("sources.checkToSeeAll")}`}
        </p>
        {s.runAs === "person" && (
          <p className="mt-0.5 text-xs text-muted">
            {t("sources.account.each")} · {tn("sources.count.accounts", s.accounts)}
          </p>
        )}
        <p className="mt-0.5 text-xs">
          {!s.lastCheck ? (
            <span className="text-muted">{t("sources.notChecked")}</span>
          ) : s.lastCheck.ok ? (
            <span className="text-positive">{t("sources.connected")} · {formatDate(s.lastCheck.at)}</span>
          ) : (
            <span className="text-negative">
              {say(s.lastCheck.error)} · {formatDate(s.lastCheck.at)}
            </span>
          )}
        </p>
      </div>
      {s.runAs === "person" && (
        <button className="btn-secondary h-8 text-xs" onClick={onAccounts}>
          {t("sources.accounts")}
        </button>
      )}
      <button className="btn-secondary h-8 text-xs" onClick={onTools}>
        {t("sources.toolsPerms")}
      </button>
      <button className="btn-secondary h-8 text-xs" disabled={busy} onClick={() => void run(() => check({ sourceId: s._id }))}>
        {busy ? t("sources.checking") : t("sources.check")}
      </button>
      <Menu
        label={t("sources.optionsFor", { name: s.name })}
        items={[
          { label: t("common.edit"), icon: "pencil", onSelect: onEdit },
          "divider",
          {
            label: t("common.delete"),
            icon: "x",
            danger: true,
            onSelect: () =>
              void ask(t("sources.deleteConfirm", { name: s.name }), { danger: true, confirmLabel: t("common.delete") }).then((ok) => {
                if (ok) void run(() => remove({ sourceId: s._id }));
              }),
          },
        ]}
      />
    </li>
  );
}

/** Three choices side by side: «مسموح دائماً» · «يحتاج موافقة» · «محظور». */
function PermissionPicker({ value, onChange, label, mixed }: { value: Perm | null; onChange: (p: Perm) => void; label: string; mixed?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex shrink-0 overflow-hidden rounded-md border border-line text-xs">
      {PERMS.map((p) => {
        const on = value === p.key && !mixed;
        return (
          <button
            type="button"
            role="radio"
            aria-checked={on}
            key={p.key}
            title={t(p.hint)}
            onClick={() => onChange(p.key)}
            className={`h-8 px-2.5 ${on ? (p.key === "block" ? "bg-negative-soft text-negative" : p.key === "ask" ? "bg-warning-soft text-warning" : "bg-primary-soft text-primary") : "hover:bg-sunken"} ${p.key !== "allow" ? "border-s border-line" : ""}`}
          >
            {t(p.label)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The connector's tools after «افحص», by group, each with its permission. A tool the server added or
 * changed since the last check shows blocked with a note, until the admin sets it here.
 */
function ToolsPanel({ s, onDone }: { s: Source; onDone: () => void }) {
  const setTools = useMutation(api.dataSources.setTools);
  const check = useAction(api.dataSources.check);
  const [edits, setEdits] = useState<Record<string, { permission: Perm; group: Group }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  // What the screen shows: the admin's unsaved choice, else what holds now (a tool under review is blocked).
  const now = (x: Tool) => edits[x.name] ?? { permission: x.review ? ("block" as Perm) : x.permission, group: x.group };
  const set = (names: string[], patch: Partial<{ permission: Perm; group: Group }>) =>
    setEdits((e) => {
      const next = { ...e };
      for (const n of names) {
        const tool = s.tools.find((x) => x.name === n)!;
        next[n] = { ...now(tool), ...e[n], ...patch };
      }
      return next;
    });
  const changed = Object.keys(edits).length;
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      await setTools({ sourceId: s._id, tools: Object.entries(edits).map(([name, x]) => ({ name, permission: x.permission, group: x.group })) });
      setEdits({});
      setNote(t("sources.permsSaved"));
    });
  const recheck = () =>
    run(async () => {
      const r = await check({ sourceId: s._id });
      if (!r.ok) return setError(t("sources.connectFailed", { error: say(r.error) }));
      const fresh = (r.added?.length ?? 0) + (r.changed?.length ?? 0);
      setNote(fresh ? tn("sources.count.freshBlocked", fresh) : t("sources.noToolChange"));
    });
  return (
    <div>
      <button className="btn-ghost mb-3 h-8 px-2 text-sm" onClick={onDone}>
        <Icon name="next" size={14} /> {t("sources.title")}
      </button>
      <PageHeader
        title={t("sources.toolsOf", { name: s.name })}
        subtitle={t("sources.toolsSubtitle")}
        actions={
          <button className="btn-secondary" disabled={busy} onClick={() => void recheck()}>
            {busy ? t("sources.working") : t("sources.checkNow")}
          </button>
        }
      />
      {!s.pinnedAt && <p className="alert-warning mb-4 text-sm">{t("sources.notPinned")}</p>}
      {error && <p className="alert-negative mb-4">{error}</p>}
      {note && <p className="mb-4 text-sm text-positive">{note}</p>}
      <div className="space-y-4">
        {GROUPS.map((g) => {
          const tools = s.tools.filter((x) => now(x).group === g.key);
          if (!tools.length) return null;
          const values = new Set(tools.map((x) => now(x).permission));
          return (
            <section key={g.key} className="card">
              <header className="flex flex-wrap items-center gap-3 border-b border-rule px-4 py-3">
                <div className="min-w-48 flex-1">
                  <h2 className="font-medium">
                    {t(g.title)} <span className="text-xs text-muted num">({tools.length})</span>
                  </h2>
                  <p className="text-xs text-muted">{t(g.hint)}</p>
                </div>
                <span className="text-xs text-muted">{t("sources.all")}</span>
                <PermissionPicker label={t("sources.permOfAll", { name: t(g.title) })} value={values.size === 1 ? [...values][0]! : null} mixed={values.size > 1} onChange={(p) => set(tools.map((x) => x.name), { permission: p })} />
              </header>
              <ul className="divide-y divide-rule">
                {tools.map((tool) => (
                  <li key={tool.name} className="flex flex-wrap items-start gap-3 px-4 py-3">
                    <div className="min-w-56 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        <span dir="auto">{tool.title}</span>
                        {!tool.builtin && (
                          <code className="text-xs text-muted" dir="ltr">
                            {tool.name}
                          </code>
                        )}
                        {tool.undo && <span className="badge">{t("sources.undoable")}</span>}
                      </p>
                      {tool.description && tool.builtin === false && (
                        <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted" dir="auto">
                          {tool.description}
                        </p>
                      )}
                      {tool.review && !edits[tool.name] && (
                        <p className="mt-1 text-xs text-warning" role="status">
                          {tool.review === "new" ? t("sources.review.new") : t("sources.review.changed")}
                        </p>
                      )}
                      {!tool.builtin && (
                        <label className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
                          {t("sources.toolKind")}
                          <select className="input h-7 py-0 text-xs" value={now(tool).group} onChange={(e) => set([tool.name], { group: e.target.value as Group })}>
                            <option value="read">{t("sources.toolKind.read")}</option>
                            <option value="change">{t("sources.toolKind.change")}</option>
                            <option value="delete">{t("sources.toolKind.delete")}</option>
                          </select>
                        </label>
                      )}
                    </div>
                    <PermissionPicker label={t("sources.permOf", { name: tool.title })} value={now(tool).permission} onChange={(p) => set([tool.name], { permission: p })} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {s.tools.length === 0 && <p className="text-sm text-muted">{t("sources.noTools")}</p>}
      </div>
      <div className="sticky bottom-0 mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-rule bg-surface py-3">
        {changed > 0 && <span className="me-auto text-xs text-muted">{tn("sources.count.unsaved", changed)}</span>}
        <button className="btn-ghost" onClick={onDone}>
          {t("common.back")}
        </button>
        <button className="btn-primary" disabled={busy || !changed || !s.pinnedAt} onClick={() => void save()}>
          {t("sources.savePerms")}
        </button>
      </div>
    </div>
  );
}

/** «موصّل جديد»: a short directory of general kinds; the pick pre-fills the form. */
function Directory({ onPick, onCancel }: { onPick: (e: Entry) => void; onCancel: () => void }) {
  const entries = useQuery(api.dataSources.directory);
  return (
    <div>
      <button className="btn-ghost mb-3 h-8 px-2 text-sm" onClick={onCancel}>
        <Icon name="next" size={14} /> {t("sources.title")}
      </button>
      <PageHeader title={t("directory.title")} subtitle={t("directory.subtitle")} />
      {entries === undefined ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {entries.map((e) => (
            <button type="button" key={e.id} onClick={() => onPick(e)} className="card flex items-start gap-3 p-4 text-start hover:border-control">
              <Icon name={e.icon} className="mt-0.5 text-muted" />
              <span>
                <span className="block text-sm font-medium">{t(e.title as Key)}</span>
                <span className="block text-xs text-muted">{t(e.detail as Key)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const PERSON_KINDS: Kind[] = ["http", "search", "mcp"];

function SourceForm({ source, entry, onChangeKind, spaces, onDone }: { source: Source | null; entry: Entry | null; onChangeKind: () => void; spaces: SpaceInfo[]; onDone: (showToolsOf?: string) => void }) {
  const save = useMutation(api.dataSources.save);
  const check = useAction(api.dataSources.check);
  const discover = useAction(api.connectorAuth.discover);
  const callback = useQuery(api.connectorAuth.callbackInfo);
  const shared = spaces.filter((s) => s.kind === "shared");
  const pre = entry?.prefill;
  const [f, setF] = useState({
    kind: (source?.kind ?? pre?.kind ?? "postgres") as Kind,
    name: source?.name ?? "",
    description: source?.description ?? "",
    url: "",
    headerName: source?.headerName ?? pre?.headerName ?? "",
    headerValue: "",
    clearHeader: false,
    paths: (source?.paths ?? pre?.paths ?? []).join("\n"),
    schemaHint: source?.schemaHint ?? "",
    rowLimit: source?.rowLimit ?? pre?.rowLimit ?? 100,
    writeLimit: source?.writeLimit ?? pre?.writeLimit ?? 20,
    visibility: (source?.visibility ?? { kind: "workspace", spaceIds: [] }) as { kind: "workspace" | "spaces"; spaceIds: string[] },
    enabled: source?.enabled ?? true,
    runAs: (source?.runAs ?? pre?.runAs ?? "shared") as "shared" | "person",
    authorizeUrl: source?.oauth?.authorizeUrl ?? "",
    tokenUrl: source?.oauth?.tokenUrl ?? "",
    clientId: source?.oauth?.clientId ?? "",
    clientSecret: "",
    clearClientSecret: false,
    scopes: source?.oauth?.scopes ?? "",
    discovered: source?.oauth?.discovered ?? false,
  });
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const kind = KINDS.find((k) => k.key === f.kind)!;
  const person = f.runAs === "person" && PERSON_KINDS.includes(f.kind);
  const callbackUrl = callback?.url ?? `${window.location.origin}/connectors/callback`;
  const readDetails = async (register: boolean) => {
    if (!f.url.trim()) return setError(t("sources.oauth.needUrl"));
    setBusy(true);
    setError("");
    setNote("");
    try {
      const r = await discover({ url: f.url.trim(), register, origin: window.location.origin });
      if (!r.found) return setNote(t("sources.oauth.notFound"));
      setF((x) => ({ ...x, authorizeUrl: r.authorizeUrl, tokenUrl: r.tokenUrl, scopes: r.scopes || x.scopes, discovered: true, ...(r.clientId ? { clientId: r.clientId, clientSecret: r.clientSecret ?? "" } : {}) }));
      setNote(t("sources.oauth.found"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const submit = async (andCheck: boolean) => {
    setBusy(true);
    setError("");
    try {
      const id = (await save({
        sourceId: source?._id,
        name: f.name,
        kind: f.kind,
        description: f.description,
        url: f.url || undefined,
        headerName: f.headerName || undefined,
        headerValue: f.headerValue || undefined,
        clearHeader: f.clearHeader,
        paths: f.paths.split(/\n|,/).map((p) => p.trim()).filter(Boolean),
        schemaHint: f.schemaHint,
        rowLimit: Number(f.rowLimit),
        writeLimit: Number(f.writeLimit),
        runAs: person ? "person" : "shared",
        ...(person ? { oauth: { authorizeUrl: f.authorizeUrl, tokenUrl: f.tokenUrl, clientId: f.clientId, clientSecret: f.clientSecret || undefined, clearClientSecret: f.clearClientSecret, scopes: f.scopes, discovered: f.discovered } } : {}),
        visibility: f.visibility as any,
        enabled: f.enabled,
      })) as string;
      if (!andCheck) return onDone();
      // Each employee's own account: the admin checks it once their own account is connected.
      if (person && !source) return onDone();
      const r = await check({ sourceId: id });
      if (!r.ok) setError(t("sources.savedConnectFailed", { error: say(r.error) }));
      // Connected: on to its tools, to set what the assistant may do.
      else onDone(id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <button className="btn-ghost mb-3 h-8 px-2 text-sm" onClick={() => onDone()}>
        <Icon name="next" size={14} /> {t("sources.title")}
      </button>
      <h1 className="page-title mb-5">{source ? source.name : t("sources.new")}</h1>
      <form
        className="card space-y-6 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(true);
        }}
      >
        {!source && (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Icon name={kind.icon} className="text-primary" /> <span className="font-medium">{t(kind.title)}</span>
            <span className="text-muted">{t(kind.detail)}</span>
            <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={onChangeKind}>
              {t("directory.change")}
            </button>
          </p>
        )}
        {source && (
        <fieldset>
          <legend className="mb-2 font-medium">{t("sources.kind")}</legend>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {KINDS.map((k) => (
              <button type="button" key={k.key} onClick={() => set("kind", k.key)} className={`flex items-start gap-3 rounded-lg border p-3 text-start ${f.kind === k.key ? "border-primary bg-primary-soft" : "border-line hover:border-control"}`} aria-pressed={f.kind === k.key}>
                <Icon name={k.icon} className={`mt-0.5 ${f.kind === k.key ? "text-primary" : "text-muted"}`} />
                <span>
                  <span className="block text-sm font-medium">{t(k.title)}</span>
                  <span className="block text-xs text-muted">{t(k.detail)}</span>
                </span>
              </button>
            ))}
          </div>
        </fieldset>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="label">{t("common.name")}</span>
            <input className="input w-full" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder={t("sources.namePlaceholder")} required />
          </label>
          <label className="block text-sm">
            <span className="label">{t("sources.rowLimit")}</span>
            <input className="input w-full num" type="number" min={1} max={1000} value={f.rowLimit} onChange={(e) => set("rowLimit", Number(e.target.value))} />
          </label>
          {isDb(f.kind) && (
            <label className="block text-sm">
              <span className="label">{t("sources.writeLimit")}</span>
              <input className="input w-full num" type="number" min={1} max={500} value={f.writeLimit} onChange={(e) => set("writeLimit", Number(e.target.value))} />
              <span className="mt-1 block text-xs text-faint">{t("sources.writeLimitHint")}</span>
            </label>
          )}
          <label className="block text-sm sm:col-span-2">
            <span className="label">{t("sources.description")}</span>
            <textarea className="textarea w-full" rows={2} value={f.description} onChange={(e) => set("description", e.target.value)} placeholder={t("sources.descriptionPlaceholder")} required />
            <span className="mt-1 block text-xs text-faint">{t("sources.descriptionHint")}</span>
          </label>
          <label className="block text-sm sm:col-span-2">
            <span className="label">{isDb(f.kind) ? t("sources.connString") : t("sources.address")} {source && <span className="text-xs text-muted">{tx("sources.current", { url: <span dir="ltr">{source.url}</span> })}</span>}</span>
            <input className="input w-full" dir="ltr" type={isDb(f.kind) && f.kind !== "sqlite" ? "password" : "text"} autoComplete="off" value={f.url} onChange={(e) => set("url", e.target.value)} placeholder={kind.url} required={!source} />
            {isDb(f.kind) && f.kind !== "sqlite" && <span className="mt-1 block text-xs text-faint">{t("sources.dbUserHint")}</span>}
            {f.kind === "search" && <span className="mt-1 block text-xs text-faint">{t("sources.searchHint")}</span>}
          </label>
          {!isDb(f.kind) && (
            <>
              <label className="block text-sm">
                <span className="label">{t("sources.authHeader")}</span>
                <input className="input w-full" dir="ltr" value={f.headerName} onChange={(e) => set("headerName", e.target.value)} placeholder="Authorization" />
              </label>
              <label className="block text-sm">
                <span className="label">{t("sources.headerValue")} {source?.hasHeader && <span className="text-xs text-muted">{t("sources.headerSaved")}</span>}</span>
                <input className="input w-full" dir="ltr" type="password" autoComplete="off" value={f.headerValue} onChange={(e) => set("headerValue", e.target.value)} placeholder={source?.hasHeader ? "••••••••" : "Bearer …"} />
                {source?.hasHeader && (
                  <label className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
                    <input type="checkbox" checked={f.clearHeader} onChange={(e) => set("clearHeader", e.target.checked)} /> {t("sources.clearHeader")}
                  </label>
                )}
              </label>
            </>
          )}
          {f.kind === "http" && (
            <label className="block text-sm sm:col-span-2">
              <span className="label">{t("sources.paths")}</span>
              <textarea className="textarea w-full" dir="ltr" rows={2} value={f.paths} onChange={(e) => set("paths", e.target.value)} placeholder={"employees\nleave-balances"} />
              <span className="mt-1 block text-xs text-faint">{t("sources.pathsHint")}</span>
            </label>
          )}
          <label className="block text-sm sm:col-span-2">
            <span className="label">{isDb(f.kind) ? t("sources.schema.db") : f.kind === "http" ? t("sources.schema.http") : f.kind === "mcp" ? t("sources.schema.mcp") : t("sources.schema.notes")}</span>
            <textarea className="textarea w-full font-mono text-xs" dir="ltr" rows={5} value={f.schemaHint} onChange={(e) => set("schemaHint", e.target.value)} placeholder={isDb(f.kind) ? t("sources.schema.dbPlaceholder") : t("sources.schema.httpPlaceholder")} />
            <span className="mt-1 block text-xs text-faint">{t("sources.schema.hint")}</span>
          </label>
        </div>

        <fieldset>
          <legend className="mb-2 font-medium">{t("sources.account")}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["shared", "sources.account.shared", "sources.account.sharedDetail"],
                ["person", "sources.account.each", "sources.account.eachDetail"],
              ] as const
            ).map(([k, title, d]) => {
              const on = (k === "person") === person;
              const off = k === "person" && !PERSON_KINDS.includes(f.kind);
              return (
                <button type="button" key={k} disabled={off} onClick={() => set("runAs", k)} aria-pressed={on} className={`rounded-lg border p-3 text-start disabled:opacity-60 ${on ? "border-primary bg-primary-soft" : "border-line hover:border-control"}`}>
                  <span className="block text-sm font-medium">{t(title)}</span>
                  <span className="block text-xs text-muted">{off ? t("sources.account.eachNotDb") : t(d)}</span>
                </button>
              );
            })}
          </div>
          {person && (
            <div className="mt-3 space-y-3 rounded-lg border border-line p-3">
              <div>
                <p className="text-sm font-medium">{t("sources.oauth.title")}</p>
                <p className="mt-0.5 text-xs text-muted">{t("sources.account.eachReady")}</p>
                <p className="mt-1.5 text-xs text-muted">
                  {t("sources.oauth.hint")}{" "}
                  <code className="select-all rounded bg-sunken px-1" dir="ltr">
                    {callbackUrl}
                  </code>
                </p>
              </div>
              {f.kind === "mcp" && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-secondary h-8 text-xs" disabled={busy} onClick={() => void readDetails(false)}>
                    {busy ? t("sources.oauth.discovering") : t("sources.oauth.discover")}
                  </button>
                  <button type="button" className="btn-ghost h-8 text-xs" disabled={busy} onClick={() => void readDetails(true)}>
                    {t("sources.oauth.register")}
                  </button>
                </div>
              )}
              {note && (
                <p className="text-xs text-positive" role="status">
                  {note}
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="label">{t("sources.oauth.authorizeUrl")}</span>
                  <input className="input w-full" dir="ltr" value={f.authorizeUrl} onChange={(e) => set("authorizeUrl", e.target.value)} placeholder="https://login.example/authorize" required />
                </label>
                <label className="block text-sm">
                  <span className="label">{t("sources.oauth.tokenUrl")}</span>
                  <input className="input w-full" dir="ltr" value={f.tokenUrl} onChange={(e) => set("tokenUrl", e.target.value)} placeholder="https://login.example/token" required />
                </label>
                <label className="block text-sm">
                  <span className="label">{t("sources.oauth.clientId")}</span>
                  <input className="input w-full" dir="ltr" value={f.clientId} onChange={(e) => set("clientId", e.target.value)} required />
                </label>
                <label className="block text-sm">
                  <span className="label">
                    {t("sources.oauth.clientSecret")} {source?.oauth?.hasClientSecret && <span className="text-xs text-muted">{t("sources.oauth.secretSaved")}</span>}
                  </span>
                  <input className="input w-full" dir="ltr" type="password" autoComplete="off" value={f.clientSecret} onChange={(e) => set("clientSecret", e.target.value)} placeholder={source?.oauth?.hasClientSecret ? "••••••••" : ""} />
                  {source?.oauth?.hasClientSecret && (
                    <label className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
                      <input type="checkbox" checked={f.clearClientSecret} onChange={(e) => set("clearClientSecret", e.target.checked)} /> {t("sources.oauth.clearSecret")}
                    </label>
                  )}
                </label>
                <label className="block text-sm sm:col-span-2">
                  <span className="label">{t("sources.oauth.scopes")}</span>
                  <input className="input w-full" dir="ltr" value={f.scopes} onChange={(e) => set("scopes", e.target.value)} placeholder="read write" />
                </label>
              </div>
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend className="mb-2 font-medium">{t("sources.forWhom")}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["workspace", "sources.wholeWorkspace", "sources.vis.workspaceDetail"],
                ["spaces", "sources.vis.spaces", "sources.vis.spacesDetail"],
              ] as const
            ).map(([k, title, d]) => (
              <button type="button" key={k} onClick={() => set("visibility", { kind: k, spaceIds: f.visibility.spaceIds })} aria-pressed={f.visibility.kind === k} className={`rounded-lg border p-3 text-start ${f.visibility.kind === k ? "border-primary bg-primary-soft" : "border-line hover:border-control"}`}>
                <span className="block text-sm font-medium">{t(title)}</span>
                <span className="block text-xs text-muted">{t(d)}</span>
              </button>
            ))}
          </div>
          {f.visibility.kind === "spaces" && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {shared.map((s) => {
                const on = f.visibility.spaceIds.includes(s._id);
                return (
                  <button type="button" key={s._id} aria-pressed={on} onClick={() => set("visibility", { kind: "spaces", spaceIds: on ? f.visibility.spaceIds.filter((x) => x !== s._id) : [...f.visibility.spaceIds, s._id] })} className={`h-8 rounded-full border px-3 text-xs ${on ? "border-primary bg-primary-soft text-primary" : "border-line"}`}>
                    {s.name}
                  </button>
                );
              })}
              {shared.length === 0 && <span className="text-xs text-muted">{t("sources.noShared")}</span>}
            </div>
          )}
          <p className="mt-2 text-xs text-muted">{t("sources.levelsNote")}</p>
        </fieldset>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.enabled} onChange={(e) => set("enabled", e.target.checked)} /> {t("status.active")}
        </label>

        {error && <p className="text-sm text-negative">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-rule pt-4">
          <button type="button" className="btn-ghost" onClick={() => onDone()}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void submit(false)}>
            {t("sources.saveOnly")}
          </button>
          <button className="btn-primary" disabled={busy}>
            {busy ? t("sources.savingChecking") : t("sources.saveCheckPerms")}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * A connector that runs as each employee's own account: the admin's own (needed for «افحص»),
 * «افصل الجميع», and each member agent's account («اربط حساب الوكيل»).
 */
function AccountsPanel({ s, onDone }: { s: Source; onDone: () => void }) {
  const mine = useQuery(api.connectorAuth.mine);
  const agents = useQuery(api.connectorAuth.agents, { sourceId: s._id });
  const disconnect = useMutation(api.connectorAuth.disconnect);
  const disconnectAll = useMutation(api.connectorAuth.disconnectAll);
  const connect = useConnectAccount();
  const me = mine?.find((x) => x._id === s._id);
  const fail = (e: unknown) => void tell(errorText(e));
  return (
    <div>
      <button className="btn-ghost mb-3 h-8 px-2 text-sm" onClick={onDone}>
        <Icon name="next" size={14} /> {t("sources.title")}
      </button>
      <PageHeader
        title={t("sources.accountsOf", { name: s.name })}
        subtitle={t("sources.accountsSubtitle")}
        actions={
          <button
            className="btn-secondary"
            disabled={!s.accounts}
            onClick={() =>
              void ask(t("sources.disconnectAllConfirm", { name: s.name }), { danger: true, confirmLabel: t("sources.disconnectAll") }).then((ok) => {
                if (ok) void disconnectAll({ sourceId: s._id }).catch(fail);
              })
            }
          >
            {t("sources.disconnectAll")}
          </button>
        }
      />
      <p className="mb-4 text-sm text-muted">{tn("sources.count.accounts", s.accounts)}</p>
      <section className="card mb-4 flex flex-wrap items-center gap-3 p-4">
        <div className="min-w-48 flex-1">
          <p className="font-medium">{t("sources.myAccount")}</p>
          <p className="text-xs text-muted">{me?.connected && me.connectedAt ? t("accounts.connectedAt", { date: formatDate(me.connectedAt) }) : t("sources.myAccountHint")}</p>
        </div>
        {me?.connected ? (
          <button className="btn-secondary h-8 text-xs" onClick={() => void disconnect({ sourceId: s._id }).catch(fail)}>
            {t("accounts.disconnect")}
          </button>
        ) : (
          <button className="btn-primary h-8 text-xs" disabled={!me} onClick={() => void connect(s._id)}>
            {t("accounts.connect")}
          </button>
        )}
      </section>
      <section className="card">
        <header className="border-b border-rule px-4 py-3">
          <h2 className="font-medium">{t("sources.agents")}</h2>
          <p className="text-xs text-muted">{t("sources.agentsHint")}</p>
        </header>
        {agents === undefined ? (
          <p className="px-4 py-3 text-sm text-muted">{t("common.loading")}</p>
        ) : agents.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">{t("sources.noAgents")}</p>
        ) : (
          <ul className="divide-y divide-rule">
            {agents.map((a) => (
              <li key={a.userId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <Icon name="bot" size={16} className="text-muted" />
                <div className="min-w-48 flex-1">
                  <p className="text-sm font-medium">{say(a.name)}</p>
                  <p className={`text-xs ${a.connected ? "text-positive" : "text-muted"}`}>{!a.canUse ? t("sources.agentCantUse") : a.connected && a.connectedAt ? t("accounts.connectedAt", { date: formatDate(a.connectedAt) }) : t("accounts.notConnected")}</p>
                </div>
                {a.connected ? (
                  <button className="btn-secondary h-8 text-xs" onClick={() => void disconnect({ sourceId: s._id, agentUserId: a.userId }).catch(fail)}>
                    {t("accounts.disconnect")}
                  </button>
                ) : (
                  <button className="btn-secondary h-8 text-xs" disabled={!a.canUse} onClick={() => void connect(s._id, a.userId)}>
                    {t("sources.connectAgent")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
