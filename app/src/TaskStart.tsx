// «اعمل عليها مع المساعد» opened an empty chat: the employee didn't know whether the assistant had
// started or was waiting for them. Now a task's chat opens on the task (what, where, by when) with a
// request already written in the box from the task itself, which they can edit and send, and a few
// other ready requests to pick instead. Nothing is sent on its own.

import { Icon } from "./icons";
import { STATUS, PRIORITY } from "./TasksView";
import { t as tr } from "./i18n";

export type TaskInfo = { _id: string; title: string; body: string | null; status: string; priority: string; due: number | null; spaceName: string; mine: boolean; manages: boolean };

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Ready requests for this task, the first one written into the box. */
export function taskDrafts(t: TaskInfo): { label: string; text: string }[] {
  const v = { title: t.title, space: t.spaceName };
  const brief = t.body ? `\n${tr("taskStart.brief", { body: t.body })}` : "";
  const due = t.due ? `\n${tr("taskStart.due", { due: day(t.due) })}` : "";
  const out = [
    { label: tr("taskStart.start"), text: tr("taskStart.startText", { ...v, brief, due }) },
    { label: tr("taskStart.plan"), text: tr("taskStart.planText", { ...v, before: t.due ? tr("taskStart.before", { due: day(t.due) }) : "", brief }) },
    { label: tr("taskStart.draft"), text: tr("taskStart.draftText", { ...v, brief }) },
    { label: tr("taskStart.files"), text: tr("taskStart.filesText", v) },
  ];
  if (t.manages) out.push({ label: tr("taskStart.status"), text: tr("taskStart.statusText", v) });
  return out;
}

/** The task at the top of its chat until the first question is sent. */
export function TaskStart({ task, picked, onPick }: { task: TaskInfo; picked: number; onPick: (i: number) => void }) {
  const drafts = taskDrafts(task);
  const st = STATUS[task.status];
  const pr = PRIORITY[task.priority];
  return (
    <div className="animate-rise space-y-4">
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-center gap-2 text-xs text-muted">
          <Icon name="tasks" size={14} /> {tr("taskStart.inSpace", { space: task.spaceName })}
          <a href={`#/tasks/${task._id}`} className="ms-auto text-primary hover:underline">
            {tr("prop.openTask")}
          </a>
        </div>
        <h2 className="mt-1.5 text-lg font-bold leading-snug" dir="auto">
          {task.title}
        </h2>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          {st && <span className={`rounded-full px-2 py-0.5 ${st.tone}`}>{st.label}</span>}
          {pr && task.priority !== "normal" && <span className={`rounded-full px-2 py-0.5 ${pr.tone}`}>{pr.label}</span>}
          {task.due && <span className="rounded-full bg-raised px-2 py-0.5 text-muted num">{tr("taskStart.dueChip", { due: day(task.due) })}</span>}
          {task.mine && <span className="rounded-full bg-raised px-2 py-0.5 text-muted">{tr("taskStart.mine")}</span>}
        </div>
        {task.body && (
          <p className="mt-3 line-clamp-4 whitespace-pre-wrap text-sm leading-7 text-muted" dir="auto">
            {task.body}
          </p>
        )}
      </div>
      <div>
        <p className="text-sm text-muted">{tr("taskStart.note")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {drafts.map((d, i) => (
            <button
              key={d.label}
              className={`flex h-8 items-center rounded-full border px-3 text-sm transition-colors ${i === picked ? "border-ink bg-active text-ink" : "border-line text-muted hover:border-control hover:text-ink"}`}
              aria-pressed={i === picked}
              onClick={() => onPick(i)}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
