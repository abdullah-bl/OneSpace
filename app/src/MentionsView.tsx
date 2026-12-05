// "الإشارات": where colleagues mentioned me (mentions.ts): in a task comment (shown while I can
// still see the task; opens the task) or in a chat of a shared space (only that message's text,
// shown while I can still read the space; a shared chat I can read opens the chat itself, a
// private one opens the space).

import { useMutation, useQuery } from "onebase/react";
import { api } from "./lib";
import { Page, relTime } from "./ChatView";
import { t, tn, say } from "./i18n";

export function MentionsPage({ go }: { go: (path: string) => void }) {
  const items = useQuery(api.mentions.inbox, {});
  const markRead = useMutation(api.mentions.markRead);
  const unread = (items ?? []).filter((m) => !m.read).length;
  return (
    <Page
      title={t("mentions.title")}
      sub={items ? (unread ? t("mentions.unreadOf", { n: unread, total: items.length }) : tn("mentions.allRead", items.length)) : " "}
      actions={
        unread > 0 && (
          <button className="btn-secondary" onClick={() => void markRead({})}>
            {t("mentions.markAll")}
          </button>
        )
      }
    >
      <ul className="max-w-[760px]">
        {items === undefined && <li className="py-3 text-sm text-muted">{t("common.loading")}</li>}
        {items?.length === 0 && (
          <li className="rounded-lg border border-dashed border-control p-4 text-sm text-muted">{t("mentions.empty")}</li>
        )}
        {items?.map((m) => (
          <li key={m.id}>
            <button
              className="flex w-full items-start gap-3 border-b border-rule px-2 py-3 text-start hover:bg-sunken"
              onClick={() => {
                if (!m.read) void markRead({ ids: [m.id] });
                go(m.source === "task" ? `/tasks/${m.taskId}` : m.threadId ? `/chat/${m.threadId}` : `/space/${m.spaceId}`);
              }}
            >
              <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${m.read ? "bg-transparent" : "bg-ink"}`} aria-label={m.read ? undefined : t("mentions.unread")} />
              <span className="min-w-0 flex-1">
                <span className={`block ${m.read ? "" : "font-medium"}`}>
                  {m.source === "chat"
                    ? m.threadTitle
                      ? t("mentions.inTitled", { by: m.by ?? t("common.colleague"), title: m.threadTitle })
                      : t("mentions.inChat", { by: m.by ?? t("common.colleague") })
                    : t("mentions.inTitled", { by: m.by ?? t("common.colleague"), title: m.taskTitle ?? "" })}
                </span>
                <span className="mt-0.5 block whitespace-pre-line text-sm text-ink">{m.excerpt}</span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                  <span className="badge">{t(m.source === "chat" ? (m.threadId ? "mentions.sharedChat" : "mentions.chat") : "mentions.task")}</span>
                  {say(m.spaceName)}
                </span>
              </span>
              <span className="shrink-0 text-xs text-muted num">{relTime(m.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Page>
  );
}
