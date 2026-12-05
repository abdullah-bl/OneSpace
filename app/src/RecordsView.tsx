// Structured records of a space: the manager starts a record set from an Excel file (plans/17:
// the file's columns are read, the manager chooses), later files are validated, previewed, then
// imported all-or-nothing as a new dated version; members browse the rows.

import { useState } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate, type SpaceInfo } from "./lib";
import { joinList, say, t, tn, tx, type Key } from "./i18n";

async function fileBase64(file: File) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

const TYPES = { text: "records.type.text", number: "records.type.number", date: "records.type.date", boolean: "records.type.boolean" } as const satisfies Record<string, Key>;

export function RecordsTab({ space }: { space: SpaceInfo }) {
  const sets = useQuery(api.records.sets, { spaceId: space._id as any });
  const [selected, setSelected] = useState<string | null>(null);
  const current = sets?.find((s) => s._id === selected) ?? sets?.[0];
  return (
    <div className="space-y-4">
      {space.canManage && space.kind === "shared" && <NewSetFromFile spaceId={space._id} />}
      {sets?.length === 0 && <p className="text-sm text-faint">{t("records.none")}</p>}
      {sets && sets.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {sets.map((s) => (
            <button key={s._id} className={current?._id === s._id ? "btn-primary" : "btn-ghost"} onClick={() => setSelected(s._id)}>
              {s.name}
            </button>
          ))}
        </div>
      )}
      {current && <SetView key={current._id} set={current} canManage={space.canManage} />}
    </div>
  );
}

type Kind = keyof typeof TYPES;
type Analysis = {
  ok: boolean;
  errors: string[];
  name: string;
  rowCount: number;
  columns: { header: string; type: Kind; required: boolean; idLike: boolean; samples: string[] }[];
  owner: { header: string; kind: "nationalId" | "employeeNo"; matched: number; distinct: number } | null;
  uniqueBy: string[];
};
type Choice = { header: string; use: boolean; type: Kind; required: boolean };

/**
 * A record set starts from the manager's own Excel file (plans/17): the file's columns are shown
 * with guessed types; the manager unticks what they don't want, confirms the owner column and
 * what must not repeat, and one click creates the set and imports the file. Nothing to type.
 */
function NewSetFromFile({ spaceId }: { spaceId: string }) {
  const analyze = useAction(api.records.analyzeFile);
  const create = useAction(api.records.createFromFile);
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [a, setA] = useState<Analysis | null>(null);
  const [name, setName] = useState("");
  const [cols, setCols] = useState<Choice[]>([]);
  const [owner, setOwner] = useState("");
  const [kind, setKind] = useState<"nationalId" | "employeeNo">("nationalId");
  const [unique, setUnique] = useState<string[]>([]);
  const [editUnique, setEditUnique] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState("");
  const [inputKey, setInputKey] = useState(0);

  const reset = () => {
    setFile(null);
    setA(null);
    setErrors([]);
    setEditUnique(false);
    setInputKey((k) => k + 1);
  };
  const used = cols.filter((c) => c.use);
  const label = (headers: string[]) => headers.join(" + ");

  return (
    <div className="card space-y-3 p-3">
      <div>
        <div className="text-sm font-bold">{t("records.newTitle")}</div>
        <p className="text-xs text-muted">{t("records.newHint")}</p>
      </div>
      <input
        key={inputKey}
        type="file"
        aria-label={t("records.excelFile")}
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          setA(null);
          setErrors([]);
          setDone("");
          if (!f) return;
          setBusy(true);
          try {
            const data = await fileBase64(f);
            const r = (await analyze({ spaceId: spaceId as any, fileName: f.name, dataBase64: data })) as Analysis;
            setFile({ name: f.name, data });
            setA(r);
            if (!r.ok) return setErrors(r.errors);
            setName(r.name);
            setCols(r.columns.map((c) => ({ header: c.header, use: true, type: c.type, required: c.required })));
            setOwner(r.owner?.header ?? "");
            setKind(r.owner?.kind ?? "nationalId");
            setUnique(r.uniqueBy);
          } catch (err) {
            setErrors([errorText(err)]);
          } finally {
            setBusy(false);
          }
        }}
      />
      {busy && <p className="text-sm text-muted">{t("records.reading")}</p>}
      {done && <p className="rounded-lg bg-positive-soft p-2 text-sm text-positive">{done}</p>}
      {a?.ok && file && (
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setErrors([]);
            setBusy(true);
            try {
              const r = await create({
                spaceId: spaceId as any,
                name,
                fileName: file.name,
                dataBase64: file.data,
                columns: used.map(({ header, type, required }) => ({ header, type, required })),
                ownerHeader: owner,
                ownerKind: kind,
                uniqueBy: unique.filter((h) => used.some((c) => c.header === h)),
              });
              if (!r.ok) return setErrors(r.errors);
              reset();
              setDone(t("records.created", { name, rows: tn("count.rows", r.rowCount) }));
            } catch (err) {
              setErrors([errorText(err)]);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="block text-sm">
            <span className="label">{t("records.setName")}</span>
            <input className="input w-full" value={name} onChange={(e) => setName(e.target.value)} required />
          </label>

          <div className="text-xs text-muted">{t("records.pickColumns", { rows: tn("count.rows", a.rowCount) })}</div>
          <div className="overflow-auto rounded border border-line">
            <table className="w-full text-sm">
              <thead className="bg-sunken">
                <tr>
                  <th className="th">{t("records.col.use")}</th>
                  <th className="th">{t("records.col.column")}</th>
                  <th className="th">{t("records.col.samples")}</th>
                  <th className="th">{t("records.col.type")}</th>
                  <th className="th">{t("records.col.required")}</th>
                </tr>
              </thead>
              <tbody>
                {cols.map((c, i) => {
                  const info = a.columns[i]!;
                  const set = (patch: Partial<Choice>) => setCols(cols.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                  return (
                    <tr key={c.header} className={`border-t border-rule ${c.use ? "" : "opacity-50"}`}>
                      <td className="td">
                        <input type="checkbox" aria-label={t("records.useColumn", { name: c.header })} checked={c.use} disabled={c.header === owner} onChange={(e) => set({ use: e.target.checked })} />
                      </td>
                      <td className="td font-medium">{c.header}</td>
                      <td className="td text-xs text-muted">{joinList(info.samples)}</td>
                      <td className="td">
                        <select className="input h-8" aria-label={t("records.typeOf", { name: c.header })} value={c.type} disabled={!c.use || c.header === owner} onChange={(e) => set({ type: e.target.value as Kind })}>
                          {Object.entries(TYPES).map(([k, l]) => (
                            <option key={k} value={k}>
                              {t(l)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="td">
                        <input type="checkbox" aria-label={t("records.requiredOf", { name: c.header })} checked={c.required || c.header === owner} disabled={!c.use || c.header === owner} onChange={(e) => set({ required: e.target.checked })} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="space-y-1 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="label m-0">{t("records.owner")}</span>
              <select
                className="input h-8"
                aria-label={t("records.ownerColumn")}
                value={owner}
                onChange={(e) => {
                  setOwner(e.target.value);
                  setCols(cols.map((c) => (c.header === e.target.value ? { ...c, use: true } : c)));
                  setUnique([e.target.value, ...unique.filter((h) => h !== owner && h !== e.target.value)]);
                }}
                required
              >
                <option value="">{t("records.pickColumn")}</option>
                {a.columns.map((c) => (
                  <option key={c.header} value={c.header}>
                    {c.header}
                  </option>
                ))}
              </select>
              <select className="input h-8" aria-label={t("records.numberKind")} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="nationalId">{t("records.nationalId")}</option>
                <option value="employeeNo">{t("records.employeeNo")}</option>
              </select>
            </div>
            {a.owner && a.owner.header === owner && (
              <p className="text-xs text-muted num">
                {t("records.matched", { matched: a.owner.matched, distinct: a.owner.distinct })}
              </p>
            )}
            {!a.owner && <p className="text-xs text-warning">{t("records.noOwner")}</p>}
          </div>

          {owner && (
            <div className="space-y-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  {tx("records.unique", { cols: <b>{label(unique.filter((h) => used.some((c) => c.header === h)))}</b> })}
                </span>
                <button type="button" className="btn-ghost h-7 text-xs" onClick={() => setEditUnique(!editUnique)}>
                  {editUnique ? t("records.done") : t("records.change")}
                </button>
              </div>
              {editUnique && (
                <div className="flex flex-wrap gap-3 text-xs">
                  {used.map((c) => (
                    <label key={c.header} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={unique.includes(c.header) || c.header === owner}
                        disabled={c.header === owner}
                        onChange={(e) => setUnique(e.target.checked ? [...unique, c.header] : unique.filter((h) => h !== c.header))}
                      />
                      {c.header}
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex gap-2">
            <button className="btn-primary" disabled={busy || !owner || !name.trim()}>
              {t("records.createImport")}
            </button>
            <button type="button" className="btn-ghost" onClick={reset}>
              {t("common.cancel")}
            </button>
          </div>
        </form>
      )}
      {errors.length > 0 && (
        <div className="rounded-lg bg-negative-soft p-2 text-sm text-negative">
          <div className="font-bold">{a?.ok ? t("records.nothingCreated") : t("records.unreadable")}</div>
          <ul className="list-disc ps-5">
            {errors.map((e, i) => (
              <li key={i}>{say(e)}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

type SetInfo = { _id: string; name: string; columns: { key: string; header: string; type: string }[]; currentVersion: number };

function SetView({ set, canManage }: { set: SetInfo; canManage: boolean }) {
  const rows = useQuery(api.records.rows, { recordSetId: set._id as any });
  const imports = useQuery(api.records.imports, { recordSetId: set._id as any });
  return (
    <div className="space-y-3">
      {canManage && <ImportBox set={set} />}
      <div className="text-sm text-muted">
        {t("records.current", { v: set.currentVersion || "—", rows: tn("count.rows", rows?.total ?? 0) })}
      </div>
      <div className="card max-h-[50vh] overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-sunken">
            <tr>
              {set.columns.map((c) => (
                <th key={c.key} className="th">
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows?.rows.map((r) => (
              <tr key={r.recordId} className="border-t border-rule">
                {set.columns.map((c) => (
                  <td key={c.key} className="td">
                    {r.data[c.key] === null || r.data[c.key] === undefined ? "" : String(r.data[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {imports && imports.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">{t("records.importLog", { n: imports.length })}</summary>
          <ul className="mt-2 space-y-1">
            {imports.map((i) => (
              <li key={i.version}>
                {t("records.logLine", { v: i.version, date: formatDate(i.importedAt), source: i.sourceName ?? "", rows: tn("count.rows", i.rowCount), by: i.importedByName ?? "" })}
                {i.current && t("records.currentMark")}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function ImportBox({ set }: { set: SetInfo }) {
  const preview = useAction(api.records.previewImport);
  const commit = useAction(api.records.commitImport);
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; errors: string[]; rowCount: number; sample: Record<string, unknown>[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <div className="card space-y-2 p-3">
      <div className="text-sm font-bold">{t("records.importTitle")}</div>
      <p className="text-xs text-muted">{t("records.importHint", { cols: joinList(set.columns.map((c) => c.header)) })}</p>
      <input
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          setResult(null);
          setMessage("");
          if (!f) return;
          setBusy(true);
          try {
            const data = await fileBase64(f);
            setFile({ name: f.name, data });
            setResult(await preview({ recordSetId: set._id as any, fileName: f.name, dataBase64: data }));
          } catch (err) {
            setMessage(errorText(err));
          } finally {
            setBusy(false);
          }
        }}
      />
      {busy && <p className="text-sm text-muted">{t("records.checking")}</p>}
      {result && !result.ok && (
        <div className="rounded-lg bg-negative-soft p-2 text-sm text-negative">
          <div className="font-bold">{t("records.rejected")}</div>
          <ul className="list-disc ps-5">
            {result.errors.map((e, i) => (
              <li key={i}>{say(e)}</li>
            ))}
          </ul>
        </div>
      )}
      {result?.ok && file && (
        <div className="space-y-2">
          <p className="text-sm">
            {t("records.fileOk", { rows: tn("count.rows", result.rowCount), n: result.sample.length })}
          </p>
          <div className="max-h-60 overflow-auto rounded border border-line">
            <table className="w-full text-xs">
              <thead className="bg-sunken">
                <tr>
                  {set.columns.map((c) => (
                    <th key={c.key} className="th">
                      {c.header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.sample.map((r, i) => (
                  <tr key={i} className="border-t border-rule">
                    {set.columns.map((c) => (
                      <td key={c.key} className="td">
                        {r[c.key] === null || r[c.key] === undefined ? "" : String(r[c.key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            className="btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await commit({ recordSetId: set._id as any, fileName: file.name, dataBase64: file.data });
                setMessage(t("records.imported", { rows: tn("count.rows", r.rowCount), v: r.version }));
                setResult(null);
                setFile(null);
              } catch (err) {
                setMessage(errorText(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("records.confirmImport")}
          </button>
        </div>
      )}
      {message && <p className="text-sm text-muted">{message}</p>}
    </div>
  );
}
