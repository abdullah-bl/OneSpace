// A certificate template is a Word file (plans/17 §3): the manager designs it in Word and writes
// {{variables}} where the data goes. Here: pick the record set, upload the .docx (or download a
// ready one to start from), check that each variable found its column, look at the real
// preview, save. Every save is a new version that a manager approves before use.

import { useEffect, useState } from "react";
import { useAction, useQuery } from "onebase/react";
import { api, errorText } from "./lib";
import { joinList, say, t, tx, type Key } from "./i18n";

type Variable = { name: string; reserved: string | null; column: string | null };
type Analysis = { variables: Variable[]; unmatched: string[]; missingFonts: string[] };
/** Editing: the template, and its current mapping (variable as written -> column key). */
export type WordStart = { templateId: string; name: string; recordSetId: string; mapping: Record<string, string> };

const RESERVED_LABEL: Record<string, Key> = { serial: "wordTpl.reserved.serial", verifyCode: "wordTpl.reserved.verifyCode", issuedDate: "wordTpl.reserved.issuedDate" };
/** The reserved variables as the chips offer them, in the reader's language (the server reads both: onebase/lib/docxTemplate.ts RESERVED). */
const RESERVED_VAR: Key[] = ["wordTpl.var.serial", "wordTpl.var.verifyCode", "wordTpl.var.issuedDate"];

async function fileBase64(file: File) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

export function saveBase64(base64: string, fileName: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function WordTemplate({ spaceId, start, onDone }: { spaceId: string; start?: WordStart; onDone: () => void }) {
  const sets = useQuery(api.records.sets, { spaceId: spaceId as any });
  const analyze = useAction(api.templates.analyzeWord);
  const previewWord = useAction(api.templates.previewWord);
  const saveWord = useAction(api.templates.saveWord);
  const sample = useAction(api.templates.sampleWord);
  const download = useAction(api.templates.downloadWord);

  const [name, setName] = useState(start?.name ?? "");
  const [recordSetId, setRecordSetId] = useState(start?.recordSetId ?? "");
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>(start?.mapping ?? {});
  const [a, setA] = useState<Analysis | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "read" | "preview" | "save">("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  const set = sets?.find((s) => s._id === recordSetId);
  const hasFile = Boolean(file || start?.templateId);
  const args = () => ({ spaceId: spaceId as any, recordSetId: recordSetId as any, ...(file ? { dataBase64: file.data } : {}), ...(start?.templateId ? { templateId: start.templateId as any } : {}), mapping });

  // Read the file's variables (and preview when every one has a column) when the file, the set or a mapping changes.
  const key = JSON.stringify([recordSetId, file?.name, file?.data.length, mapping]);
  useEffect(() => {
    if (!recordSetId || !hasFile) return;
    let live = true;
    setError("");
    setBusy("read");
    analyze(args())
      .then(async (r) => {
        if (!live) return;
        setA(r);
        if (r.unmatched.length === 0 && r.variables.some((x) => !x.reserved)) {
          setBusy("preview");
          const p = await previewWord(args());
          if (!live) return;
          setImage(p.image);
          if (p.error) setError(say(p.error));
        } else setImage(null);
      })
      .catch((e) => live && (setA(null), setError(errorText(e))))
      .finally(() => live && setBusy(""));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const copy = (header: string) => {
    void navigator.clipboard?.writeText(`{{${header}}}`).catch(() => {});
    setCopied(header);
    setTimeout(() => setCopied(""), 1200);
  };

  const fields = a?.variables.filter((x) => !x.reserved) ?? [];
  const ready = !!name.trim() && !!recordSetId && hasFile && !!a && a.unmatched.length === 0 && fields.length > 0;

  return (
    <div className="card space-y-4 p-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="label">{t("wordTpl.name")}</span>
          <input className="input w-full" placeholder={t("wordTpl.namePlaceholder")} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block">
          <span className="label">{t("wordTpl.dataFrom")}</span>
          <select
            className="input w-full"
            value={recordSetId}
            onChange={(e) => {
              setRecordSetId(e.target.value);
              setMapping({});
            }}
          >
            <option value="">{t("wordTpl.pickSet")}</option>
            {sets?.map((s) => (
              <option key={s._id} value={s._id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {set && (
        <>
          <div className="space-y-2 rounded-lg bg-sunken p-3">
            <p>
              {t("wordTpl.howTo")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {set.columns
                .filter((c) => c.key !== set.subjectColumn)
                .map((c) => (
                  <button key={c.key} type="button" className="rounded border border-line bg-surface px-2 py-0.5 text-xs" onClick={() => copy(c.header)} title={t("wordTpl.copy")}>
                    {copied === c.header ? t("wordTpl.copied") : `{{${c.header}}}`}
                  </button>
                ))}
              {RESERVED_VAR.map((k) => t(k)).map((r) => (
                <button key={r} type="button" className="rounded border border-dashed border-line px-2 py-0.5 text-xs text-muted" onClick={() => copy(r)} title={t("wordTpl.filledAtIssue")}>
                  {copied === r ? t("wordTpl.copied") : `{{${r}}}`}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="btn-primary cursor-pointer">
              {file || start?.templateId ? t("wordTpl.otherFile") : t("wordTpl.upload")}
              <input
                type="file"
                aria-label={t("wordTpl.file")}
                className="hidden"
                accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  // A replacement file keeps the choices made for variables of the same name.
                  setFile({ name: f.name, data: await fileBase64(f) });
                  if (!name.trim()) setName(f.name.replace(/\.docx$/i, ""));
                }}
              />
            </label>
            {file && <span className="text-muted">{file.name}</span>}
            {!file && start?.templateId && (
              <button type="button" className="btn-ghost" onClick={() => download({ templateId: start.templateId as any }).then((r) => saveBase64(r.base64, r.fileName)).catch((e) => setError(errorText(e)))}>
                {t("wordTpl.downloadCurrent")}
              </button>
            )}
            {!hasFile && (
              <button type="button" className="btn-ghost" onClick={() => sample({ spaceId: spaceId as any, recordSetId: recordSetId as any, name }).then((r) => saveBase64(r.base64, r.fileName)).catch((e) => setError(errorText(e)))}>
                {t("wordTpl.downloadSample")}
              </button>
            )}
          </div>
        </>
      )}

      {busy === "read" && <p className="text-muted">{t("wordTpl.reading")}</p>}

      {a && (
        <div className="overflow-auto rounded border border-line">
          <table className="w-full text-xs">
            <thead className="bg-sunken">
              <tr>
                <th className="th">{t("wordTpl.variable")}</th>
                <th className="th">{t("wordTpl.filledFrom")}</th>
              </tr>
            </thead>
            <tbody>
              {a.variables.map((x) => (
                <tr key={x.name} className="border-t border-rule">
                  <td className="td" dir="auto">{`{{${x.name}}}`}</td>
                  <td className="td">
                    {x.reserved ? (
                      <span className="text-muted">{t("wordTpl.atIssue", { name: RESERVED_LABEL[x.reserved] ? t(RESERVED_LABEL[x.reserved]!) : x.reserved })}</span>
                    ) : (
                      <select
                        className={`input h-8 ${x.column ? "" : "border-negative"}`}
                        aria-label={t("wordTpl.columnFor", { name: x.name })}
                        value={x.column ?? ""}
                        onChange={(e) => setMapping({ ...mapping, [x.name]: e.target.value })}
                      >
                        <option value="">{t("wordTpl.pickColumn")}</option>
                        {set?.columns.map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.header}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                </tr>
              ))}
              {a.variables.length === 0 && (
                <tr>
                  <td colSpan={2} className="td text-warning">
                    {t("wordTpl.noVariables", { example: `{{${t("wordTpl.exampleVar")}}}` })}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {a && a.unmatched.length > 0 && <p className="text-xs text-negative">{t("wordTpl.unmatched")}</p>}
      {a && a.missingFonts.length > 0 && (
        <p className="rounded-lg bg-warning-soft p-2 text-xs">
          {tx("wordTpl.missingFonts", { fonts: <b>{joinList(a.missingFonts)}</b> })}
        </p>
      )}

      {busy === "preview" && <p className="text-muted">{t("wordTpl.previewing")}</p>}
      {image && (
        <figure className="space-y-1">
          <figcaption className="text-xs text-muted">{t("wordTpl.previewCaption")}</figcaption>
          <img src={image} alt={t("wordTpl.previewAlt")} className="w-full border border-line" />
        </figure>
      )}

      {error && <p className="alert-negative">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-primary"
          disabled={!ready || !!busy}
          onClick={async () => {
            setError("");
            setBusy("save");
            try {
              await saveWord({ ...args(), name });
              onDone();
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy("");
            }
          }}
        >
          {busy === "save" ? t("common.saving") : start?.templateId ? t("wordTpl.saveVersion") : t("wordTpl.save")}
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          {t("common.cancel")}
        </button>
        <span className="text-xs text-muted">{t("wordTpl.needsApproval")}</span>
      </div>
    </div>
  );
}
