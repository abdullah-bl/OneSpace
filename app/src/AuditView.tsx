import { useState } from "react";
import { useQuery } from "onebase/react";
import { api, formatDate, type SpaceInfo } from "./lib";
import { t, type Key } from "./i18n";

const ACTION_LABELS: Record<string, Key> = {
  "workspace.bootstrap": "audit.act.workspaceBootstrap",
  "user.activate": "audit.act.userActivate",
  "user.reenable": "audit.act.userReenable",
  "user.disable": "audit.act.userDisable",
  "user.create": "audit.act.userCreate",
  "user.password_issue": "audit.act.userPasswordIssue",
  "user.password_change": "audit.act.userPasswordChange",
  "user.role": "audit.act.userRole",
  "space.create": "audit.act.spaceCreate",
  "chat.share": "audit.act.chatShare",
  "chat.delete": "audit.act.chatDelete",
  "space.create_personal": "audit.act.spaceCreatePersonal",
  "space.update": "audit.act.spaceUpdate",
  "member.add": "audit.act.memberAdd",
  "member.remove": "audit.act.memberRemove",
  "member.role": "audit.act.memberRole",
  "file.upload": "audit.act.fileUpload",
  "file.version": "audit.act.fileVersion",
  "file.delete": "audit.act.fileDelete",
  "file.move_out": "audit.act.fileMoveOut",
  "file.move_in": "audit.act.fileMoveIn",
  "file.copy_out": "audit.act.fileCopyOut",
  "file.copy_in": "audit.act.fileCopyIn",
  "file.open": "audit.act.fileOpen",
  "file.download": "audit.act.fileDownload",
  "space.instructions": "audit.act.spaceInstructions",
  "task.assign": "audit.act.taskAssign",
  "task.close": "audit.act.taskClose",
  "task.reopen": "audit.act.taskReopen",
  "task.delete": "audit.act.taskDelete",
  "ai.turn": "audit.act.aiTurn",
  "ai.confirm": "audit.act.aiConfirm",
  "ai.cancel": "audit.act.aiCancel",
  "agent.create": "audit.act.agentCreate",
  "agent.draft": "audit.act.agentDraft",
  "agent.discardDraft": "audit.act.agentDiscardDraft",
  "agent.publish": "audit.act.agentPublish",
  "agent.revert": "audit.act.agentRevert",
  "agent.enable": "audit.act.agentEnable",
  "agent.disable": "audit.act.agentDisable",
  "agent.default": "audit.act.agentDefault",
  "agent.test": "audit.act.agentTest",
  "agent.testQuestions": "audit.act.agentTestQuestions",
};

/** plans/21 §2: delegation rows (labels through the dictionaries; looked up at render, not import). */
const DELEG_LABELS: Record<string, Key> = {
  "ai.autorun": "audit.autorun",
  "delegation.save": "audit.delegationSave",
  "delegation.remove": "audit.delegationRemove",
  "delegation.outside": "audit.delegationOutside",
};
const labelOf = (action: string) => { const k = ACTION_LABELS[action] ?? DELEG_LABELS[action]; return k ? t(k) : action; };

/** Workspace admin: everything with filters. Space manager: pick one of the spaces they manage. */
export function AuditView({ isAdmin, spaces }: { isAdmin: boolean; spaces: SpaceInfo[] }) {
  const adminSpaces = useQuery(api.admin.spaces, isAdmin ? {} : "skip");
  const users = useQuery(api.admin.users, isAdmin ? {} : "skip");
  const managed = spaces.filter((s) => s.canManage);
  const spaceOptions = isAdmin ? [...spaces.filter((s) => s.kind === "personal"), ...(adminSpaces ?? []).map((s) => ({ _id: s._id, name: s.name }))] : managed;
  const [spaceId, setSpaceId] = useState(isAdmin ? "" : (managed[0]?._id ?? ""));
  const [userId, setUserId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const args = {
    ...(spaceId ? { spaceId } : {}),
    ...(userId ? { userId } : {}),
    ...(from ? { from: new Date(from).getTime() } : {}),
    ...(to ? { to: new Date(to).getTime() + 86_400_000 - 1 } : {}),
  };
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="page-title">{t("audit.title")}</h1>
      <p className="text-sm text-muted">{t("audit.intro")}</p>
      <div className="card flex flex-wrap items-end gap-2 p-3 text-sm">
        <label className="space-y-1">
          <div className="text-xs text-muted">{t("audit.space")}</div>
          <select className="input" value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
            {isAdmin && <option value="">{t("audit.allSpaces")}</option>}
            {spaceOptions.map((s) => (
              <option key={s._id} value={s._id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {isAdmin && (
          <label className="space-y-1">
            <div className="text-xs text-muted">{t("audit.user")}</div>
            <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">{t("audit.all")}</option>
              {users?.map((u) => (
                <option key={u._id} value={u._id}>
                  {u.name ?? u.email}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="space-y-1">
          <div className="text-xs text-muted">{t("audit.from")}</div>
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="space-y-1">
          <div className="text-xs text-muted">{t("audit.to")}</div>
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {isAdmin || spaceId ? <AuditTable args={args} /> : <p className="text-sm text-muted">{t("audit.noSpaces")}</p>}
    </div>
  );
}

export function AuditTable({ args }: { args: Record<string, unknown> }) {
  const rows = useQuery(api.audit.list, args as any);
  return (
    <div className="card overflow-x-auto">
      <table className="w-full">
        <thead className="bg-sunken">
          <tr>
            <th className="th">{t("audit.time")}</th>
            <th className="th">{t("audit.user")}</th>
            <th className="th">{t("audit.action")}</th>
            <th className="th">{t("audit.space")}</th>
            <th className="th">{t("audit.details")}</th>
          </tr>
        </thead>
        <tbody>
          {rows === undefined && (
            <tr>
              <td className="td text-faint" colSpan={5}>{t("common.loading")}</td>
            </tr>
          )}
          {rows?.length === 0 && (
            <tr>
              <td className="td text-faint" colSpan={5}>{t("audit.empty")}</td>
            </tr>
          )}
          {rows?.map((r) => (
            <tr key={r._id} className="border-t border-rule">
              <td className="td whitespace-nowrap text-xs text-muted">{formatDate(r.at)}</td>
              <td className="td">{r.userName ?? "—"}</td>
              <td className="td">{labelOf(r.action)}</td>
              <td className="td">{r.spaceName ?? "—"}</td>
              <td className="td text-xs text-muted">
                {Object.entries(r.detail)
                  .filter(([k, v]) => v !== null && k !== "rule")
                  // The delegation rule that allowed an agent's action reads as a sentence of its own.
                  .map(([k, v]) => (k === "ruleText" ? String(v) : `${k}: ${v}`))
                  .join(" · ")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
