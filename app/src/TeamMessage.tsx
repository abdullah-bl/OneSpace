// A message between colleagues in a shared chat (plans/16): «@محمد خلّص التقرير» goes to Mohammed,
// not to the assistant. Everyone sees who it's for and what each person did with it; the person
// named sees a card: hand it to the assistant (it works as them, and the answer is in the chat for
// everyone), take it themselves, or mark it done. Backend: chat:handoff.

import { useState } from "react";
import { useMutation } from "onebase/react";
import { api, errorText } from "./lib";
import { Icon } from "./icons";
import { joinList, say, t as tr } from "./i18n";

export type TeamTo = { userId: string; name: string; state: "pending" | "assistant" | "self" | "done"; mine: boolean; agent?: boolean };

const STATE: Record<TeamTo["state"], (name: string) => string> = {
  pending: (name) => tr("team.pending", { name }),
  assistant: (name) => tr("team.assistant", { name }),
  self: (name) => tr("team.self", { name }),
  done: (name) => tr("team.done", { name }),
};
// The same states about me, in the second person («بانتظارك»، not «بانتظار أنت»).
const MY_STATE = { pending: "team.myPending", assistant: "team.myAssistant", self: "team.mySelf", done: "team.myDone" } as const;
const TONE: Record<TeamTo["state"], string> = { pending: "badge", assistant: "badge-primary", self: "badge-primary", done: "badge-positive" };

export function TeamMessage({ messageId, author, mine, text, to, viaAssistant, canWrite, busy }: { messageId: string; author: string | null; mine: boolean; text: string; to: TeamTo[]; viaAssistant?: boolean; canWrite: boolean; busy: boolean }) {
  const handoff = useMutation(api.chat.handoff);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const me = to.find((t) => t.mine);
  const act = async (action: "assistant" | "self" | "done") => {
    setError("");
    setWorking(true);
    try {
      await handoff({ messageId, action });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setWorking(false);
    }
  };
  return (
    <div className="flex animate-rise flex-col items-start gap-1.5">
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
        <Icon name="users" size={13} />
        {mine ? tr("chat.you") : (author ?? tr("common.colleague"))} ← {to.length ? joinList(to.map((t) => (t.mine ? tr("chat.you") : say(t.name)))) : tr("team.everyone")}
        {viaAssistant && <span className="text-faint">· {tr("team.viaAssistant")}</span>}
      </span>
      <div className="max-w-[85%] rounded-2xl rounded-ss-md border border-line bg-surface px-4 py-2.5 text-[15px] leading-7">
        <div className="whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
          {text}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {to.map((t) => (
          <span key={t.userId} className={TONE[t.state]}>
            {t.mine ? tr(MY_STATE[t.state]) : t.agent && t.state === "assistant" ? tr("team.agentWorking", { name: say(t.name) }) : STATE[t.state](say(t.name))}
          </span>
        ))}
      </div>
      {me && me.state !== "done" && (
        <div className="card mt-1 w-full max-w-[85%] space-y-2 p-3 text-sm">
          <p className="text-xs text-muted">
            {me.state === "pending" ? tr("team.forYou") : me.state === "assistant" ? tr("team.handedOver") : tr("team.yours")}
          </p>
          <div className="flex flex-wrap gap-2">
            {me.state === "pending" && canWrite && (
              <button className="btn-primary h-8 text-xs" disabled={working || busy} onClick={() => void act("assistant")} title={tr("team.handOverHint")}>
                <Icon name="bot" size={13} /> {tr("team.handOver")}
              </button>
            )}
            {me.state === "pending" && (
              <button className="btn-secondary h-8 text-xs" disabled={working} onClick={() => void act("self")}>
                {tr("team.takeIt")}
              </button>
            )}
            <button className="btn-ghost h-8 text-xs" disabled={working} onClick={() => void act("done")}>
              <Icon name="check" size={13} /> {tr("team.markDone")}
            </button>
          </div>
          {busy && me.state === "pending" && canWrite && <p className="text-[11px] text-faint">{tr("team.busy")}</p>}
          {error && <p className="text-xs text-negative">{error}</p>}
        </div>
      )}
    </div>
  );
}

/** The question that hands a colleague's message to the assistant: one quiet line, not a bubble. */
export function HandoffLine({ by }: { by: string | null }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <Icon name="bot" size={13} />
      <span>{by ? tr("team.handoffBy", { name: by }) : tr("team.handoffMine")}</span>
    </div>
  );
}
