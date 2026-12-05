// Admin console pages for people and spaces (AdminConsole.tsx): «الموظفون» (activate, role,
// identifiers, disable) and «المساحات» (shared spaces, their managers and flags). An admin sees a
// space's existence and managers here, never its files unless they're a member.

import { useEffect, useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate, statusLabel, useSignInMethods } from "./lib";
import { Icon } from "./icons";
import { ask, EmptyState, Menu, PageHeader, type MenuItem } from "./ui";
import { joinList, say, t, tn, type Key } from "./i18n";

function useRun() {
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return { error, setError, run };
}

const initial = (s: string | null | undefined) => (s ?? t("adminUsers.noInitial")).trim().charAt(0);

type AdminUser = NonNullable<ReturnType<typeof useQuery<typeof api.admin.users>>>[number];

const ROLE_KEYS: Record<string, Key> = { admin: "role.admin", member: "role.employee" };
/** A workspace role: admin, or member (shown as employee). */
const roleName = (role: string) => (ROLE_KEYS[role] ? t(ROLE_KEYS[role]!) : role);

export function UsersAdmin() {
  const users = useQuery(api.admin.users);
  const activate = useMutation(api.admin.activate);
  const disable = useMutation(api.admin.disable);
  const issue = useAction(api.passwords.issue);
  const methods = useSignInMethods();
  const { error, setError, run } = useRun();
  const [adding, setAdding] = useState(false);
  const [issued, setIssued] = useState<{ name: string; email: string; password: string | null } | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "active" | "disabled">("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [staffFile, setStaffFile] = useState(false);
  const counts = { all: users?.length ?? 0, pending: 0, active: 0, disabled: 0 };
  for (const u of users ?? []) counts[u.status as "pending" | "active" | "disabled"]++;
  const needle = q.trim().toLowerCase();
  const shown = (users ?? []).filter(
    (u) => (filter === "all" || u.status === filter) && (!needle || `${u.name ?? ""} ${u.email ?? ""} ${u.employeeNo ?? ""} ${u.nationalId ?? ""}`.toLowerCase().includes(needle)),
  );
  const editUser = editing ? users?.find((u) => u._id === editing) : undefined;

  return (
    <div>
      <PageHeader
        title={t("adminUsers.title")}
        subtitle={t("adminUsers.subtitle")}
        actions={
          <>
            <button className="btn-secondary" onClick={() => setStaffFile(true)}>
              <Icon name="table" /> {t("adminUsers.fromFile")}
            </button>
            <button className="btn-primary" onClick={() => setAdding(true)}>
              <Icon name="plus" /> {t("adminUsers.add")}
            </button>
          </>
        }
      />
      {error && <p className="alert-negative mb-4">{error}</p>}
      {counts.pending > 0 && filter !== "pending" && (
        <button className="mb-4 flex w-full items-center gap-3 rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-start text-sm" onClick={() => setFilter("pending")}>
          <Icon name="user" className="shrink-0 text-warning" />
          <span className="flex-1 font-medium">{tn("adminUsers.pending", counts.pending)}</span>
          <span className="text-xs text-muted">{t("adminUsers.showThem")}</span>
        </button>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full min-w-0 sm:w-auto sm:max-w-xs sm:flex-1">
          <Icon name="search" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
          <input className="input w-full ps-9" type="search" placeholder={t("adminUsers.search")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="-mx-1 flex max-w-full gap-1 overflow-x-auto px-1" role="tablist">
          {(
            [
              ["all", t("adminUsers.filterAll")],
              ["pending", statusLabel("pending")],
              ["active", statusLabel("active")],
              ["disabled", statusLabel("disabled")],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={filter === k}
              className={`h-8 shrink-0 whitespace-nowrap rounded-full border px-3 text-xs ${filter === k ? "border-ink bg-ink text-surface" : k === "pending" && counts.pending ? "border-warning/40 text-warning hover:border-warning" : "border-line hover:border-control"}`}
              onClick={() => setFilter(k)}
            >
              {label} <span className="num opacity-70">{counts[k]}</span>
            </button>
          ))}
        </div>
      </div>

      {users === undefined ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : shown.length === 0 ? (
        <EmptyState icon="users" title={needle ? t("adminUsers.noResults") : filter === "pending" ? t("adminUsers.noPending") : t("adminUsers.nobody")} />
      ) : (
        <ul className="card divide-y divide-rule overflow-hidden">
          {shown.map((u) => {
            const who = u.name ?? u.email ?? "";
            const items: MenuItem[] = [{ label: t("adminUsers.editRoleIds"), icon: "pencil", onSelect: () => setEditing(u._id) }];
            if (methods?.password && u.status !== "disabled" && u.email)
              items.push({
                label: t("adminUsers.tempPassword"),
                icon: "lock",
                hint: t("adminUsers.tempPasswordHint"),
                onSelect: () =>
                  void ask(t("adminUsers.tempPasswordAsk", { name: who }), { confirmLabel: t("adminUsers.createIt") }).then((ok) => {
                    if (ok)
                      void run(async () => {
                        const r = await issue({ userId: u._id as any });
                        setIssued({ name: who, email: u.email!, password: r.password });
                      });
                  }),
              });
            if (u.status === "active")
              items.push("divider", {
                label: t("adminUsers.disableAccount"),
                icon: "lock",
                danger: true,
                onSelect: () =>
                  void ask(t("adminUsers.disableAsk", { name: who }), { danger: true, confirmLabel: t("adminUsers.disable") }).then((ok) => {
                    if (ok) void run(() => disable({ userId: u._id as any }));
                  }),
              });
            const ids = [u.employeeNo && t("adminUsers.employeeNoIs", { n: u.employeeNo }), u.nationalId && t("adminUsers.nationalIdIs", { n: u.nationalId })].filter(Boolean) as string[];
            return (
              <li key={u._id} className={`flex items-center gap-3 px-4 py-3 ${u.status === "pending" ? "bg-warning-soft/40" : ""}`}>
                <span className={`relative grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-medium ${u.status === "active" ? "bg-active" : "bg-sunken text-muted"}`} aria-hidden>
                  {initial(u.name ?? u.email)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={`font-medium ${u.status === "disabled" ? "text-muted" : ""}`}>{u.name ?? "—"}</span>
                    {u.status === "active" && u.workspaceRole && <span className={u.workspaceRole === "admin" ? "badge-primary" : "badge"}>{roleName(u.workspaceRole)}</span>}
                    {u.status === "pending" && <span className="badge-warning">{statusLabel("pending")}</span>}
                    {u.status === "disabled" && <span className="badge-negative">{statusLabel("disabled")}</span>}
                  </p>
                  <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted">
                    <span dir="ltr" className="max-w-full truncate">
                      {u.email}
                    </span>
                    <span>{t("adminUsers.created", { date: formatDate(u.createdAt) })}</span>
                  </p>
                  {ids.length > 0 && (
                    <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-faint">
                      {ids.map((id) => (
                        <span key={id} className="num">
                          {id}
                        </span>
                      ))}
                    </p>
                  )}
                </div>
                {u.status !== "active" && (
                  <button className={`${u.status === "pending" ? "btn-primary" : "btn-secondary"} h-8 shrink-0`} onClick={() => run(() => activate({ userId: u._id as any }))} title={t("adminUsers.activateTitle", { name: who })}>
                    {u.status === "disabled" ? t("adminUsers.reactivate") : t("adminUsers.activate")}
                  </button>
                )}
                <Menu className="shrink-0" label={t("adminUsers.optionsFor", { name: who })} items={items} />
              </li>
            );
          })}
        </ul>
      )}
      {editUser && <EditUserDialog key={editUser._id} user={editUser} onClose={() => setEditing(null)} />}
      {staffFile && <StaffFileDialog onClose={() => setStaffFile(false)} />}
      {adding && (
        <AddUserDialog
          // With SSO the employee signs in through the directory: no password to hand over (the menu still makes one if needed).
          withPassword={!!methods?.password && !methods?.sso}
          onClose={() => setAdding(false)}
          onAdded={(r) => {
            setAdding(false);
            setIssued(r);
          }}
        />
      )}
      {issued && <IssuedDialog {...issued} sso={methods?.sso?.name ?? null} onClose={() => setIssued(null)} />}
    </div>
  );
}

/**
 * A new employee, active at once. With password sign-in it also makes a temporary password, shown
 * once; with SSO only, the employee signs in with the organization account of that email.
 */
function AddUserDialog({ withPassword, onClose, onAdded }: { withPassword: boolean; onClose: () => void; onAdded: (r: { name: string; email: string; password: string | null }) => void }) {
  const addAccount = useMutation(api.admin.addAccount);
  const issue = useAction(api.passwords.issue);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [employeeNo, setEmployeeNo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setError("");
    setBusy(true);
    try {
      const userId = await addAccount({ name, email, role, ...(employeeNo.trim() ? { employeeNo: employeeNo.trim() } : {}) });
      const password = withPassword ? (await issue({ userId })).password : null;
      onAdded({ name: name.trim(), email: email.trim().toLowerCase(), password });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={t("adminUsers.add")} subtitle={t("adminUsers.addSubtitle")} error={error} busy={busy} submitLabel={t("adminUsers.addSubmit")} onSubmit={save} onClose={onClose}>
      <div className="mt-4 space-y-3">
        <label className="block text-sm">
          <span className="label">{t("common.name")}</span>
          <input className="input w-full" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </label>
        <label className="block text-sm">
          <span className="label">{t("adminUsers.email")}</span>
          <input className="input w-full" type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <span className="mt-1 block text-xs text-muted">{t("adminUsers.emailHint")}</span>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="label">{t("adminUsers.role")}</span>
            <select className="input w-full" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
              <option value="member">{roleName("member")}</option>
              <option value="admin">{roleName("admin")}</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="label">{t("adminUsers.employeeNoOptional")}</span>
            <input className="input w-full" dir="ltr" inputMode="numeric" value={employeeNo} onChange={(e) => setEmployeeNo(e.target.value)} />
          </label>
        </div>
      </div>
    </Sheet>
  );
}

/** What to hand the employee: the temporary password, shown this once, or how to sign in with SSO. */
function IssuedDialog({ name, email, password, sso, onClose }: { name: string; email: string; password: string | null; sso: string | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Sheet title={password ? t("adminUsers.issuedPassword", { name }) : t("adminUsers.added", { name })} subtitle={<span dir="ltr">{email}</span>} submitLabel={t("adminUsers.done")} onSubmit={onClose} onClose={onClose}>
      {password ? (
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-2 rounded-lg border border-line bg-sunken p-3">
            <code dir="ltr" className="flex-1 select-all text-lg tracking-wider">
              {password}
            </code>
            <button
              type="button"
              className="btn-secondary h-8"
              onClick={() => {
                void navigator.clipboard?.writeText(password).then(() => setCopied(true));
              }}
            >
              <Icon name="copy" size={14} /> {copied ? t("adminUsers.copied") : t("adminUsers.copy")}
            </button>
          </div>
          <p className="text-sm text-muted">{t("adminUsers.shownOnce")}</p>
          {sso && <p className="text-xs text-muted">{t("adminUsers.alsoSso", { sso })}</p>}
        </div>
      ) : (
        <div className="mt-4 space-y-2 text-sm text-muted">
          <p>{sso ? t("adminUsers.ssoSignIn", { sso }) : t("adminUsers.ready")}</p>
          {sso && <p className="text-xs">{t("adminUsers.ssoNeedPassword")}</p>}
        </div>
      )}
    </Sheet>
  );
}

/** Role (active accounts only) and the identifiers my_records matches on. Saves only what changed. */
function EditUserDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const setRole = useMutation(api.admin.setRole);
  const setIdentifiers = useMutation(api.admin.setIdentifiers);
  const [role, setRoleValue] = useState(user.workspaceRole ?? "member");
  const [nationalId, setNationalId] = useState(user.nationalId ?? "");
  const [employeeNo, setEmployeeNo] = useState(user.employeeNo ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canRole = user.status === "active" && !!user.workspaceRole;
  const save = async () => {
    setError("");
    setBusy(true);
    try {
      const patch: { nationalId?: string | null; employeeNo?: string | null } = {};
      if (nationalId.trim() !== (user.nationalId ?? "")) patch.nationalId = nationalId.trim() || null;
      if (employeeNo.trim() !== (user.employeeNo ?? "")) patch.employeeNo = employeeNo.trim() || null;
      if (Object.keys(patch).length) await setIdentifiers({ userId: user._id as any, ...patch });
      if (canRole && role !== user.workspaceRole) await setRole({ userId: user._id as any, role: role as any });
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={user.name ?? "—"} subtitle={<span dir="ltr">{user.email}</span>} error={error} busy={busy} onSubmit={save} onClose={onClose}>
        <div className="mt-4 space-y-3">
          <label className="block text-sm">
            <span className="label">{t("adminUsers.role")}</span>
            {canRole ? (
              <select className="input w-full" value={role} onChange={(e) => setRoleValue(e.target.value as typeof role)}>
                <option value="member">{roleName("member")}</option>
                <option value="admin">{roleName("admin")}</option>
              </select>
            ) : (
              <span className="block text-xs text-muted">{t("adminUsers.roleAfterActivation")}</span>
            )}
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="label">{t("adminUsers.employeeNo")}</span>
              <input className="input w-full" dir="ltr" inputMode="numeric" value={employeeNo} onChange={(e) => setEmployeeNo(e.target.value)} autoFocus />
            </label>
            <label className="block text-sm">
              <span className="label">{t("adminUsers.nationalId")}</span>
              <input className="input w-full" dir="ltr" inputMode="numeric" value={nationalId} onChange={(e) => setNationalId(e.target.value)} />
            </label>
          </div>
          <p className="text-xs text-muted">{t("adminUsers.idsHint")}</p>
        </div>
    </Sheet>
  );
}

type StaffMapping = { email: string; nationalId: string | null; employeeNo: string | null };
type StaffRow = { rowNo: number; email: string; nationalId: string | null; employeeNo: string | null; status: "set" | "same" | "notFound" | "conflict" | "invalid"; reason: string | null; name: string | null; current: { nationalId: string | null; employeeNo: string | null } | null };
type StaffAnalysis = { ok: boolean; errors: string[]; headers: string[]; mapping: StaffMapping; rows: StaffRow[]; counts: Record<StaffRow["status"], number> };

const STAFF_STATUS: Record<StaffRow["status"], { label: Key; tone: string }> = {
  set: { label: "adminUsers.staff.set", tone: "text-positive" },
  same: { label: "adminUsers.staff.same", tone: "text-muted" },
  notFound: { label: "adminUsers.staff.notFound", tone: "text-warning" },
  conflict: { label: "adminUsers.staff.conflict", tone: "text-negative" },
  invalid: { label: "adminUsers.staff.invalid", tone: "text-negative" },
};

async function fileBase64(file: File) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * National ids / employee numbers from a staff file (plans/17 §2): upload, check which column is
 * which, see row by row what will be saved and what can't be, then save. Rows are matched to
 * accounts by email; an empty cell never clears a number.
 */
function StaffFileDialog({ onClose }: { onClose: () => void }) {
  const analyze = useAction(api.staffFile.analyze);
  const apply = useAction(api.staffFile.apply);
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [a, setA] = useState<StaffAnalysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const run = async (data: string, mapping?: StaffMapping) => {
    setBusy(true);
    setError("");
    try {
      setA((await analyze({ dataBase64: data, ...(mapping ? { mapping } : {}) })) as StaffAnalysis);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remap = (patch: Partial<StaffMapping>) => file && a && void run(file.data, { ...a.mapping, ...patch });
  const pick = (label: string, value: string | null, onChange: (v: string | null) => void, optional: boolean) => (
    <label className="block text-sm">
      <span className="label">{label}</span>
      <select className="input w-full" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{optional ? t("adminUsers.staff.none") : t("adminUsers.staff.choose")}</option>
        {a?.headers.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Sheet
      wide
      title={t("adminUsers.fromFile")}
      subtitle={t("adminUsers.staff.subtitle")}
      error={error}
      busy={busy}
      submitLabel={done ? t("common.close") : a?.ok ? t("adminUsers.staff.saveN", { n: a.counts.set }) : t("common.save")}
      onClose={onClose}
      onSubmit={async () => {
        if (done) return onClose();
        if (!file || !a?.ok || a.counts.set === 0) return;
        setBusy(true);
        setError("");
        try {
          const r = await apply({ dataBase64: file.data, mapping: a.mapping, fileName: file.name });
          setDone(`${tn("adminUsers.staff.saved", r.set)}${r.unchanged ? t("adminUsers.staff.unchanged", { n: r.unchanged }) : ""}${r.skipped ? tn("adminUsers.staff.skipped", r.skipped) : ""}.`);
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="mt-4 space-y-3">
        {done ? (
          <p className="rounded-lg bg-positive-soft p-3 text-sm text-positive">{done}</p>
        ) : (
          <input
            type="file"
            aria-label={t("adminUsers.staff.fileLabel")}
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              setA(null);
              if (!f) return;
              const data = await fileBase64(f);
              setFile({ name: f.name, data });
              await run(data);
            }}
          />
        )}
        {!done && a && a.headers.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-3">
            {pick(t("adminUsers.staff.email"), a.mapping.email, (v) => remap({ email: v ?? "" }), false)}
            {pick(t("adminUsers.nationalId"), a.mapping.nationalId, (v) => remap({ nationalId: v }), true)}
            {pick(t("adminUsers.employeeNo"), a.mapping.employeeNo, (v) => remap({ employeeNo: v }), true)}
          </div>
        )}
        {!done && a && !a.ok && (
          <ul className="alert-negative list-disc ps-5">
            {a.errors.map((e, i) => (
              <li key={i}>{say(e)}</li>
            ))}
          </ul>
        )}
        {!done && a?.ok && (
          <>
            <p className="text-sm num">
              {(Object.keys(STAFF_STATUS) as StaffRow["status"][])
                .filter((k) => a.counts[k] > 0)
                .map((k) => (
                  <span key={k} className={`me-3 ${STAFF_STATUS[k].tone}`}>
                    {t(STAFF_STATUS[k].label)}: {a.counts[k]}
                  </span>
                ))}
            </p>
            <div className="max-h-[40vh] overflow-auto rounded border border-line">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-sunken">
                  <tr>
                    <th className="th">{t("adminUsers.staff.row")}</th>
                    <th className="th">{t("adminUsers.staff.employee")}</th>
                    <th className="th">{t("adminUsers.nationalId")}</th>
                    <th className="th">{t("adminUsers.employeeNo")}</th>
                    <th className="th">{t("adminUsers.staff.result")}</th>
                  </tr>
                </thead>
                <tbody>
                  {a.rows.map((r) => {
                    const cell = (f: "nationalId" | "employeeNo") => {
                      const now = r.current?.[f] ?? null;
                      if (!r[f]) return <span className="text-faint">{now ?? ""}</span>;
                      if (now && now !== r[f])
                        return (
                          <span>
                            <s className="text-faint">{now}</s> {r[f]}
                          </span>
                        );
                      return r[f];
                    };
                    return (
                      <tr key={r.rowNo} className="border-t border-rule">
                        <td className="td num">{r.rowNo}</td>
                        <td className="td">
                          {r.name && <div>{r.name}</div>}
                          <div className="text-faint" dir="ltr">
                            {r.email}
                          </div>
                        </td>
                        <td className="td num" dir="ltr">
                          {cell("nationalId")}
                        </td>
                        <td className="td num" dir="ltr">
                          {cell("employeeNo")}
                        </td>
                        <td className={`td ${STAFF_STATUS[r.status].tone}`}>
                          {t(STAFF_STATUS[r.status].label)}
                          {r.reason && <div className="text-faint">{say(r.reason)}</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** Modal form: centred card on desktop, bottom sheet on phones. Escape or a backdrop click closes it. */
function Sheet({
  title,
  subtitle,
  error,
  busy,
  submitLabel = t("adminUsers.sheetSave"),
  wide = false,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  error?: string;
  busy?: boolean;
  submitLabel?: string;
  wide?: boolean;
  onSubmit: () => void | Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[100] grid place-items-end bg-black/30 backdrop-blur-[2px] sm:place-items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        className={`card max-h-[90dvh] w-full animate-rise overflow-y-auto rounded-b-none p-5 shadow-xl ${wide ? "sm:max-w-3xl" : "sm:max-w-md"} sm:rounded-b-lg`}
        onSubmit={(e) => {
          e.preventDefault();
          void onSubmit();
        }}
      >
        <p id="sheet-title" className="font-medium">
          {title}
        </p>
        {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
        {error && <p className="alert-negative mt-3">{error}</p>}
        {children}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? t("common.saving") : submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

type AdminSpace = NonNullable<ReturnType<typeof useQuery<typeof api.admin.spaces>>>[number];

export function SpacesAdmin() {
  const users = useQuery(api.admin.users);
  const spaces = useQuery(api.admin.spaces);
  const [dialog, setDialog] = useState<"new" | string | null>(null);
  const [q, setQ] = useState("");
  const active = users?.filter((u) => u.status === "active" && u.workspaceRole) ?? [];
  const needle = q.trim();
  const shown = (spaces ?? []).filter((s) => !needle || s.name.includes(needle) || s.managers.some((m) => m.name.includes(needle)));
  const editing = dialog && dialog !== "new" ? spaces?.find((s) => s._id === dialog) : undefined;

  return (
    <div>
      <PageHeader
        title={t("adminUsers.spaces.title")}
        subtitle={t("adminUsers.spaces.subtitle")}
        actions={
          <button className="btn-primary" onClick={() => setDialog("new")}>
            <Icon name="plus" /> {t("adminUsers.spaces.new")}
          </button>
        }
      />
      {(spaces?.length ?? 0) > 6 && (
        <div className="relative mb-3 sm:max-w-xs">
          <Icon name="search" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
          <input className="input w-full ps-9" type="search" placeholder={t("adminUsers.spaces.search")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      {spaces === undefined ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : spaces.length === 0 ? (
        <EmptyState icon="folder" title={t("adminUsers.spaces.empty")} action={<button className="btn-primary" onClick={() => setDialog("new")}>{t("adminUsers.spaces.createFirst")}</button>}>
          {t("adminUsers.spaces.emptyBody")}
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState icon="folder" title={t("adminUsers.noResults")} />
      ) : (
        <ul className="card divide-y divide-rule overflow-hidden">
          {shown.map((s) => (
            <li key={s._id} className="flex items-center gap-3 px-4 py-3">
              <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${s.everyone ? "bg-primary-soft text-primary" : s.sensitive ? "bg-warning-soft text-warning" : "bg-active text-muted"}`} aria-hidden>
                <Icon name={s.everyone ? "globe" : s.sensitive ? "lock" : "folder"} size={16} />
              </span>
              <button className="min-w-0 flex-1 text-start" onClick={() => setDialog(s._id)} title={t("adminUsers.spaces.settings")}>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{s.name}</span>
                  {s.everyone && <span className="badge-primary">{t("adminUsers.spaces.everyone")}</span>}
                  {s.sensitive && <span className="badge-warning">{t("adminUsers.spaces.sensitive")}</span>}
                  {s.iAmMember && <span className="badge">{t("adminUsers.spaces.iAmMember")}</span>}
                </p>
                <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted">
                  <span className={s.managers.length ? "" : "text-warning"}>
                    {s.managers.length
                      ? t("adminUsers.spaces.managersLine", { label: s.managers.length > 1 ? t("adminUsers.spaces.managers") : t("adminUsers.spaces.manager"), names: joinList(s.managers.map((m) => m.name)) })
                      : t("adminUsers.spaces.noManager")}
                  </span>
                  <span className="num">{tn("adminUsers.spaces.members", s.memberCount)}</span>
                </p>
              </button>
              <Menu className="shrink-0" label={t("adminUsers.optionsFor", { name: s.name })} items={[{ label: t("adminUsers.spaces.settings"), icon: "pencil", onSelect: () => setDialog(s._id) }]} />
            </li>
          ))}
        </ul>
      )}
      {dialog === "new" && <SpaceDialog active={active} onClose={() => setDialog(null)} />}
      {editing && <SpaceDialog key={editing._id} space={editing} active={active} onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Create a shared space, or edit one: name, flags, and add a manager. Saves only what changed. */
function SpaceDialog({ space, active, onClose }: { space?: AdminSpace; active: { _id: string; name: string | null; email: string | null }[]; onClose: () => void }) {
  const createSpace = useMutation(api.admin.createSharedSpace);
  const setManager = useMutation(api.admin.setSpaceManager);
  const updateSpace = useMutation(api.admin.updateSpace);
  const [name, setName] = useState(space?.name ?? "");
  const [managerId, setManagerId] = useState("");
  const [everyone, setEveryone] = useState(space?.everyone ?? false);
  const [sensitive, setSensitive] = useState(space?.sensitive ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const managerIds = new Set<string>(space?.managers.map((m) => m.userId) ?? []);
  const candidates = active.filter((u) => !managerIds.has(u._id));
  const save = async () => {
    setError("");
    setBusy(true);
    try {
      if (!space) await createSpace({ name, managerId: managerId as any, everyone, sensitive });
      else {
        const patch: { name?: string; everyone?: boolean; sensitive?: boolean } = {};
        if (name.trim() && name.trim() !== space.name) patch.name = name.trim();
        if (everyone !== space.everyone) patch.everyone = everyone;
        if (sensitive !== space.sensitive) patch.sensitive = sensitive;
        if (Object.keys(patch).length) await updateSpace({ spaceId: space._id as any, ...patch });
        if (managerId) await setManager({ spaceId: space._id as any, userId: managerId as any });
      }
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      title={space ? t("adminUsers.spaces.settings") : t("adminUsers.spaces.newShared")}
      subtitle={space ? <span className="num">{tn("adminUsers.spaces.members", space.memberCount)}</span> : undefined}
      error={error}
      busy={busy}
      submitLabel={space ? t("adminUsers.sheetSave") : t("adminUsers.spaces.create")}
      onSubmit={save}
      onClose={onClose}
    >
      <div className="mt-4 space-y-4">
        <label className="block text-sm">
          <span className="label">{t("common.name")}</span>
          <input className="input w-full" placeholder={t("adminUsers.spaces.namePlaceholder")} value={name} onChange={(e) => setName(e.target.value)} required autoFocus={!space} />
        </label>
        <div className="text-sm">
          <span className="label">{space ? t("adminUsers.spaces.managers") : t("adminUsers.spaces.manager")}</span>
          {space && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {space.managers.length ? (
                space.managers.map((m) => (
                  <span key={m.userId} className="badge h-6 px-2 text-xs">
                    {m.name}
                  </span>
                ))
              ) : (
                <span className="text-xs text-warning">{t("adminUsers.spaces.noManagerYet")}</span>
              )}
            </div>
          )}
          <select className="input w-full" aria-label={space ? t("adminUsers.spaces.addManager") : t("adminUsers.spaces.manager")} value={managerId} onChange={(e) => setManagerId(e.target.value)} required={!space}>
            <option value="">{space ? t("adminUsers.spaces.addManagerOption") : t("adminUsers.spaces.chooseEmployee")}</option>
            {candidates.map((u) => (
              <option key={u._id} value={u._id}>
                {u.name ?? u.email}
              </option>
            ))}
          </select>
          {space && <span className="mt-1 block text-xs text-muted">{t("adminUsers.spaces.addManagerHint")}</span>}
        </div>
        <div className="grid gap-2">
          <Toggle checked={everyone} onChange={setEveryone} title={t("adminUsers.spaces.everyone")} detail={t("adminUsers.spaces.everyoneDetail")} />
          <Toggle checked={sensitive} onChange={setSensitive} title={t("adminUsers.spaces.sensitive")} detail={t("adminUsers.spaces.sensitiveDetail")} />
        </div>
      </div>
    </Sheet>
  );
}

function Toggle({ checked, onChange, title, detail }: { checked: boolean; onChange: (v: boolean) => void; title: string; detail: string }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${checked ? "border-primary bg-primary-soft" : "border-line hover:border-control"}`}>
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted">{detail}</span>
      </span>
    </label>
  );
}
