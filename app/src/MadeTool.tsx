// plans/21 §6: a tool someone (or their agent) made, on its skill's page and on the card that saves
// it: what it does, what it takes, what it says it uses (a declaration that grants nothing), its
// saved versions and its last runs. Backend: onebase/madeTools.ts (details), onebase/skills.ts.

import { useQuery } from "onebase/react";
import { api, formatDate } from "./lib";
import { joinList, t, type Key } from "./i18n";

export type ToolDecl = { name: string; description: string; parameters?: { properties?: Record<string, { type?: string; description?: string }>; required?: string[] }; uses?: { connectors?: string[]; data?: string[] } };

const DATA: Record<string, Key> = { lists: "tool.data.lists", files: "tool.data.files", outputs: "tool.data.outputs" };

/** What the tool declares, in plain words. */
export function ToolDeclaration({ decl }: { decl: ToolDecl }) {
  const props = Object.entries(decl.parameters?.properties ?? {});
  const required = new Set(decl.parameters?.required ?? []);
  const connectors = decl.uses?.connectors ?? [];
  const data = (decl.uses?.data ?? []).map((d) => (DATA[d] ? t(DATA[d]!) : d));
  return (
    <div className="space-y-1.5 rounded-md border border-line p-2 text-xs leading-5">
      <div>
        <span className="badge me-2">{t("tool.declaration")}</span>
        <bdi dir="ltr" className="font-mono font-medium">
          {decl.name}
        </bdi>
      </div>
      <p dir="auto">{decl.description}</p>
      <div>
        <span className="text-muted">{t("tool.args")}: </span>
        {props.length ? (
          <ul className="ms-4 list-disc">
            {props.map(([k, p]) => (
              <li key={k}>
                <bdi dir="ltr" className="font-mono">
                  {k}
                </bdi>
                {p?.description ? ` — ${p.description}` : ""}
                {required.has(k) ? ` (${t("tool.required")})` : ""}
              </li>
            ))}
          </ul>
        ) : (
          t("tool.noArgs")
        )}
      </div>
      <div>
        <span className="text-muted">{t("tool.uses")}: </span>
        {connectors.length || data.length ? (
          <>
            {connectors.length > 0 && (
              <span>
                {t("tool.connectors")}{" "}
                <bdi dir="ltr" className="font-mono">
                  {connectors.join(", ")}
                </bdi>
              </span>
            )}
            {connectors.length > 0 && data.length > 0 && t("common.sep")}
            {data.length > 0 && <span>{joinList(data)}</span>}
          </>
        ) : (
          t("tool.usesNothing")
        )}
      </div>
      <p className="text-faint">{t("tool.grantsNothing")}</p>
    </div>
  );
}

type Details = {
  version: number;
  tools: (ToolDecl & { file: string })[];
  versions: { version: number; at: number; by: string; tools: string[] }[];
  runs: { at: number; tool: string; version: number; state: "open" | "done" | "failed"; ok: boolean | null; by: string; calls: number; refused: number; pending: number }[];
};

/** A skill's made tools: their declarations, the saved versions, the last runs. */
export function MadeToolPanel({ skillId }: { skillId: string }) {
  const d = useQuery(api.madeTools.details, { skillId }) as Details | undefined;
  if (!d || !d.tools.length) return null;
  return (
    <div className="space-y-2">
      {d.tools.map((x) => (
        <ToolDeclaration key={x.file} decl={x} />
      ))}
      <div className="grid gap-2 sm:grid-cols-2">
        <section className="rounded-md border border-line p-2 text-xs">
          <h4 className="mb-1 font-medium">{t("tool.versions")}</h4>
          <ul className="space-y-0.5">
            {d.versions.map((v) => (
              <li key={v.version} className="flex flex-wrap gap-x-2">
                <span>{t("tool.version", { n: v.version })}</span>
                {v.version === d.version && <span className="badge">{t("tool.current")}</span>}
                <span className="text-faint">
                  {formatDate(v.at)}
                  {v.by ? ` · ${v.by}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-md border border-line p-2 text-xs">
          <h4 className="mb-1 font-medium">{t("tool.lastRuns")}</h4>
          {d.runs.length ? (
            <ul className="space-y-0.5">
              {d.runs.map((r, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className={r.state === "failed" ? "text-negative" : ""}>{r.state === "open" ? t("tool.run.running") : r.ok ? t("tool.run.ok") : t("tool.run.failed")}</span>
                  <span>{t("tool.version", { n: r.version })}</span>
                  {r.refused > 0 && <span>{t("tool.run.refused", { n: r.refused })}</span>}
                  {r.pending > 0 && <span>{t("tool.run.pending", { n: r.pending })}</span>}
                  <span className="text-faint">
                    {formatDate(r.at)}
                    {r.by ? ` · ${r.by}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-faint">{t("tool.noRuns")}</p>
          )}
        </section>
      </div>
    </div>
  );
}
