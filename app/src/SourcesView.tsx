// «الموصّلات» (admin console, plans/21 §5): databases, internal systems (REST), search engines and
// MCP servers the assistant can use with the connect tool. Each connector is a list of tools; the
// admin sets each tool «مسموح دائماً», «يحتاج موافقة» or «محظور» (a group at once, or one by one).
// Backend: onebase/dataSources.ts (the table keeps its old name). Connection strings and auth
// headers are write-only; the list shows them masked.

import { useState } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate, type SpaceInfo } from "./lib";
import { Icon, type IconName } from "./icons";
import { ask, EmptyState, Menu, PageHeader } from "./ui";

type Kind = "postgres" | "mysql" | "sqlite" | "http" | "search" | "mcp";
const KINDS: { key: Kind; title: string; detail: string; icon: IconName; url: string }[] = [
  { key: "postgres", title: "PostgreSQL", detail: "قاعدة بيانات", icon: "database", url: "postgres://onespace:password@db.local:5432/hr" },
  { key: "mysql", title: "MySQL / MariaDB", detail: "قاعدة بيانات", icon: "database", url: "mysql://onespace:password@db.local:3306/erp" },
  { key: "sqlite", title: "SQLite", detail: "ملف قاعدة بيانات على الخادم", icon: "database", url: "sqlite:///data/reports.db" },
  { key: "http", title: "نظام مستقل (REST)", detail: "اتصال مباشر بواجهة نظام داخلي", icon: "globe", url: "https://hr.internal/api/v1" },
  { key: "search", title: "محرك بحث", detail: "SearxNG أو أي بحث يعيد JSON", icon: "search", url: "http://searx.local/search" },
  { key: "mcp", title: "خادم MCP", detail: "أدوات نظام عبر Model Context Protocol (HTTP)", icon: "chip", url: "https://mcp.internal/mcp" },
];
const isDb = (k: Kind) => k === "postgres" || k === "mysql" || k === "sqlite";

type Data = NonNullable<ReturnType<typeof useQuery<typeof api.dataSources.list>>>;
type Source = Data["sources"][number];
type Tool = Source["tools"][number];
type Perm = Tool["permission"];
type Group = Tool["group"];

const PERMS: { key: Perm; label: string; hint: string }[] = [
  { key: "allow", label: "مسموح دائماً", hint: "يعمل دون سؤال" },
  { key: "ask", label: "يحتاج موافقة", hint: "يعرضه المساعد على الموظف ولا يُنفَّذ حتى يضغط «نفّذ»" },
  { key: "block", label: "محظور", hint: "لا يُستدعى أبداً" },
];
const GROUPS: { key: Group; title: string; hint: string }[] = [
  { key: "read", title: "أدوات القراءة", hint: "تقرأ ولا تغيّر شيئاً" },
  { key: "change", title: "أدوات التغيير", hint: "تضيف أو تعدّل في النظام" },
  { key: "delete", title: "أدوات الحذف", hint: "تحذف من النظام" },
];

export function SourcesView({ spaces }: { spaces: SpaceInfo[] }) {
  const data = useQuery(api.dataSources.list);
  const [editing, setEditing] = useState<Source | "new" | null>(null);
  const [toolsOf, setToolsOf] = useState<string | null>(null);
  const [error, setError] = useState("");

  if (editing) return <SourceForm key={editing === "new" ? "new" : editing._id} source={editing === "new" ? null : editing} spaces={spaces} onDone={(id) => (setEditing(null), setToolsOf(id ?? null))} />;
  const showing = toolsOf ? data?.sources.find((s) => s._id === toolsOf) : undefined;
  if (showing) return <ToolsPanel key={showing._id} s={showing} onDone={() => setToolsOf(null)} />;
  return (
    <div>
      <PageHeader
        title="الموصّلات"
        subtitle="أنظمة وقواعد بيانات يتصل بها المساعد: يقرأ منها بيانات حيّة، ويغيّر فيها ما تسمح به أنت لكل أداة. يصل إليها الموظف إن كانت متاحة له وسمح بها مستواه، ويُسجَّل كل استدعاء في سجل التدقيق."
        actions={
          <button className="btn-primary" onClick={() => setEditing("new")}>
            <Icon name="plus" /> موصّل جديد
          </button>
        }
      />
      {error && <p className="alert-negative mb-4">{error}</p>}
      {data === undefined ? (
        <p className="text-sm text-muted">جارٍ التحميل…</p>
      ) : data.sources.length === 0 ? (
        <EmptyState icon="database" title="لا موصّلات بعد" action={<button className="btn-primary" onClick={() => setEditing("new")}>اربط أول موصّل</button>}>
          اربط قاعدة بيانات الموارد البشرية أو نظام المالية أو محرك بحث داخلي، ليجيب المساعد منها مباشرة.
        </EmptyState>
      ) : (
        <ul className="space-y-2">
          {data.sources.map((s) => (
            <SourceRow key={s._id} s={s} spaces={spaces} onEdit={() => setEditing(s)} onTools={() => setToolsOf(s._id)} onError={setError} />
          ))}
        </ul>
      )}
      <div className="mt-6 rounded-lg bg-sunken p-4 text-xs leading-6 text-muted">
        <p className="font-medium text-ink">كيف يبقى آمناً</p>
        <ul className="mt-1 list-disc ps-5">
          <li>لكل أداة صلاحية تحددها أنت: «مسموح دائماً» أو «يحتاج موافقة» (يضغط الموظف «نفّذ» قبل التنفيذ) أو «محظور». يتحقق النظام منها في كل استدعاء، مهما طلب النموذج.</li>
          <li>إذا أضاف الخادم أداة أو غيّرها بعد آخر فحص، تبقى محظورة حتى تراجعها هنا.</li>
          <li>قواعد البيانات: القراءة استعلام SELECT واحد في معاملة للقراءة فقط. الإضافة والتعديل والحذف طلبات منظّمة لا نص SQL فيها، والتعديل والحذف يحتاجان شرطاً وحداً أعلى للصفوف، ويُحفظ ما كانت عليه الصفوف ليمكن «التراجع».</li>
          <li>الأنظمة: الطلبات تحت العنوان والمسارات التي تحددها فقط.</li>
          <li>كلمات المرور والمفاتيح تبقى في الخادم، لا يراها الموظف ولا النموذج. يعمل الموصّل الآن بحساب مشترك واحد: امنحه في النظام الآخر أقل صلاحية تكفي.</li>
        </ul>
      </div>
    </div>
  );
}

function SourceRow({ s, spaces, onEdit, onTools, onError }: { s: Source; spaces: SpaceInfo[]; onEdit: () => void; onTools: () => void; onError: (e: string) => void }) {
  const check = useAction(api.dataSources.check);
  const remove = useMutation(api.dataSources.remove);
  const [busy, setBusy] = useState(false);
  const kind = KINDS.find((k) => k.key === s.kind)!;
  const who = s.visibility.kind === "workspace" ? "كل مساحة العمل" : s.visibility.spaceIds.map((id) => spaces.find((x) => x._id === id)?.name ?? "مساحة").join("، ");
  const waiting = s.tools.filter((t) => t.review).length;
  const count = (p: Perm) => s.tools.filter((t) => !t.review && t.permission === p).length;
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
          {s.name} <span className="badge">{kind.title}</span>
          {!s.enabled && <span className="badge">معطّل</span>}
          {waiting > 0 && <span className="badge-warning">{waiting === 1 ? "أداة تنتظر مراجعتك" : `${waiting} أدوات تنتظر مراجعتك`}</span>}
        </p>
        <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted">{s.description}</p>
        <p className="mt-1 text-xs text-muted">
          لمن: {who} · المستويات: {s.levels.length ? s.levels.join("، ") : "لا مستوى يسمح به"}
        </p>
        <p className="mt-0.5 text-xs text-muted">
          الأدوات: {count("allow")} مسموحة دائماً · {count("ask")} تحتاج موافقة · {count("block") + waiting} محظورة
          {!s.pinnedAt && " · افحص الاتصال لعرض كل أدواته"}
        </p>
        <p className="mt-0.5 text-xs">
          {!s.lastCheck ? (
            <span className="text-muted">لم يُفحص بعد</span>
          ) : s.lastCheck.ok ? (
            <span className="text-positive">متصل · {formatDate(s.lastCheck.at)}</span>
          ) : (
            <span className="text-negative">
              {s.lastCheck.error} · {formatDate(s.lastCheck.at)}
            </span>
          )}
        </p>
      </div>
      <button className="btn-secondary h-8 text-xs" onClick={onTools}>
        الأدوات والصلاحيات
      </button>
      <button className="btn-secondary h-8 text-xs" disabled={busy} onClick={() => void run(() => check({ sourceId: s._id }))}>
        {busy ? "يفحص…" : "افحص"}
      </button>
      <Menu
        label={`خيارات ${s.name}`}
        items={[
          { label: "تعديل", icon: "pencil", onSelect: onEdit },
          "divider",
          {
            label: "حذف",
            icon: "x",
            danger: true,
            onSelect: () =>
              void ask(`حذف الموصّل «${s.name}»؟ لن يصل إليه المساعد بعد الآن.`, { danger: true, confirmLabel: "حذف" }).then((ok) => {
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
            title={p.hint}
            onClick={() => onChange(p.key)}
            className={`h-8 px-2.5 ${on ? (p.key === "block" ? "bg-negative-soft text-negative" : p.key === "ask" ? "bg-warning-soft text-warning" : "bg-primary-soft text-primary") : "hover:bg-sunken"} ${p.key !== "allow" ? "border-s border-line" : ""}`}
          >
            {p.label}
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
  const now = (t: Tool) => edits[t.name] ?? { permission: t.review ? ("block" as Perm) : t.permission, group: t.group };
  const set = (names: string[], patch: Partial<{ permission: Perm; group: Group }>) =>
    setEdits((e) => {
      const next = { ...e };
      for (const n of names) {
        const t = s.tools.find((x) => x.name === n)!;
        next[n] = { ...now(t), ...e[n], ...patch };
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
      setNote("حُفظت الصلاحيات.");
    });
  const recheck = () =>
    run(async () => {
      const r = await check({ sourceId: s._id });
      if (!r.ok) return setError(`تعذّر الاتصال: ${r.error}`);
      const fresh = (r.added?.length ?? 0) + (r.changed?.length ?? 0);
      setNote(fresh ? `متصل. ${fresh === 1 ? "أداة جديدة أو متغيّرة محظورة" : `${fresh} أدوات جديدة أو متغيّرة محظورة`} حتى تراجعها أدناه.` : "متصل. لا تغيير في الأدوات.");
    });
  return (
    <div>
      <button className="btn-ghost mb-3 h-8 px-2 text-sm" onClick={onDone}>
        <Icon name="next" size={14} /> الموصّلات
      </button>
      <PageHeader
        title={`أدوات «${s.name}»`}
        subtitle="حدد لكل أداة: «مسموح دائماً» تعمل دون سؤال، و«يحتاج موافقة» يعرضها المساعد على الموظف ولا تُنفَّذ حتى يضغط «نفّذ»، و«محظور» لا تُستدعى أبداً. الحذف وما لا يمكن التراجع عنه يُعرض على الموظف بعلامة «حسّاس» حين يحتاج موافقة."
        actions={
          <button className="btn-secondary" disabled={busy} onClick={() => void recheck()}>
            {busy ? "يعمل…" : "افحص الآن"}
          </button>
        }
      />
      {!s.pinnedAt && <p className="alert-warning mb-4 text-sm">لم يُفحص هذا الموصّل بعد بنظام الأدوات: تعمل أدوات القراءة فقط. اضغط «افحص الآن» لعرض كل أدواته وتحديد صلاحياتها.</p>}
      {error && <p className="alert-negative mb-4">{error}</p>}
      {note && <p className="mb-4 text-sm text-positive">{note}</p>}
      <div className="space-y-4">
        {GROUPS.map((g) => {
          const tools = s.tools.filter((t) => now(t).group === g.key);
          if (!tools.length) return null;
          const values = new Set(tools.map((t) => now(t).permission));
          return (
            <section key={g.key} className="card">
              <header className="flex flex-wrap items-center gap-3 border-b border-rule px-4 py-3">
                <div className="min-w-48 flex-1">
                  <h2 className="font-medium">
                    {g.title} <span className="text-xs text-muted num">({tools.length})</span>
                  </h2>
                  <p className="text-xs text-muted">{g.hint}</p>
                </div>
                <span className="text-xs text-muted">الكل:</span>
                <PermissionPicker label={`صلاحية ${g.title} كلها`} value={values.size === 1 ? [...values][0]! : null} mixed={values.size > 1} onChange={(p) => set(tools.map((t) => t.name), { permission: p })} />
              </header>
              <ul className="divide-y divide-rule">
                {tools.map((t) => (
                  <li key={t.name} className="flex flex-wrap items-start gap-3 px-4 py-3">
                    <div className="min-w-56 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        <span dir="auto">{t.title}</span>
                        {!t.builtin && (
                          <code className="text-xs text-muted" dir="ltr">
                            {t.name}
                          </code>
                        )}
                        {t.undo && <span className="badge">يمكن التراجع عنه</span>}
                      </p>
                      {t.description && t.builtin === false && (
                        <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted" dir="auto">
                          {t.description}
                        </p>
                      )}
                      {t.review && !edits[t.name] && (
                        <p className="mt-1 text-xs text-warning" role="status">
                          {t.review === "new" ? "أداة جديدة ظهرت في آخر فحص" : "تغيّر وصف هذه الأداة على الخادم منذ آخر مراجعة"}: محظورة حتى تختار لها صلاحية وتحفظ.
                        </p>
                      )}
                      {!t.builtin && (
                        <label className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
                          نوعها:
                          <select className="input h-7 py-0 text-xs" value={now(t).group} onChange={(e) => set([t.name], { group: e.target.value as Group })}>
                            <option value="read">تقرأ فقط</option>
                            <option value="change">تغيّر</option>
                            <option value="delete">تحذف</option>
                          </select>
                        </label>
                      )}
                    </div>
                    <PermissionPicker label={`صلاحية ${t.title}`} value={now(t).permission} onChange={(p) => set([t.name], { permission: p })} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {s.tools.length === 0 && <p className="text-sm text-muted">لا أدوات. افحص الاتصال لعرضها.</p>}
      </div>
      <div className="sticky bottom-0 mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-rule bg-surface py-3">
        {changed > 0 && <span className="me-auto text-xs text-muted">{changed === 1 ? "تغيير واحد لم يُحفظ" : `${changed} تغييرات لم تُحفظ`}</span>}
        <button className="btn-ghost" onClick={onDone}>
          رجوع
        </button>
        <button className="btn-primary" disabled={busy || !changed || !s.pinnedAt} onClick={() => void save()}>
          احفظ الصلاحيات
        </button>
      </div>
    </div>
  );
}

function SourceForm({ source, spaces, onDone }: { source: Source | null; spaces: SpaceInfo[]; onDone: (showToolsOf?: string) => void }) {
  const save = useMutation(api.dataSources.save);
  const check = useAction(api.dataSources.check);
  const shared = spaces.filter((s) => s.kind === "shared");
  const [f, setF] = useState({
    kind: (source?.kind ?? "postgres") as Kind,
    name: source?.name ?? "",
    description: source?.description ?? "",
    url: "",
    headerName: source?.headerName ?? "",
    headerValue: "",
    clearHeader: false,
    paths: (source?.paths ?? []).join("\n"),
    schemaHint: source?.schemaHint ?? "",
    rowLimit: source?.rowLimit ?? 100,
    writeLimit: source?.writeLimit ?? 20,
    visibility: (source?.visibility ?? { kind: "workspace", spaceIds: [] }) as { kind: "workspace" | "spaces"; spaceIds: string[] },
    enabled: source?.enabled ?? true,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const kind = KINDS.find((k) => k.key === f.kind)!;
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
        visibility: f.visibility as any,
        enabled: f.enabled,
      })) as string;
      if (!andCheck) return onDone();
      const r = await check({ sourceId: id });
      if (!r.ok) setError(`حُفظ، لكن الاتصال فشل: ${r.error}`);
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
        <Icon name="next" size={14} /> الموصّلات
      </button>
      <h1 className="page-title mb-5">{source ? source.name : "موصّل جديد"}</h1>
      <form
        className="card space-y-6 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(true);
        }}
      >
        <fieldset>
          <legend className="mb-2 font-medium">النوع</legend>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {KINDS.map((k) => (
              <button type="button" key={k.key} onClick={() => set("kind", k.key)} className={`flex items-start gap-3 rounded-lg border p-3 text-start ${f.kind === k.key ? "border-primary bg-primary-soft" : "border-line hover:border-control"}`} aria-pressed={f.kind === k.key}>
                <Icon name={k.icon} className={`mt-0.5 ${f.kind === k.key ? "text-primary" : "text-muted"}`} />
                <span>
                  <span className="block text-sm font-medium">{k.title}</span>
                  <span className="block text-xs text-muted">{k.detail}</span>
                </span>
              </button>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="label">الاسم</span>
            <input className="input w-full" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="نظام الموارد البشرية" required />
          </label>
          <label className="block text-sm">
            <span className="label">أقصى عدد للصفوف في كل قراءة</span>
            <input className="input w-full num" type="number" min={1} max={1000} value={f.rowLimit} onChange={(e) => set("rowLimit", Number(e.target.value))} />
          </label>
          {isDb(f.kind) && (
            <label className="block text-sm">
              <span className="label">أقصى عدد للصفوف يغيّرها طلب واحد</span>
              <input className="input w-full num" type="number" min={1} max={500} value={f.writeLimit} onChange={(e) => set("writeLimit", Number(e.target.value))} />
              <span className="mt-1 block text-xs text-faint">إن طابق التعديل أو الحذف أكثر من هذا العدد، لا يتغيّر شيء.</span>
            </label>
          )}
          <label className="block text-sm sm:col-span-2">
            <span className="label">ماذا يحوي ومتى يُستخدم</span>
            <textarea className="textarea w-full" rows={2} value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="بيانات الموظفين: الأقسام، والإجازات وأرصدتها، وتواريخ التعيين. للأسئلة عن رصيد إجازة أو عدد موظفي قسم." required />
            <span className="mt-1 block text-xs text-faint">يقرؤه المساعد ليعرف متى يرجع إلى هذا الموصّل.</span>
          </label>
          <label className="block text-sm sm:col-span-2">
            <span className="label">{isDb(f.kind) ? "نص الاتصال" : "العنوان"} {source && <span className="text-xs text-muted">(الحالي: <span dir="ltr">{source.url}</span>؛ اتركه فارغاً لإبقائه)</span>}</span>
            <input className="input w-full" dir="ltr" type={isDb(f.kind) && f.kind !== "sqlite" ? "password" : "text"} autoComplete="off" value={f.url} onChange={(e) => set("url", e.target.value)} placeholder={kind.url} required={!source} />
            {isDb(f.kind) && f.kind !== "sqlite" && <span className="mt-1 block text-xs text-faint">استخدم مستخدماً بأقل صلاحية تكفي: للقراءة فقط إن لم تسمح بالتغيير. يُحفظ في الخادم ولا يظهر بعد الحفظ.</span>}
            {f.kind === "search" && <span className="mt-1 block text-xs text-faint">يُضاف ?q=…&amp;format=json تلقائياً، أو ضع {"{q}"} في العنوان مكان نص البحث.</span>}
          </label>
          {!isDb(f.kind) && (
            <>
              <label className="block text-sm">
                <span className="label">ترويسة المصادقة (اختياري)</span>
                <input className="input w-full" dir="ltr" value={f.headerName} onChange={(e) => set("headerName", e.target.value)} placeholder="Authorization" />
              </label>
              <label className="block text-sm">
                <span className="label">قيمتها {source?.hasHeader && <span className="text-xs text-muted">(محفوظة)</span>}</span>
                <input className="input w-full" dir="ltr" type="password" autoComplete="off" value={f.headerValue} onChange={(e) => set("headerValue", e.target.value)} placeholder={source?.hasHeader ? "••••••••" : "Bearer …"} />
                {source?.hasHeader && (
                  <label className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
                    <input type="checkbox" checked={f.clearHeader} onChange={(e) => set("clearHeader", e.target.checked)} /> احذف القيمة المحفوظة
                  </label>
                )}
              </label>
            </>
          )}
          {f.kind === "http" && (
            <label className="block text-sm sm:col-span-2">
              <span className="label">المسارات المسموحة (سطر لكل مسار؛ فارغ = كل ما تحت العنوان)</span>
              <textarea className="textarea w-full" dir="ltr" rows={2} value={f.paths} onChange={(e) => set("paths", e.target.value)} placeholder={"employees\nleave-balances"} />
              <span className="mt-1 block text-xs text-faint">لكل مسار أدوات: قراءة، وإضافة، وتعديل، وحذف. تحدد صلاحية كل منها بعد الفحص.</span>
            </label>
          )}
          <label className="block text-sm sm:col-span-2">
            <span className="label">{isDb(f.kind) ? "الجداول والأعمدة" : f.kind === "http" ? "نقاط الواجهة ومعناها" : f.kind === "mcp" ? "الأدوات ووصفها" : "ملاحظات للمساعد"}</span>
            <textarea className="textarea w-full font-mono text-xs" dir="ltr" rows={5} value={f.schemaHint} onChange={(e) => set("schemaHint", e.target.value)} placeholder={isDb(f.kind) ? "تُملأ تلقائياً عند فحص الاتصال. احذف ما لا يلزم، وأضف شرحاً للأعمدة الغامضة." : "GET employees/{id} → بيانات الموظف\nGET leave-balances?employee={id} → رصيد الإجازات"} />
            <span className="mt-1 block text-xs text-faint">يراه المساعد ليكتب طلباً صحيحاً. لا تضع فيه كلمات مرور.</span>
          </label>
        </div>

        <fieldset>
          <legend className="mb-2 font-medium">يعمل بحساب</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-primary bg-primary-soft p-3 text-start" aria-current="true">
              <span className="block text-sm font-medium">حساب مشترك</span>
              <span className="block text-xs text-muted">كل من يُسمح له باستخدام الموصّل يعمل بالحساب المكتوب أعلاه.</span>
            </div>
            <div className="rounded-lg border border-line p-3 text-start opacity-60" aria-disabled="true">
              <span className="block text-sm font-medium">حساب كل موظف</span>
              <span className="block text-xs text-muted">يدخل كل موظف بحسابه في النظام الآخر. لم يتوفر بعد.</span>
            </div>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 font-medium">لمن</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["workspace", "كل مساحة العمل", "كل موظف يسمح مستواه بهذا الموصّل"],
                ["spaces", "أعضاء مساحات محددة", "مثل فريق الموارد البشرية وحده"],
              ] as const
            ).map(([k, t, d]) => (
              <button type="button" key={k} onClick={() => set("visibility", { kind: k, spaceIds: f.visibility.spaceIds })} aria-pressed={f.visibility.kind === k} className={`rounded-lg border p-3 text-start ${f.visibility.kind === k ? "border-primary bg-primary-soft" : "border-line hover:border-control"}`}>
                <span className="block text-sm font-medium">{t}</span>
                <span className="block text-xs text-muted">{d}</span>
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
              {shared.length === 0 && <span className="text-xs text-muted">لست عضواً في أي مساحة مشتركة.</span>}
            </div>
          )}
          <p className="mt-2 text-xs text-muted">والمستويات تحدد أيضاً من يصل إليه: من صفحة «المستويات».</p>
        </fieldset>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.enabled} onChange={(e) => set("enabled", e.target.checked)} /> مفعّل
        </label>

        {error && <p className="text-sm text-negative">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-rule pt-4">
          <button type="button" className="btn-ghost" onClick={() => onDone()}>
            إلغاء
          </button>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void submit(false)}>
            احفظ فقط
          </button>
          <button className="btn-primary" disabled={busy}>
            {busy ? "يحفظ ويفحص…" : "احفظ وافحص، ثم حدد الصلاحيات"}
          </button>
        </div>
      </form>
    </div>
  );
}
