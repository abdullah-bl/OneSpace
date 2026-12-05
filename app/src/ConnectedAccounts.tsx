// plans/21 §5: each person's own account on a connector. «حساباتي المربوطة» (#/accounts), the
// return from the provider (#/connected/<state>/<code>), «اربط حسابك» above a chat's composer, and
// the composer's switches that turn a connector off in one chat. Backend: connectorAuth.ts and
// dataSources.ts (forThread, setInThread). Tokens never come here; the browser only carries the
// one-time code back to the server.

import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate } from "./lib";
import { Icon } from "./icons";
import { ask, EmptyState, PageHeader, PopoverItem, tell } from "./ui";
import { say, t } from "./i18n";

const RETURN_KEY = "onespace:connectReturn";

/** «اربط حسابك» (or, for an admin, «اربط حساب الوكيل»): to the provider, and back here afterwards. */
export function useConnectAccount() {
  const start = useMutation(api.connectorAuth.start);
  return async (sourceId: string, agentUserId?: string) => {
    try {
      const { url } = await start({ sourceId, ...(agentUserId ? { agentUserId } : {}), origin: window.location.origin });
      sessionStorage.setItem(RETURN_KEY, window.location.hash || "#/");
      window.location.assign(url);
    } catch (e) {
      void tell(errorText(e));
    }
  };
}

/** «حساباتي المربوطة»: the systems that run as my own account, each connected or not. */
export function ConnectedAccountsView() {
  const list = useQuery(api.connectorAuth.mine);
  const disconnect = useMutation(api.connectorAuth.disconnect);
  const connect = useConnectAccount();
  return (
    <div>
      <PageHeader title={t("accounts.title")} subtitle={t("accounts.subtitle")} />
      {list === undefined ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : list.length === 0 ? (
        <EmptyState icon="link" title={t("accounts.empty")} />
      ) : (
        <ul className="space-y-2">
          {list.map((c) => (
            <li key={c._id} className="card flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
              <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${c.connected ? "bg-primary-soft text-primary" : "bg-sunken text-muted"}`}>
                <Icon name="link" size={16} />
              </span>
              <div className="min-w-56 flex-1">
                <p className="font-medium">{c.name}</p>
                <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted">{c.description}</p>
                <p className={`mt-1 text-xs ${c.connected ? "text-positive" : "text-muted"}`}>{c.connected && c.connectedAt ? t("accounts.connectedAt", { date: formatDate(c.connectedAt) }) : t("accounts.notConnected")}</p>
              </div>
              {c.connected ? (
                <button
                  className="btn-secondary h-8 text-xs"
                  onClick={() =>
                    void ask(t("accounts.disconnectConfirm", { name: c.name }), { danger: true, confirmLabel: t("accounts.disconnect") }).then((ok) => {
                      if (ok) void disconnect({ sourceId: c._id }).catch((e) => void tell(errorText(e)));
                    })
                  }
                >
                  {t("accounts.disconnect")}
                </button>
              ) : (
                <button className="btn-primary h-8 text-xs" onClick={() => void connect(c._id)}>
                  {t("accounts.connect")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Back from the provider: finishes once as the signed-in person, then returns where they started. */
export function ConnectFinish({ state, code, go }: { state: string; code: string; go: (path: string) => void }) {
  const finish = useAction(api.connectorAuth.finish);
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    // The code leaves the address bar and the history at once.
    window.history.replaceState(null, "", "#/connected");
    if (state === "error") return setOut({ ok: false, text: t("accounts.failed", { error: code }) });
    finish({ state, code })
      .then((r) => setOut(r.ok ? { ok: true, text: t(r.forAgent ? "accounts.doneAgent" : "accounts.done", { name: r.name }) } : { ok: false, text: t("accounts.failed", { error: say(r.error) }) }))
      .catch((e) => setOut({ ok: false, text: t("accounts.failed", { error: errorText(e) }) }));
  }, []);
  const back = () => {
    const to = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    go(to && to.startsWith("#/") && !to.startsWith("#/connected") ? to.slice(1) : "/accounts");
  };
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      {!out ? (
        <p className="text-sm text-muted" role="status">
          {t("accounts.connecting")}
        </p>
      ) : (
        <>
          <p className={`mb-5 ${out.ok ? "text-positive" : "text-negative"}`} role="status">
            {out.text}
          </p>
          <button className="btn-primary" onClick={back}>
            {t("accounts.back")}
          </button>
        </>
      )}
    </div>
  );
}

/** Above a chat's composer: the connectors a call here needed my account for. */
export function NeedsAccountBar({ threadId }: { threadId: string }) {
  const needed = useQuery(api.connectorAuth.needed, { threadId });
  const connect = useConnectAccount();
  if (!needed?.length) return null;
  return (
    <div className="mb-2 space-y-1.5">
      {needed.map((c) => (
        <div key={c._id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-sunken px-3 py-2 text-sm">
          <Icon name="link" size={15} className="text-muted" />
          <span className="flex-1">{t("chat.needsAccount", { name: c.name })}</span>
          <button className="btn-primary h-8 text-xs" onClick={() => void connect(c._id)}>
            {t("accounts.connect")}
          </button>
        </div>
      ))}
    </div>
  );
}

/** In the composer's «+» menu: each connector this chat may use, on or off here. */
export function ConnectorSwitches({ threadId }: { threadId: string }) {
  const list = useQuery(api.dataSources.forThread, { threadId });
  const set = useMutation(api.dataSources.setInThread);
  if (!list?.length) return null;
  return (
    <>
      <div className="mx-2.5 mt-1 border-t border-rule pt-2 text-xs text-muted">{t("composer.connectors")}</div>
      {list.map((c) => (
        <PopoverItem
          key={c._id}
          icon="database"
          title={c.name}
          description={c.on ? t("composer.connectorOn") : t("composer.connectorOff")}
          checked={c.on}
          onSelect={() => void set({ threadId, sourceId: c._id, on: !c.on }).catch((e) => void tell(errorText(e)))}
        />
      ))}
    </>
  );
}
