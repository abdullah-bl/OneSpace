// «مركز المساعدة» (#/help, #/help/<article>): short how-to articles, searchable here and from the
// global search (Ctrl+K). Plain data so the palette can index the titles and text. The text is
// keyed (help.* in i18n/parts/help.*.ts); title, summary and body are getters, so they are worded
// in the current language when read, never at import.

import { useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";
import { t, tx, type Key } from "./i18n";

export type Article = { id: string; title: string; topic: string; summary: string; body: string[]; adminOnly?: boolean };

export const TOPICS: { key: string; title: Key; icon: IconName }[] = [
  { key: "start", title: "help.topic.start", icon: "bulb" },
  { key: "chat", title: "help.topic.chat", icon: "chat" },
  { key: "spaces", title: "help.topic.spaces", icon: "folder" },
  { key: "outputs", title: "help.topic.outputs", icon: "table" },
  { key: "tasks", title: "help.topic.tasks", icon: "tasks" },
  { key: "safety", title: "help.topic.safety", icon: "lock" },
  { key: "admin", title: "help.topic.admin", icon: "gear" },
];

type ArticleKeys = { id: string; topic: string; adminOnly?: boolean; title: Key; summary: Key; body: Key[] };

const article = (k: ArticleKeys): Article => ({
  id: k.id,
  topic: k.topic,
  ...(k.adminOnly ? { adminOnly: true } : {}),
  get title() {
    return t(k.title);
  },
  get summary() {
    return t(k.summary);
  },
  get body() {
    return k.body.map((b) => t(b));
  },
});

export const ARTICLES: Article[] = [
  article({ id: "what", topic: "start", title: "help.what.title", summary: "help.what.summary", body: ["help.what.1", "help.what.2", "help.what.3"] }),
  article({ id: "first-question", topic: "start", title: "help.firstQuestion.title", summary: "help.firstQuestion.summary", body: ["help.firstQuestion.1", "help.firstQuestion.2", "help.firstQuestion.3", "help.firstQuestion.4"] }),
  article({ id: "memory", topic: "chat", title: "help.memory.title", summary: "help.memory.summary", body: ["help.memory.1", "help.memory.2", "help.memory.3", "help.memory.4", "help.memory.5"] }),
  article({ id: "composer", topic: "chat", title: "help.composer.title", summary: "help.composer.summary", body: ["help.composer.1", "help.composer.2", "help.composer.3", "help.composer.4"] }),
  article({ id: "thinking", topic: "chat", title: "help.thinking.title", summary: "help.thinking.summary", body: ["help.thinking.1", "help.thinking.2", "help.thinking.3", "help.thinking.4"] }),
  article({ id: "agents", topic: "chat", title: "help.agents.title", summary: "help.agents.summary", body: ["help.agents.1", "help.agents.2"] }),
  article({ id: "spaces", topic: "spaces", title: "help.spaces.title", summary: "help.spaces.summary", body: ["help.spaces.1", "help.spaces.2", "help.spaces.3"] }),
  article({ id: "files", topic: "spaces", title: "help.files.title", summary: "help.files.summary", body: ["help.files.1", "help.files.2", "help.files.3"] }),
  article({ id: "outputs", topic: "outputs", title: "help.outputs.title", summary: "help.outputs.summary", body: ["help.outputs.1", "help.outputs.2", "help.outputs.3", "help.outputs.4"] }),
  article({ id: "analysis", topic: "outputs", title: "help.analysis.title", summary: "help.analysis.summary", body: ["help.analysis.1", "help.analysis.2", "help.analysis.3"] }),
  article({ id: "sources", topic: "outputs", title: "help.sources.title", summary: "help.sources.summary", body: ["help.sources.1", "help.sources.2", "help.sources.3"] }),
  article({ id: "tasks", topic: "tasks", title: "help.tasks.title", summary: "help.tasks.summary", body: ["help.tasks.1", "help.tasks.2", "help.tasks.3"] }),
  article({ id: "schedules", topic: "tasks", title: "help.schedules.title", summary: "help.schedules.summary", body: ["help.schedules.1", "help.schedules.2"] }),
  article({ id: "confirm", topic: "safety", title: "help.confirm.title", summary: "help.confirm.summary", body: ["help.confirm.1", "help.confirm.2", "help.confirm.3"] }),
  article({ id: "levels", topic: "safety", title: "help.levels.title", summary: "help.levels.summary", body: ["help.levels.1", "help.levels.2"] }),
  article({ id: "privacy", topic: "safety", title: "help.privacy.title", summary: "help.privacy.summary", body: ["help.privacy.1", "help.privacy.2", "help.privacy.3"] }),
  article({ id: "admin-console", topic: "admin", adminOnly: true, title: "help.adminConsole.title", summary: "help.adminConsole.summary", body: ["help.adminConsole.1", "help.adminConsole.2"] }),
  article({ id: "admin-agents", topic: "admin", adminOnly: true, title: "help.adminAgents.title", summary: "help.adminAgents.summary", body: ["help.adminAgents.1", "help.adminAgents.2"] }),
  article({ id: "admin-providers", topic: "admin", adminOnly: true, title: "help.adminProviders.title", summary: "help.adminProviders.summary", body: ["help.adminProviders.1", "help.adminProviders.2", "help.adminProviders.3"] }),
  article({ id: "admin-sources", topic: "admin", adminOnly: true, title: "help.adminSources.title", summary: "help.adminSources.summary", body: ["help.adminSources.1", "help.adminSources.2", "help.adminSources.3"] }),
  article({ id: "admin-levels", topic: "admin", adminOnly: true, title: "help.adminLevels.title", summary: "help.adminLevels.summary", body: ["help.adminLevels.1", "help.adminLevels.2"] }),
];

export function HelpView({ article, isAdmin }: { article: string | null; isAdmin: boolean }) {
  const [q, setQ] = useState("");
  const list = ARTICLES.filter((a) => isAdmin || !a.adminOnly);
  const open = list.find((a) => a.id === article);
  if (open) {
    const topic = TOPICS.find((tp) => tp.key === open.topic)!;
    const related = list.filter((a) => a.topic === open.topic && a.id !== open.id);
    return (
      <div className="mx-auto max-w-[720px]">
        <a href="#/help" className="btn-ghost mb-3 h-8 px-2 text-sm">
          <Icon name="next" size={14} /> {t("help.title")}
        </a>
        <p className="text-xs text-muted">{t(topic.title)}</p>
        <h1 className="page-title mt-1">{open.title}</h1>
        <div className="mt-5 space-y-4 leading-8">
          {open.body.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
        {related.length > 0 && (
          <div className="mt-10 border-t border-rule pt-5">
            <p className="mb-2 text-sm font-medium">{t("help.related")}</p>
            <ArticleList items={related} />
          </div>
        )}
      </div>
    );
  }
  const needle = q.trim();
  const found = needle ? list.filter((a) => matches(a, needle)) : null;
  return (
    <div className="mx-auto max-w-[880px]">
      <div className="mb-8 text-center">
        <span className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full bg-primary-soft text-primary">
          <Icon name="help" size={22} />
        </span>
        <h1 className="page-title">{t("help.heading")}</h1>
        <div className="relative mx-auto mt-4 max-w-md">
          <Icon name="search" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
          <input className="input h-11 w-full ps-9" placeholder={t("help.searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        </div>
      </div>
      {found ? (
        found.length ? (
          <ArticleList items={found} />
        ) : (
          <p className="text-center text-sm text-muted">{t("help.noResults")}</p>
        )
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {TOPICS.filter((tp) => list.some((a) => a.topic === tp.key)).map((tp) => (
            <section key={tp.key} className="card p-4">
              <h2 className="mb-2 flex items-center gap-2 font-medium">
                <Icon name={tp.icon} className="text-muted" /> {t(tp.title)}
              </h2>
              <ul className="space-y-0.5">
                {list
                  .filter((a) => a.topic === tp.key)
                  .map((a) => (
                    <li key={a.id}>
                      <a href={`#/help/${a.id}`} className="block rounded-md px-2 py-1.5 text-sm hover:bg-active">
                        {a.title}
                      </a>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      <p className="mt-8 text-center text-xs text-muted">
        {tx("help.footer", {
          newChat: (
            <a className="text-primary hover:underline" href="#/new">
              {t("help.footerNewChat")}
            </a>
          ),
          keys: (
            <>
              <kbd className="rounded border border-line px-1">Ctrl</kbd>+<kbd className="rounded border border-line px-1">K</kbd>
            </>
          ),
        })}
      </p>
    </div>
  );
}

function ArticleList({ items }: { items: Article[] }): ReactNode {
  return (
    <ul className="card divide-y divide-rule">
      {items.map((a) => (
        <li key={a.id}>
          <a href={`#/help/${a.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-active">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{a.title}</span>
              <span className="block truncate text-xs text-muted">{a.summary}</span>
            </span>
            <Icon name="chevron" size={14} className="text-faint" />
          </a>
        </li>
      ))}
    </ul>
  );
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي");

export function matches(a: Article, q: string) {
  const words = normalize(q).split(/\s+/).filter(Boolean);
  const text = normalize(`${a.title} ${a.summary} ${a.body.join(" ")}`);
  return words.every((w) => text.includes(w));
}
