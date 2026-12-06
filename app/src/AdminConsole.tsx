// «إدارة المنصة»: every admin page under one roof (#/admin/<page>), grouped by what it governs —
// people (employees, levels), work (spaces), AI (agents, model providers, data sources) and
// oversight (the audit log). A side list on wide screens, a scrolling row of tabs on narrow ones.
// Space managers who aren't admins see only the audit log of their spaces.

import { useEffect, useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, type SpaceInfo } from "./lib";
import { Icon, type IconName } from "./icons";
import { ask, tell } from "./ui";
import { say, t as tt, tn, type Key } from "./i18n";
import { SpacesAdmin, UsersAdmin } from "./AdminView";
import { AgentsView } from "./AgentsView";
import { LevelsView } from "./LevelsView";
import { AuditView } from "./AuditView";
import { ProvidersView } from "./ProvidersView";
import { SourcesView } from "./SourcesView";
import { ToolsView } from "./ToolsView";
import { SyncView } from "./SyncView";
import { OperationsView } from "./OperationsView";

type Page = { key: string; label: string; icon: IconName; hint: string; adminOnly?: boolean };
// label/hint are getters: worded in the current language when read (no t() at import time).
const page = (key: string, label: Key, hint: Key, icon: IconName, adminOnly = true): Page => ({
  key,
  icon,
  ...(adminOnly ? { adminOnly } : {}),
  get label() {
    return tt(label);
  },
  get hint() {
    return tt(hint);
  },
});
const group = (title: Key | null, pages: Page[]) => ({
  get title() {
    return title ? tt(title) : "";
  },
  pages,
});
const GROUPS: { title: string; pages: Page[] }[] = [
  group(null, [page("overview", "adminConsole.page.overview", "adminConsole.hint.overview", "grid")]),
  group("adminConsole.group.people", [
    page("users", "adminConsole.page.users", "adminConsole.hint.users", "users"),
    page("levels", "adminConsole.page.levels", "adminConsole.hint.levels", "layers"),
  ]),
  group("adminConsole.group.work", [
    page("spaces", "adminConsole.page.spaces", "adminConsole.hint.spaces", "folder"),
    page("sync", "adminConsole.page.sync", "adminConsole.hint.sync", "retry"),
  ]),
  group("adminConsole.group.ai", [
    page("agents", "adminConsole.page.agents", "adminConsole.hint.agents", "bot"),
    page("operations", "ops.page", "ops.hint", "clock"),
    page("tools", "adminConsole.page.tools", "adminConsole.hint.tools", "code"),
    page("providers", "adminConsole.page.providers", "adminConsole.hint.providers", "chip"),
    page("sources", "adminConsole.page.sources", "adminConsole.hint.sources", "database"),
  ]),
  group("adminConsole.group.oversight", [page("audit", "adminConsole.page.audit", "adminConsole.hint.audit", "shield", false)]),
];

export const ADMIN_PAGES = GROUPS.flatMap((g) => g.pages);

export function AdminConsole({ page, isAdmin, spaces, go }: { page: string; isAdmin: boolean; spaces: SpaceInfo[]; go: (p: string) => void }) {
  const visible = GROUPS.map((g) => ({ ...g, pages: g.pages.filter((p) => isAdmin || !p.adminOnly) })).filter((g) => g.pages.length);
  const all = visible.flatMap((g) => g.pages);
  const current = all.find((p) => p.key === page) ?? all[0]!;

  let body: ReactNode;
  if (current.key === "overview") body = <Overview go={go} />;
  else if (current.key === "users") body = <UsersAdmin />;
  else if (current.key === "spaces") body = <SpacesAdmin />;
  else if (current.key === "agents") body = <AgentsView spaces={spaces} />;
  else if (current.key === "operations") body = <OperationsView />;
  else if (current.key === "levels") body = <LevelsView />;
  else if (current.key === "providers") body = <ProvidersView />;
  else if (current.key === "tools") body = <ToolsView />;
  else if (current.key === "sync") body = <SyncView spaces={spaces} />;
  else if (current.key === "sources") body = <SourcesView spaces={spaces} />;
  else body = <AuditView isAdmin={isAdmin} spaces={spaces} />;

  return (
    <div className="flex min-h-full flex-col xl:flex-row">
      <nav aria-label={tt("adminConsole.navLabel")} className="sticky top-0 z-10 shrink-0 border-b border-line bg-ground/95 backdrop-blur xl:sticky xl:top-0 xl:h-dvh xl:w-60 xl:overflow-y-auto xl:border-b-0 xl:border-e">
        <div className="hidden px-5 pb-2 pt-7 xl:block">
          <p className="text-[15px] font-semibold">{tt("adminConsole.title")}</p>
          <p className="mt-0.5 text-xs text-muted">{tt("adminConsole.forAdmin")}</p>
        </div>
        <div className="flex gap-1 overflow-x-auto px-3 py-2 [scrollbar-width:none] xl:block xl:space-y-4 xl:overflow-visible xl:py-3">
          {visible.map((g) => (
            <div key={g.title || "top"} className="contents xl:block">
              {g.title && <p className="hidden px-3 pb-1 text-[11px] font-medium text-faint xl:block">{g.title}</p>}
              <div className="contents xl:block xl:space-y-0.5">
                {g.pages.map((p) => {
                  const on = p.key === current.key;
                  return (
                    <a
                      key={p.key}
                      href={`#/admin/${p.key}`}
                      aria-current={on ? "page" : undefined}
                      className={`flex h-9 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-3 text-sm ${on ? "bg-active font-medium text-ink" : "text-muted hover:bg-active hover:text-ink"}`}
                    >
                      <Icon name={p.icon} size={16} />
                      {p.label}
                    </a>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </nav>
      <div className="min-w-0 flex-1">
        <div className="@container mx-auto w-full max-w-[1100px] px-4 py-6 lg:px-8 lg:py-8">{body}</div>
      </div>
    </div>
  );
}

function Stat({ label, value, sub, href, tone }: { label: string; value: ReactNode; sub?: ReactNode; href: string; tone?: "warning" | "negative" }) {
  return (
    <a href={href} className="card block p-4 transition-colors hover:border-control">
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold num ${tone === "warning" ? "text-warning" : tone === "negative" ? "text-negative" : ""}`}>{value}</p>
      {sub && <p className="mt-1 text-xs text-muted">{sub}</p>}
    </a>
  );
}

// ---------------------------------------------------------------- model usage (usage.ts)

type UsageTotals = { calls: number; failed: number; uncounted: number; prompt: number; completion: number; ms: number };
type Usage = {
  days: number;
  total: UsageTotals;
  today: UsageTotals;
  byModel: (UsageTotals & { model: string; provider: string; role: string })[];
  byPurpose: (UsageTotals & { purpose: string })[];
  byUser: (UsageTotals & { userKey: string; name: string })[];
  daily: (UsageTotals & { day: string })[];
};

const PURPOSE: Record<string, Key> = {
  answer: "adminConsole.purpose.answer",
  part: "adminConsole.purpose.part",
  route: "adminConsole.purpose.route",
  plan: "adminConsole.purpose.plan",
  rewrite: "adminConsole.purpose.rewrite",
  summary: "adminConsole.purpose.summary",
  title: "adminConsole.purpose.title",
  memory: "adminConsole.purpose.memory",
  skill_draft: "adminConsole.purpose.skillDraft",
  agent_draft: "adminConsole.purpose.agentDraft",
  "decide:route": "adminConsole.purpose.decideRoute",
  "decide:cite": "adminConsole.purpose.decideCite",
  "decide:guard": "adminConsole.purpose.decideGuard",
};

const tokensOf = (t: UsageTotals) => t.prompt + t.completion;
/** 1234 → «1.2 ألف» / "1.2K", 3400000 → «3.4 مليون» / "3.4M". */
function compact(n: number) {
  const one = (x: number) => (x >= 100 ? Math.round(x) : Math.round(x * 10) / 10).toString();
  if (n >= 1e9) return tt("adminConsole.num.billion", { n: one(n / 1e9) });
  if (n >= 1e6) return tt("adminConsole.num.million", { n: one(n / 1e6) });
  if (n >= 1e3) return tt("adminConsole.num.thousand", { n: one(n / 1e3) });
  return String(n);
}

function Share({ label, sub, value, of, right }: { label: ReactNode; sub?: ReactNode; value: number; of: number; right: ReactNode }) {
  const pct = of ? Math.max(2, Math.round((value / of) * 100)) : 0;
  return (
    <li className="px-4 py-2.5">
      <div className="flex items-baseline gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {label}
          {sub && <span className="ms-2 text-xs text-faint">{sub}</span>}
        </span>
        <span className="num shrink-0 text-xs text-muted">{right}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sunken">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </li>
  );
}

function UsagePanel({ u, days, setDays }: { u: Usage | undefined; days: number; setDays: (d: number) => void }) {
  const max = u ? Math.max(1, ...u.daily.map(tokensOf)) : 1;
  const total = u ? tokensOf(u.total) : 0;
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="section-title">{tt("adminConsole.usage.title")}</h2>
        <div className="ms-auto flex rounded-md border border-line p-0.5" role="tablist" aria-label={tt("adminConsole.usage.period")}>
          {[
            [1, tt("adminConsole.usage.today")],
            [7, tn("count.days", 7)],
            [30, tn("count.days", 30)],
          ].map(([d, label]) => (
            <button key={d} role="tab" aria-selected={days === d} className={`h-7 rounded px-2.5 text-xs ${days === d ? "bg-active font-medium" : "text-muted"}`} onClick={() => setDays(d as number)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {!u ? (
        <p className="text-sm text-muted">{tt("common.loading")}</p>
      ) : u.total.calls === 0 ? (
        <p className="card p-4 text-sm text-muted">{tt("adminConsole.usage.none")}</p>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
            <div className="card p-4">
              <p className="text-xs text-muted">{tt("adminConsole.usage.totalTokens")}</p>
              <p className="num mt-1 text-2xl font-semibold">{compact(total)}</p>
              <p className="mt-1 text-xs text-muted">{tt("adminConsole.usage.inOut", { in: compact(u.total.prompt), out: compact(u.total.completion) })}</p>
            </div>
            <div className="card p-4">
              <p className="text-xs text-muted">{tt("adminConsole.usage.calls")}</p>
              <p className="num mt-1 text-2xl font-semibold">{compact(u.total.calls)}</p>
              <p className="mt-1 text-xs text-muted">{u.total.failed ? <span className="text-warning">{tt("adminConsole.failed", { n: u.total.failed })}</span> : tt("adminConsole.usage.noErrors")}</p>
            </div>
            <div className="card p-4">
              <p className="text-xs text-muted">{tt("adminConsole.usage.top")}</p>
              <p className="mt-1 truncate text-base font-semibold" dir="ltr" title={u.byModel[0]?.model}>
                {u.byModel[0]?.model.split("/").pop() ?? "—"}
              </p>
              <p className="mt-1 text-xs text-muted">{u.byModel[0] && total ? tt("adminConsole.usage.shareOfTokens", { n: Math.round((tokensOf(u.byModel[0]) / total) * 100) }) : ""}</p>
            </div>
            <div className="card p-4">
              <p className="text-xs text-muted">{tt("adminConsole.usage.avg")}</p>
              <p className="num mt-1 text-2xl font-semibold">{tt("adminConsole.usage.seconds", { n: (u.total.ms / u.total.calls / 1000).toFixed(1) })}</p>
              <p className="mt-1 text-xs text-muted">{tt("adminConsole.usage.tokensPerCall", { n: compact(Math.round(total / u.total.calls)) })}</p>
            </div>
          </div>

          {u.days > 1 && (
            <div className="card p-4">
              <p className="mb-3 text-xs text-muted">{tt("adminConsole.usage.daily")}</p>
              <div className="flex h-28 items-end gap-1" dir="ltr">
                {u.daily.map((d) => (
                  <div key={d.day} className="group relative flex h-full min-w-0 flex-1 items-end" title={tt("adminConsole.usage.dayTitle", { day: d.day, tokens: compact(tokensOf(d)), calls: tn("adminConsole.calls", d.calls) })}>
                    <div className={`w-full rounded-t-sm ${tokensOf(d) ? "bg-primary/80 group-hover:bg-primary" : "bg-sunken"}`} style={{ height: `${Math.max(2, (tokensOf(d) / max) * 100)}%` }} />
                  </div>
                ))}
              </div>
              <div className="mt-1 flex justify-between text-[11px] text-faint" dir="ltr">
                <span>{u.daily[0]?.day.slice(5)}</span>
                <span>{u.daily.at(-1)?.day.slice(5)}</span>
              </div>
            </div>
          )}

          <div className="grid gap-3 @3xl:grid-cols-3">
            <div className="card">
              <p className="border-b border-rule px-4 py-2.5 text-xs font-medium text-muted">{tt("adminConsole.usage.byModel")}</p>
              <ul>
                {u.byModel.map((m) => (
                  <Share key={m.model} label={<span dir="ltr">{m.model.split("/").pop()}</span>} sub={say(m.provider)} value={tokensOf(m)} of={total} right={`${compact(tokensOf(m))} · ${tn("adminConsole.calls", m.calls)}`} />
                ))}
              </ul>
            </div>
            <div className="card">
              <p className="border-b border-rule px-4 py-2.5 text-xs font-medium text-muted">{tt("adminConsole.usage.byPurpose")}</p>
              <ul>
                {u.byPurpose.map((p) => (
                  <Share key={p.purpose} label={p.purpose === "page_ask" ? tt("admin.usage.pageAsk") : PURPOSE[p.purpose] ? tt(PURPOSE[p.purpose]!) : p.purpose} value={tokensOf(p)} of={total} right={compact(tokensOf(p))} />
                ))}
              </ul>
            </div>
            <div className="card">
              <p className="border-b border-rule px-4 py-2.5 text-xs font-medium text-muted">{tt("adminConsole.usage.byUser")}</p>
              {u.byUser.length ? (
                <ul>
                  {u.byUser.map((p) => (
                    <Share key={p.userKey} label={p.name} value={tokensOf(p)} of={tokensOf(u.byUser[0]!)} right={`${compact(tokensOf(p))} · ${p.calls}`} />
                  ))}
                </ul>
              ) : (
                <p className="p-4 text-sm text-muted">—</p>
              )}
            </div>
          </div>
          {u.total.uncounted > 0 && <p className="text-xs text-faint">{tn("adminConsole.usage.uncounted", u.total.uncounted)}</p>}
          <p className="text-xs text-faint">{tt("adminConsole.usage.note")}</p>
        </div>
      )}
    </section>
  );
}

/** plans/11 step 3: whether anything may be published for anyone with the link. Off by default. */
function PublicPolicy() {
  const policy = useQuery(api.publications.publicPolicy) as { allowed: boolean; live: number; pageAsk: boolean } | undefined;
  const set = useMutation(api.publications.setPublicPolicy);
  if (!policy) return null;
  return (
    <section>
      <h2 className="section-title mb-3">{tt("adminConsole.public.title")}</h2>
      <div className="card flex flex-wrap items-center gap-3 p-4 text-sm">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{policy.allowed ? tt("adminConsole.public.allowed") : tt("adminConsole.public.notAllowed")}</p>
          <p className="mt-1 text-xs text-muted">
            {policy.allowed ? tn("adminConsole.public.live", policy.live) : ""}
            {tt("adminConsole.public.body")}
          </p>
        </div>
        <button
          className={policy.allowed ? "btn-secondary h-9" : "btn-primary h-9"}
          onClick={() =>
            void (policy.allowed
              ? ask(tn("adminConsole.public.stopAsk", policy.live), { danger: true, confirmLabel: tt("adminConsole.public.stop") })
              : ask(tt("adminConsole.public.allowAsk"), { confirmLabel: tt("adminConsole.public.allow") })
            ).then(
              (ok) => {
                if (ok) void set({ allowed: !policy.allowed });
              },
            )
          }
        >
          {policy.allowed ? tt("adminConsole.public.stopButton") : tt("adminConsole.public.allowButton")}
        </button>
      </div>
      {policy.allowed && (
        // plans/21 §7: a public page asking the model for visitors who aren't signed in. Off by default.
        <div className="card mt-2 flex flex-wrap items-center gap-3 p-4 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{policy.pageAsk ? tt("admin.pageAsk.on") : tt("admin.pageAsk.off")}</p>
            <p className="mt-1 text-xs text-muted">{tt("admin.pageAsk.body")}</p>
          </div>
          <button
            className="btn-secondary h-9"
            onClick={() =>
              void (policy.pageAsk ? Promise.resolve(true) : ask(tt("admin.pageAsk.confirm"), { confirmLabel: tt("admin.pageAsk.allow") })).then((ok) => {
                if (ok) void set({ allowed: true, pageAsk: !policy.pageAsk });
              })
            }
          >
            {policy.pageAsk ? tt("admin.pageAsk.stop") : tt("admin.pageAsk.allow")}
          </button>
        </div>
      )}
    </section>
  );
}

/** plans/22: the language for everyone who hasn't chosen their own (Arabic unless changed here). */
function WorkspaceLanguage() {
  const me = useQuery(api.account.me);
  const set = useMutation(api.account.setWorkspaceLanguage);
  if (!me) return null;
  return (
    <section>
      <h2 className="section-title mb-3">{tt("admin.lang.title")}</h2>
      <div className="card flex flex-wrap items-center gap-3 p-4 text-sm">
        <p className="min-w-0 flex-1 text-muted">{tt("admin.lang.body")}</p>
        <span className="inline-flex rounded-md border border-line p-0.5" role="radiogroup" aria-label={tt("admin.lang.title")}>
          {(["ar", "en"] as const).map((l) => (
            <button
              key={l}
              lang={l}
              role="radio"
              aria-checked={me.workspaceLang === l}
              className={`h-8 rounded px-3 ${me.workspaceLang === l ? "bg-active text-ink" : "text-muted hover:text-ink"}`}
              onClick={() => void set({ lang: l }).catch((e) => void tell(errorText(e)))}
            >
              {l === "ar" ? "العربية" : "English"}
            </button>
          ))}
        </span>
      </div>
    </section>
  );
}

/** plans/20: the assistants' tool set: a few general tools over the workspace tree, or the named ones. */
function ToolSet() {
  const m = useQuery(api.account.toolMode);
  const set = useMutation(api.account.setToolMode);
  if (!m) return null;
  return (
    <section>
      <h2 className="section-title mb-3">{tt("admin.tools.title")}</h2>
      <div className="card flex flex-wrap items-center gap-3 p-4 text-sm">
        <p className="min-w-0 flex-1 text-muted">{m.mode === "simple" ? tt("admin.tools.simpleBody") : tt("admin.tools.fullBody")}</p>
        <span className="inline-flex rounded-md border border-line p-0.5" role="radiogroup" aria-label={tt("admin.tools.title")}>
          {(["simple", "full"] as const).map((x) => (
            <button
              key={x}
              role="radio"
              aria-checked={m.mode === x}
              className={`h-8 rounded px-3 ${m.mode === x ? "bg-active text-ink" : "text-muted hover:text-ink"}`}
              onClick={() => void set({ mode: x }).catch((e) => void tell(errorText(e)))}
            >
              {x === "simple" ? tt("admin.tools.simple") : tt("admin.tools.full")}
            </button>
          ))}
        </span>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- «بيئة التحليل» (plans/23 step 1)

type SandboxStatus = import("../onebase/lib/sandboxHealth").SandboxStatus;

function useSandboxStatus() {
  const check = useAction(api.sandbox.status);
  const [s, setS] = useState<SandboxStatus | null>(null);
  const run = (fresh: boolean) => void check({ fresh }).then(setS, () => setS(null));
  useEffect(() => run(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  return { s, again: () => run(true) };
}

const SANDBOX_TONE = { working: undefined, outOfDate: "warning", unreachable: "negative", unconfigured: "warning", gvisorMissing: "negative" } as const;

/** The stat beside «مزوّدو النماذج»: the state and the runtime. */
function SandboxStat({ s }: { s: SandboxStatus | null }) {
  return (
    <Stat
      label={tt("sandbox.title")}
      value={s ? tt(`sandbox.state.${s.state}`) : "…"}
      sub={
        s?.runtime ? (
          <span className={s.weak ? "text-warning" : undefined}>
            {tt("sandbox.runtime", { runtime: s.runtime })}
            {s.weak && s.runtime === "runc" ? ` · ${tt("sandbox.runtimeWeak")}` : ""}
          </span>
        ) : undefined
      }
      href="#/admin/overview"
      tone={s ? SANDBOX_TONE[s.state] : undefined}
    />
  );
}

/** A command inside a sentence keeps its left-to-right order in Arabic text (Unicode isolates). */
const ltr = (s: string) => `\u2066${s}\u2069`;

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="mt-2 flex items-center gap-2">
      <code dir="ltr" className="min-w-0 flex-1 rounded bg-sunken px-2 py-1 font-mono text-xs">
        cd deploy && {text}
      </code>
      <button className="btn-secondary h-7 text-xs" onClick={() => void navigator.clipboard?.writeText(`cd deploy && ${text}`).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}>
        {copied ? tt("sandbox.copied") : tt("sandbox.copy")}
      </button>
    </span>
  );
}

/**
 * What to do when it isn't working: what is old and the command that fixes it; gVisor required but
 * missing; or, while it works, weaker isolation (runc) or gVisor without the made tools' connection,
 * each pointing to the install steps in SETUP.md. Nothing when it works under gVisor.
 */
function SandboxNotice({ s, again }: { s: SandboxStatus | null; again: () => void }) {
  if (!s) return null;
  const noBridge = s.gvisorBridge === false;
  if (s.state === "working" && !s.weak && !noBridge) return null;
  const doc = ltr(s.doc);
  return (
    <section className="card flex items-start gap-3 p-4 text-sm">
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${s.state === "unreachable" || s.state === "gvisorMissing" ? "bg-negative" : "bg-warning"}`} />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {tt("sandbox.title")}: {tt(`sandbox.state.${s.state}`)}
        </p>
        {s.state === "outOfDate" && (
          <>
            <p className="mt-1 text-muted">{tt("sandbox.outOfDate", { command: ltr(s.command) })}</p>
            <p className="mt-1 text-muted">
              {tt("sandbox.oldList", { list: s.old.map((o) => tt(`sandbox.old.${o}`)).join(tt("common.sep")) })} {!s.bridge ? tt("sandbox.plainStillWork") : s.sessions && !s.shell && s.old.every((o) => o === "runner" || o === "image" || o === "shell") ? tt("sandbox.shellOnly") : null}
            </p>
            <Command text={s.command} />
          </>
        )}
        {s.state === "unreachable" && <p className="mt-1 text-muted">{tt("sandbox.unreachableBody", { command: ltr("docker compose ps") })}</p>}
        {s.state === "unconfigured" && <p className="mt-1 text-muted">{tt("sandbox.unconfiguredBody")}</p>}
        {s.state === "gvisorMissing" ? (
          <p className="mt-1 text-muted">{tt("sandbox.gvisorMissingBody", { runtime: ltr(s.runtime ?? ""), doc })}</p>
        ) : (
          s.weak && <p className="mt-1 text-muted">{tt("sandbox.weakBody", { runtime: ltr(s.runtime ?? ""), doc })}</p>
        )}
        {noBridge && <p className="mt-1 text-muted">{tt("sandbox.gvisorNoBridge", { flag: ltr("--host-uds=open"), doc })}</p>}
      </div>
      <button className="btn-secondary h-8 text-xs" onClick={again}>
        {tt("adminConsole.overview.check")}
      </button>
    </section>
  );
}

function Overview({ go }: { go: (p: string) => void }) {
  const o = useQuery(api.admin.overview);
  const [days, setDays] = useState(7);
  const u = useQuery(api.usage.summary, { days }) as Usage | undefined;
  const sandbox = useSandboxStatus();
  if (!o) return <p className="text-muted">{tt("common.loading")}</p>;
  const todo: { text: string; action: string; to: string; tone: "warning" | "negative" }[] = [];
  if (o.users.pending) todo.push({ text: tn("adminUsers.pending", o.users.pending), action: tt("adminConsole.overview.review"), to: "/admin/users", tone: "warning" });
  for (const d of o.agents.drafts)
    todo.push({ text: tt("adminConsole.overview.draftLine", { name: d.name, state: d.unpublished ? tt("adminConsole.overview.notPublished") : tt("adminConsole.overview.draftUnpublished") }), action: tt("common.open"), to: "/admin/agents", tone: "warning" });
  for (const s of o.sources.failing) todo.push({ text: tt("adminConsole.overview.sourceFailing", { name: s.name }), action: tt("adminConsole.overview.check"), to: "/admin/sources", tone: "negative" });
  for (const p of o.providers.failing) todo.push({ text: tt("adminConsole.overview.providerFailing", { name: p.name }), action: tt("adminConsole.overview.check"), to: "/admin/providers", tone: "negative" });
  if (!o.levels.total) todo.push({ text: tt("adminConsole.overview.noLevels"), action: tt("adminConsole.overview.createLevel"), to: "/admin/levels", tone: "warning" });

  return (
    <div className="space-y-8">
      <header>
        <h1 className="page-title">{tt("adminConsole.page.overview")}</h1>
        <p className="mt-1.5 text-sm text-muted">{tt("adminConsole.overview.sub")}</p>
      </header>
      <section className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
        <Stat label={tt("adminConsole.page.users")} value={o.users.active} sub={o.users.pending ? <span className="text-warning">{tt("adminConsole.overview.pendingN", { n: o.users.pending })}</span> : tt("adminConsole.overview.allActive")} href="#/admin/users" />
        <Stat
          label={tt("adminConsole.overview.questions24h")}
          value={o.activity.questions24h}
          sub={`${tn("adminConsole.overview.fromPeople", o.activity.people24h)}${o.activity.failed24h ? ` · ${tt("adminConsole.failed", { n: o.activity.failed24h })}` : ""}`}
          href="#/admin/audit"
          tone={o.activity.failed24h ? "warning" : undefined}
        />
        <Stat label={tt("adminConsole.overview.agentsLive")} value={o.agents.live} sub={tt("adminConsole.overview.ofN", { n: o.agents.total })} href="#/admin/agents" />
        <Stat label={tt("adminConsole.overview.sharedSpaces")} value={o.spaces.total} sub={o.spaces.sensitive ? tt("adminConsole.overview.sensitiveN", { n: o.spaces.sensitive }) : undefined} href="#/admin/spaces" />
        <Stat label={tt("adminConsole.page.sources")} value={o.sources.total} sub={o.sources.failing.length ? <span className="text-negative">{tt("adminConsole.overview.notConnecting", { n: o.sources.failing.length })}</span> : undefined} href="#/admin/sources" />
        <Stat label={tt("adminConsole.page.providers")} value={o.providers.total || tt("adminConsole.overview.server")} sub={o.providers.total ? undefined : tt("adminConsole.overview.fromServer")} href="#/admin/providers" />
        <SandboxStat s={sandbox.s} />
        <Stat label={tt("adminConsole.overview.levels")} value={o.levels.total} sub={o.levels.defaultName ? tt("adminConsole.overview.defaultLevel", { name: o.levels.defaultName }) : tt("adminConsole.overview.noLimits")} href="#/admin/levels" />
        <Stat label={tt("adminConsole.overview.tokensToday")} value={u ? compact(tokensOf(u.today)) : "…"} sub={u ? tn("adminConsole.calls", u.today.calls) : undefined} href="#/admin/overview" />
        <Stat
          label={tt("adminConsole.overview.citeDoubts")}
          value={o.citeDoubts.doubted}
          sub={o.citeDoubts.checked ? tt("adminConsole.overview.citeChecked", { n: o.citeDoubts.checked }) : tt("adminConsole.overview.citeNone")}
          href="#/admin/overview"
          tone={o.citeDoubts.doubted ? "warning" : undefined}
        />
      </section>
      <SandboxNotice s={sandbox.s} again={sandbox.again} />
      {o.citeDoubts.byAgent.length > 0 && (
        <section>
          <h2 className="section-title mb-1">{tt("adminConsole.overview.citeDoubts")}</h2>
          <p className="mb-3 text-xs text-muted">{tt("adminConsole.overview.citeBody")}</p>
          <ul className="card divide-y divide-rule">
            {o.citeDoubts.byAgent.map((a) => (
              <li key={a.agentId} className="flex items-center gap-3 px-4 py-3 text-sm">
                <span className="min-w-0 flex-1">{a.name}</span>
                <span className="num text-warning">{a.doubted}</span>
                <span className="text-xs text-muted">{tt("adminConsole.overview.ofN", { n: a.checked })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="section-title mb-3">{tt("adminConsole.overview.attention")}</h2>
        {todo.length ? (
          <ul className="card divide-y divide-rule">
            {todo.map((t, i) => (
              <li key={i} className="flex items-center gap-3 px-4 py-3 text-sm">
                <span className={`h-2 w-2 shrink-0 rounded-full ${t.tone === "negative" ? "bg-negative" : "bg-warning"}`} />
                <span className="min-w-0 flex-1">{t.text}</span>
                <button className="btn-secondary h-8 text-xs" onClick={() => go(t.to)}>
                  {t.action}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="card flex items-center gap-2 p-4 text-sm text-muted">
            <Icon name="check" className="text-positive" /> {tt("adminConsole.overview.nothing")}
          </p>
        )}
      </section>
      <PublicPolicy />
      <WorkspaceLanguage />
      <ToolSet />
      <UsagePanel u={u} days={days} setDays={setDays} />
    </div>
  );
}
