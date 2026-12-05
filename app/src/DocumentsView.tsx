// Templates and official documents of a space. A template is a Word file with {{variables}}
// (plans/17 §3, WordTemplate.tsx); managers save versions and approve them. Older layout
// templates keep issuing as they are. Documents are issued in batches (plans/17 §4): pick rows of the template's record set
// (by default every row without a document), members create drafts, a manager approves and
// issues in one act. The text of a document only ever comes from the template and the record.

import { ask } from "./ui";
import { useState } from "react";
import { useAction, useMutation, useOnebase, useQuery } from "onebase/react";
import { api, errorText, formatDate, type SpaceInfo } from "./lib";
import { WordTemplate, type WordStart } from "./WordTemplate";
import { joinList, say, t, tn, tx, type Key } from "./i18n";

const STATUS: Record<string, Key> = { draft: "docs.status.draft", approved: "docs.status.approved", issued: "docs.status.issued", rejected: "docs.status.rejected" };

export function DocumentsTab({ space }: { space: SpaceInfo }) {
  const templates = useQuery(api.templates.list, { spaceId: space._id as any });
  const docs = useQuery(api.documents.list, { spaceId: space._id as any });
  const approveAndIssue = useAction(api.documents.approveAndIssue);
  const reject = useMutation(api.documents.reject);
  const issue = useAction(api.documents.issue);
  const requestDownload = useMutation(api.documents.requestDownload);
  const [error, setError] = useState("");
  const run = (fn: () => Promise<unknown>) => {
    setError("");
    fn().catch((e) => setError(errorText(e)));
  };
  const drafts = (docs ?? []).filter((d) => d.status === "draft");
  const [designing, setDesigning] = useState<{ start?: WordStart } | null>(null);
  return (
    <div className="space-y-6">
      {error && <p className="rounded-lg bg-negative-soft p-2 text-sm text-negative">{error}</p>}
      <section className="space-y-2">
        <h2 className="section-title">{t("docs.templates")}</h2>
        {space.canManage && !designing && (
          <button className="btn-ghost" onClick={() => setDesigning({})}>
            {t("docs.newTemplate")}
          </button>
        )}
        {designing && <WordTemplate key={designing.start?.templateId ?? "new"} spaceId={space._id} start={designing.start} onDone={() => setDesigning(null)} />}
        <div className="card divide-y divide-rule">
          {templates?.map((x) => <TemplateRow key={x._id} tpl={x} canManage={space.canManage} onEdit={(start) => setDesigning({ start })} />)}
          {templates?.length === 0 && <div className="p-3 text-sm text-faint">{t("docs.noTemplates")}</div>}
        </div>
      </section>
      {space.canWrite && templates && templates.some((x) => x.approvedVersion) && <IssuePanel templates={templates.filter((x) => x.approvedVersion)} canManage={space.canManage} />}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="section-title flex-1">{t("docs.documents")}</h2>
          {space.canManage && drafts.length > 0 && (
            <button
              className="btn-primary"
              onClick={() =>
                void ask(t("docs.approveAllAsk", { count: tn("docs.drafts", drafts.length) })).then((ok) => {
                  if (ok) void run(() => approveAndIssue({ documentIds: drafts.map((d) => d._id as any) }).then(failedText));
                })
              }
            >
              {t("docs.approveAll", { n: drafts.length })}
            </button>
          )}
        </div>
        <div className="card overflow-auto">
          <table className="w-full text-sm">
            <thead className="bg-sunken">
              <tr>
                <th className="th">{t("docs.template")}</th>
                <th className="th">{t("docs.data")}</th>
                <th className="th">{t("docs.status")}</th>
                <th className="th">{t("docs.approval")}</th>
                <th className="th"></th>
              </tr>
            </thead>
            <tbody>
              {docs?.map((d) => (
                <tr key={d._id} className="border-t border-rule align-top">
                  <td className="td">
                    {d.templateName} <span className="text-xs text-faint">{t("docs.versionShort", { n: d.templateVersion })}</span>
                  </td>
                  <td className="td text-xs">
                    {Object.values(d.data).join(" · ")}
                    <div className="text-faint">{t("docs.requestedBy", { name: d.requestedByName ?? "", date: formatDate(d.requestedAt) })}</div>
                  </td>
                  <td className="td">{STATUS[d.status] ? t(STATUS[d.status]!) : d.status}</td>
                  <td className="td text-xs">
                    {d.approvedByName && <div>{t("docs.approvedBy", { name: d.approvedByName })}</div>}
                    {d.serial && (
                      <div dir="ltr" className="text-start">
                        {d.serial} · {d.verifyCode}
                      </div>
                    )}
                    {d.sha256 && <div className="truncate text-[10px] text-faint" dir="ltr" title={d.sha256}>sha256 {d.sha256.slice(0, 16)}…</div>}
                  </td>
                  <td className="td whitespace-nowrap">
                    {d.status === "draft" && space.canManage && (
                      <>
                        <button className="btn-primary" onClick={() => void ask(t("docs.approveOneAsk")).then((ok) => { if (ok) void run(() => approveAndIssue({ documentIds: [d._id as any] }).then(failedText)); })}>
                          {t("docs.approveIssue")}
                        </button>
                        <button className="btn-ghost" onClick={() => run(() => reject({ documentId: d._id as any }))}>
                          {t("docs.reject")}
                        </button>
                      </>
                    )}
                    {d.status === "approved" && space.canWrite && (
                      <button className="btn-primary" onClick={() => run(() => issue({ documentId: d._id as any }))}>
                        {t("docs.issue")}
                      </button>
                    )}
                    {d.status === "issued" && (
                      <button className="btn-ghost" onClick={() => run(async () => window.open(await requestDownload({ documentId: d._id as any }), "_blank", "noopener"))}>
                        {t("docs.downloadPdf")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {docs?.length === 0 && <div className="p-3 text-sm text-faint">{t("docs.noDocs")}</div>}
        </div>
        <p className="text-xs text-muted">
          {tx("docs.verifyNote", { link: <a className="underline" href="/verify" target="_blank" rel="noopener">{t("docs.verifyLink")}</a> })}
        </p>
      </section>
    </div>
  );
}

function TemplateRow({
  tpl,
  canManage,
  onEdit,
}: {
  tpl: { _id: string; name: string; currentVersion: number; approvedVersion: number | null; recordSetId: string | null; format: "docx" | "layout" };
  canManage: boolean;
  onEdit: (start: WordStart) => void;
}) {
  const approveVersion = useMutation(api.templates.approveVersion);
  const client = useOnebase();
  const [error, setError] = useState("");
  const edit = async () => {
    setError("");
    try {
      const r = await client.query(api.templates.versions, { templateId: tpl._id as any });
      const cur = r.versions.find((x) => x.version === tpl.currentVersion)!;
      const mapping = Object.fromEntries(cur.fieldsSchema.map((f) => [f.label, cur.dataBinding.fields[f.key]!]));
      onEdit({ templateId: tpl._id, name: tpl.name, recordSetId: cur.dataBinding.recordSetId, mapping });
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 p-3 text-sm">
      <div className="flex-1">
        <div className="font-bold">{tpl.name}</div>
        <div className="text-xs text-muted">
          {t("docs.templateMeta", { format: tpl.format === "docx" ? t("docs.formatWord") : t("docs.formatLayout"), n: tpl.currentVersion, approved: tpl.approvedVersion ?? t("docs.noneApproved") })}
        </div>
      </div>
      {canManage && tpl.format === "docx" && (
        <button className="btn-ghost" onClick={() => void edit()}>
          {t("docs.edit")}
        </button>
      )}
      {canManage && tpl.approvedVersion !== tpl.currentVersion && (
        <button className="btn-primary" onClick={() => approveVersion({ templateId: tpl._id as any, version: tpl.currentVersion }).catch((e) => setError(errorText(e)))}>
          {t("docs.approveVersion", { n: tpl.currentVersion })}
        </button>
      )}
      {error && <span className="text-negative">{error}</span>}
    </div>
  );
}

const failedText = (r: { failed: { error: string }[] }) => {
  if (r.failed.length) throw new Error(t("docs.failed", { n: r.failed.length, errors: joinList([...new Set(r.failed.map((f) => say(f.error)))]) }));
};

const ROW_STATUS: Record<string, Key> = { none: "docs.row.none", draft: "docs.row.draft", approved: "docs.row.approved", issued: "docs.row.issued" };

/**
 * Issue from the record set (plans/17 §4): the template's rows with the state of each one's
 * document, rows without one ticked. A manager approves and issues the selection in one act;
 * other members create drafts for the manager.
 */
function IssuePanel({ templates, canManage }: { templates: { _id: string; name: string }[]; canManage: boolean }) {
  const [templateId, setTemplateId] = useState(templates[0]?._id ?? "");
  const r = useQuery(api.documents.rowsForTemplate, templateId ? { templateId: templateId as any } : "skip");
  const requestMany = useMutation(api.documents.requestMany);
  const approveAndIssue = useAction(api.documents.approveAndIssue);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const selectable = (status: string) => status === "none" || (canManage && (status === "draft" || status === "approved"));
  const rows = r?.rows ?? [];
  // Until the user changes it, the selection is every row without a document.
  const selected = picked ?? new Set(rows.filter((x) => x.status === "none").map((x) => x.recordId as string));
  const chosen = rows.filter((x) => selected.has(x.recordId) && selectable(x.status));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };

  const go = async () => {
    setError("");
    setMessage("");
    const n = chosen.length;
    if (!n) return;
    if (canManage && !(await ask(t("docs.issueAsk", { count: tn("docs.docs", n) })))) return;
    setBusy(true);
    try {
      const fresh = chosen.filter((x) => x.status === "none").map((x) => x.recordId as any);
      const made = fresh.length ? await requestMany({ templateId: templateId as any, recordIds: fresh }) : { documents: [] as { documentId: string }[], created: 0 };
      if (!canManage) {
        setMessage(tn("docs.created", made.created));
      } else {
        const ids = [...made.documents.map((d) => d.documentId), ...chosen.filter((x) => x.documentId).map((x) => x.documentId as string)];
        const res = await approveAndIssue({ documentIds: ids as any });
        setMessage(tn("docs.issued", res.issued.length));
        failedText(res);
      }
      setPicked(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card space-y-3 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold">{t("docs.issueLabel")}</span>
        <select
          className="input"
          aria-label={t("docs.template")}
          value={templateId}
          onChange={(e) => {
            setTemplateId(e.target.value);
            setPicked(null);
          }}
        >
          {templates.map((x) => (
            <option key={x._id} value={x._id}>
              {x.name}
            </option>
          ))}
        </select>
        {r && (
          <span className="text-muted num">
            {r.counts.none > 0 ? <b className="text-ink">{t("docs.countNone", { n: r.counts.none })}</b> : t("docs.allHave")}
            {r.counts.draft > 0 && ` · ${tn("docs.drafts", r.counts.draft)}`}
            {r.counts.issued > 0 && ` · ${t("docs.countIssued", { n: r.counts.issued })}`}
          </span>
        )}
      </div>
      {rows.length > 0 && (
        <div className="max-h-[45vh] overflow-auto rounded border border-line">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-sunken">
              <tr>
                <th className="th">
                  <input
                    type="checkbox"
                    aria-label={t("docs.selectAll")}
                    checked={rows.filter((x) => selectable(x.status)).every((x) => selected.has(x.recordId))}
                    onChange={(e) => setPicked(new Set(e.target.checked ? rows.filter((x) => selectable(x.status)).map((x) => x.recordId as string) : []))}
                  />
                </th>
                {r!.fields.map((f) => (
                  <th key={f.key} className="th">
                    {f.label}
                  </th>
                ))}
                <th className="th">{t("docs.status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.recordId} className="border-t border-rule">
                  <td className="td">
                    <input type="checkbox" aria-label={t("docs.selectRow", { n: x.rowNo })} disabled={!selectable(x.status)} checked={selectable(x.status) && selected.has(x.recordId)} onChange={(e) => toggle(x.recordId, e.target.checked)} />
                  </td>
                  {r!.fields.map((f) => (
                    <td key={f.key} className="td">
                      {x.data[f.key]}
                    </td>
                  ))}
                  <td className="td text-muted">
                    {ROW_STATUS[x.status] ? t(ROW_STATUS[x.status]!) : x.status}
                    {x.serial && (
                      <span className="ms-1 text-faint" dir="ltr">
                        {x.serial}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary" disabled={busy || chosen.length === 0} onClick={() => void go()}>
          {busy ? t("docs.issuing") : canManage ? t("docs.approveIssueN", { n: chosen.length }) : t("docs.makeDrafts", { n: chosen.length })}
        </button>
        {!canManage && <span className="text-xs text-muted">{t("docs.managerApproves")}</span>}
        {message && <span className="text-positive">{message}</span>}
        {error && <span className="text-negative">{error}</span>}
      </div>
    </section>
  );
}
