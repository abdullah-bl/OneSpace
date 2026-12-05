// «الأدوات» (admin console, plans/08 §B): what each tool does, who may use it (agents, levels) and
// how it's doing (runs and failures in the last 7 days). Tools are defined in code; this page
// explains and shows them, and links to where they're switched on and off.

import { useState } from "react";
import { useQuery } from "onebase/react";
import { api } from "./lib";
import { Icon } from "./icons";
import { PageHeader } from "./ui";
import { t, tn, toolLabel, type Key } from "./i18n";

/** Plain explanations (the registry's descriptions are written for the model). */
const ABOUT: Record<string, Key> = {
  search_documents: "tools.about.searchDocuments",
  read_file: "tools.about.readFile",
  query_records: "tools.about.queryRecords",
  my_records: "tools.about.myRecords",
  create_artifact: "tools.about.createArtifact",
  update_artifact: "tools.about.updateArtifact",
  fill_template: "tools.about.fillTemplate",
  propose_record_set: "tools.about.proposeRecordSet",
  export_document: "tools.about.exportDocument",
  run_analysis: "tools.about.runAnalysis",
  python: "tools.about.python",
  connect: "tools.about.connect",
};

export function ToolsView() {
  const tools = useQuery(api.toolsAdmin.overview);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <PageHeader title={t("tools.title")} subtitle={t("tools.subtitle")} />
      {!tools ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : (
        <ul className="card divide-y divide-rule">
          {tools.map((tool) => {
            const expanded = open === tool.name;
            const rate = tool.ran7d ? Math.round((tool.failed7d / tool.ran7d) * 100) : 0;
            const about = ABOUT[tool.name];
            return (
              <li key={tool.name}>
                <button className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-start hover:bg-active" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : tool.name)}>
                  <span className="min-w-56 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5 font-medium">
                      {toolLabel(tool.name, tool.label)}
                      {tool.writes ? <span className="badge-warning">{t("tools.writes")}</span> : <span className="badge">{t("tools.read")}</span>}
                      <code className="text-[11px] text-faint" dir="ltr">
                        {tool.name}
                      </code>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted">{about ? t(about) : ""}</span>
                  </span>
                  <span className="w-24 text-xs text-muted num">{tn("count.agents", tool.agents.length)}</span>
                  <span className="w-32 text-xs">
                    <span className="text-muted num">{tn("tools.runsWeek", tool.ran7d)}</span>
                    {tool.failed7d > 0 && <span className={`block ${rate >= 20 ? "text-negative" : "text-warning"}`}>{t("adminConsole.failed", { n: tool.failed7d })}</span>}
                  </span>
                  <Icon name={expanded ? "up" : "down"} size={14} className="text-faint" />
                </button>
                {expanded && (
                  <div className="grid gap-4 bg-sunken/50 px-4 py-3 text-sm @2xl:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs font-medium text-muted">{t("tools.agentsUsing")}</p>
                      {tool.agents.length ? (
                        <div className="flex flex-wrap gap-1">
                          {tool.agents.map((a) => (
                            <a key={a._id} href="#/admin/agents" className={a.enabled ? "badge" : "badge opacity-60"}>
                              {a.name}
                            </a>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-muted">{t("tools.noAgent")}</p>
                      )}
                    </div>
                    <div>
                      <p className="mb-1 text-xs font-medium text-muted">{t("tools.levelsAllow")}</p>
                      {tool.levelsTotal === 0 ? (
                        <p className="text-xs text-muted">{t("tools.noLevels")}</p>
                      ) : tool.levels.length ? (
                        <div className="flex flex-wrap gap-1">
                          {tool.levels.map((l) => (
                            <a key={l} href="#/admin/levels" className="badge">
                              {l}
                            </a>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-warning">{t("tools.noLevelAllows")}</p>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
