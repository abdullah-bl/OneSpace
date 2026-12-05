// «المشغّلات» (plans/21 §3): what starts an agent's work in this space on its own. Each event
// becomes a task assigned to the agent, and the agent works on it. The space's manager or the
// admin makes them; the server checks it too (onebase/triggers.ts).

import { useState } from "react";
import { useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate } from "./lib";
import { Icon } from "./icons";
import { ask, tell } from "./ui";
import { say, t, type Key } from "./i18n";

type Event = "row.added" | "row.changed" | "form.submitted" | "file.added" | "task.overdue" | "incoming";
const EVENTS: Event[] = ["row.added", "row.changed", "form.submitted", "file.added", "task.overdue", "incoming"];
const EVENT_KEYS: Record<Event, Key> = {
  "row.added": "triggers.event.rowAdded",
  "row.changed": "triggers.event.rowChanged",
  "form.submitted": "triggers.event.formSubmitted",
  "file.added": "triggers.event.fileAdded",
  "task.overdue": "triggers.event.taskOverdue",
  incoming: "triggers.event.incoming",
};

type Row = {
  _id: string;
  event: Event;
  listTitle: string | null;
  column: string | null;
  value: string | null;
  agentName: string;
  agentRunning: boolean;
  skill: string | null;
  prompt: string | null;
  enabled: boolean;
  fires: number;
  skips: number;
  lastFiredAt: number | null;
  lastSkip: { at: number; reason: string } | null;
  path: string | null;
};
type Options = {
  agents: { userId: string; name: string; running: boolean }[];
  lists: { _id: string; title: string; columns: { key: string; name: string; type: string; options: string[] }[] }[];
  skills: { name: string; title: string }[];
};

const hookUrl = (path: string) => `${location.origin}${path}`;

/** The secret, shown once, with «انسخ». */
function SecretOnce({ path, secret, onDone }: { path: string; secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState<"url" | "secret" | null>(null);
  const copy = (what: "url" | "secret", text: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => setCopied(what))
      .catch(() => {});
  return (
    <div className="rounded-lg border border-line bg-sunken p-3 text-sm" role="status">
      <p className="font-medium">{t("triggers.secretTitle")}</p>
      <p className="mt-1 text-xs leading-5 text-muted">{t("triggers.secretHint")}</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-surface px-2 py-1 text-xs" dir="ltr">
          {hookUrl(path)}
        </code>
        <button className="btn-ghost h-8 px-2 text-xs" onClick={() => copy("url", hookUrl(path))}>
          {copied === "url" ? t("common.copied") : t("triggers.copy")}
        </button>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-surface px-2 py-1 text-xs" dir="ltr">
          X-Hook-Secret: {"•".repeat(12)}
        </code>
        <button className="btn-primary h-8 px-3 text-xs" onClick={() => copy("secret", secret)}>
          {copied === "secret" ? t("common.copied") : t("triggers.copySecret")}
        </button>
      </div>
      <button className="btn-ghost mt-2 h-8 px-2 text-xs" onClick={onDone}>
        {t("triggers.secretDone")}
      </button>
    </div>
  );
}

function NewTrigger({ spaceId, options, onMade, onCancel }: { spaceId: string; options: Options; onMade: (r: { triggerId: string; secret: string | null }) => void; onCancel: () => void }) {
  const create = useMutation(api.triggers.create);
  const [event, setEvent] = useState<Event>("row.added");
  const [agent, setAgent] = useState(options.agents[0]?.userId ?? "");
  const [listId, setListId] = useState("");
  const [column, setColumn] = useState("");
  const [value, setValue] = useState("");
  const [how, setHow] = useState<"prompt" | "skill">("prompt");
  const [skill, setSkill] = useState(options.skills[0]?.name ?? "");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const list = options.lists.find((l) => l._id === listId);
  const col = list?.columns.find((c) => c.key === column);
  const rowEvent = event === "row.added" || event === "row.changed" || event === "form.submitted";

  if (!options.agents.length) return <p className="text-sm text-muted">{t("triggers.noAgents")}</p>;

  const save = async () => {
    setBusy(true);
    setMsg("");
    try {
      const r = await create({
        spaceId,
        event,
        agentUserId: agent as any,
        listId: rowEvent && listId ? listId : null,
        column: event === "row.changed" && column ? column : null,
        value: event === "row.changed" && column && value ? value : null,
        skill: how === "skill" ? skill : null,
        prompt: how === "prompt" ? prompt : null,
      });
      onMade(r);
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card space-y-3 p-4 text-sm">
      <label className="block">
        <span className="mb-1 block font-medium">{t("triggers.when")}</span>
        <select className="input w-full" value={event} onChange={(e) => setEvent(e.target.value as Event)}>
          {EVENTS.map((x) => (
            <option key={x} value={x}>
              {t(EVENT_KEYS[x])}
            </option>
          ))}
        </select>
      </label>
      {rowEvent && (
        <label className="block">
          <span className="mb-1 block font-medium">{t("triggers.list")}</span>
          <select className="input w-full" value={listId} onChange={(e) => (setListId(e.target.value), setColumn(""), setValue(""))}>
            <option value="">{t("triggers.anyList")}</option>
            {options.lists.map((l) => (
              <option key={l._id} value={l._id}>
                {l.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {event === "row.changed" && list && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block font-medium">{t("triggers.column")}</span>
            <select className="input w-full" value={column} onChange={(e) => (setColumn(e.target.value), setValue(""))}>
              <option value="">{t("triggers.anyColumn")}</option>
              {list.columns.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {column && (
            <label className="block">
              <span className="mb-1 block font-medium">{t("triggers.becomes")}</span>
              {col?.options.length ? (
                <select className="input w-full" value={value} onChange={(e) => setValue(e.target.value)}>
                  <option value="">{t("triggers.anyValue")}</option>
                  {col.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input className="input w-full" value={value} placeholder={t("triggers.anyValue")} onChange={(e) => setValue(e.target.value)} />
              )}
            </label>
          )}
        </div>
      )}
      <label className="block">
        <span className="mb-1 block font-medium">{t("triggers.agent")}</span>
        <select className="input w-full" value={agent} onChange={(e) => setAgent(e.target.value)}>
          {options.agents.map((a) => (
            <option key={a.userId} value={a.userId}>
              {say(a.name)}
              {a.running ? "" : ` (${t("triggers.stopped")})`}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend className="mb-1 font-medium">{t("triggers.what")}</legend>
        <div className="flex gap-4">
          <label className="inline-flex items-center gap-1.5">
            <input type="radio" name="how" checked={how === "prompt"} onChange={() => setHow("prompt")} /> {t("triggers.instructions")}
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input type="radio" name="how" checked={how === "skill"} disabled={!options.skills.length} onChange={() => setHow("skill")} /> {t("triggers.skill")}
          </label>
        </div>
        {how === "prompt" ? (
          <textarea className="input mt-2 min-h-[90px] w-full" value={prompt} placeholder={t("triggers.instructionsHint")} onChange={(e) => setPrompt(e.target.value)} />
        ) : (
          <select className="input mt-2 w-full" value={skill} onChange={(e) => setSkill(e.target.value)}>
            {options.skills.map((s) => (
              <option key={s.name} value={s.name}>
                /{s.name} {s.title !== s.name ? `— ${s.title}` : ""}
              </option>
            ))}
          </select>
        )}
      </fieldset>
      <p className="text-xs leading-5 text-muted">{t("triggers.dataNote")}</p>
      {msg && <p className="text-sm text-negative">{msg}</p>}
      <div className="flex gap-2">
        <button className="btn-primary" disabled={busy || !agent || (how === "prompt" ? !prompt.trim() : !skill)} onClick={save}>
          {t("triggers.add")}
        </button>
        <button className="btn-ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

function describe(r: Row) {
  let s = t(EVENT_KEYS[r.event]);
  if (r.listTitle) s += ` · ${r.listTitle}`;
  if (r.column) s += ` · ${r.column}${r.value ? ` = ${r.value}` : ""}`;
  return s;
}

export function TriggersPanel({ spaceId }: { spaceId: string }) {
  const rows = useQuery(api.triggers.forSpace, { spaceId }) as Row[] | undefined;
  const options = useQuery(api.triggers.options, { spaceId }) as Options | undefined;
  const setEnabled = useMutation(api.triggers.setEnabled);
  const rotate = useMutation(api.triggers.rotateSecret);
  const remove = useMutation(api.triggers.remove);
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<{ path: string; secret: string } | null>(null);
  const run = (p: Promise<unknown>) => p.catch((e) => void tell(errorText(e)));
  if (rows === undefined || options === undefined) return <p className="text-sm text-muted">{t("common.loading")}</p>;

  return (
    <div className="max-w-[760px] space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="section-title">{t("triggers.title")}</h2>
          <p className="mt-1 text-sm leading-6 text-muted">{t("triggers.sub")}</p>
        </div>
        {!adding && (
          <button className="btn-primary" onClick={() => (setAdding(true), setShown(null))}>
            <Icon name="plus" /> {t("triggers.new")}
          </button>
        )}
      </div>
      {shown && <SecretOnce path={shown.path} secret={shown.secret} onDone={() => setShown(null)} />}
      {adding && (
        <NewTrigger
          spaceId={spaceId}
          options={options}
          onCancel={() => setAdding(false)}
          onMade={(r) => {
            setAdding(false);
            if (r.secret) setShown({ path: `/hooks/${r.triggerId}`, secret: r.secret });
          }}
        />
      )}
      {rows.length === 0 && !adding && <p className="text-sm text-muted">{t("triggers.empty")}</p>}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r._id} className="card p-3 text-sm">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{describe(r)}</div>
                <div className="mt-0.5 text-xs text-muted">
                  {t("triggers.runs", { agent: say(r.agentName) })}
                  {!r.agentRunning && <span className="badge-warning ms-2">{t("triggers.stopped")}</span>}
                  {" · "}
                  {r.skill ? <span dir="ltr">/{r.skill}</span> : <span className="line-clamp-1 inline">{r.prompt}</span>}
                </div>
                <div className="mt-1 text-xs text-faint num">
                  {t("triggers.counts", { fires: r.fires, skips: r.skips })}
                  {" · "}
                  {r.lastFiredAt ? t("triggers.lastFired", { at: formatDate(r.lastFiredAt) }) : t("triggers.neverFired")}
                  {r.lastSkip && <span className="block">{t("triggers.lastSkip", { reason: say(r.lastSkip.reason) })}</span>}
                </div>
                {r.path && (
                  <div className="mt-1.5 flex items-center gap-2 text-xs">
                    <code className="min-w-0 truncate rounded bg-sunken px-1.5 py-0.5" dir="ltr">
                      POST {hookUrl(r.path)}
                    </code>
                    <button
                      className="btn-ghost h-7 px-2"
                      onClick={() =>
                        void ask(t("triggers.rotateAsk"), { confirmLabel: t("triggers.rotate") }).then(
                          (ok) => ok && run(rotate({ triggerId: r._id }).then((secret: string) => setShown({ path: r.path!, secret }))),
                        )
                      }
                    >
                      {t("triggers.rotate")}
                    </button>
                  </div>
                )}
              </div>
              <label className="inline-flex shrink-0 items-center gap-1.5 text-xs">
                <input type="checkbox" checked={r.enabled} onChange={(e) => run(setEnabled({ triggerId: r._id, enabled: e.target.checked }))} />
                {r.enabled ? t("triggers.on") : t("triggers.off")}
              </label>
              <button
                className="btn-ghost h-7 px-2 text-xs"
                aria-label={t("common.delete")}
                onClick={() => void ask(t("triggers.removeAsk"), { danger: true, confirmLabel: t("common.delete") }).then((ok) => ok && run(remove({ triggerId: r._id })))}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
