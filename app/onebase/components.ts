import { plugin } from "bun";
import { defineComponents } from "onebase/components";
import { agent } from "onebase/components/agent";
import { rag } from "onebase/components/rag";
import { rateLimiter, MINUTE } from "onebase/components/rate-limiter";
import { workQueue } from "onebase/components/work-queue";
import { workflow } from "onebase/components/workflow";
// @onebase/teams and @onebase/notifications, installed from GitHub as part of the
// onebase-components monorepo (bun can not install a subdirectory of a git repo, so packages are
// imported by their path inside the repo).
import { teams } from "onebase-components/packages/teams/src/index.ts";
import * as email from "onebase-components/packages/email/src/index.ts";

// @onebase/notifications imports its sibling "@onebase/email" by package name, which only
// resolves inside the monorepo's own workspace. Provide it as a virtual module (the same
// mechanism onebase uses for "onebase/server") and load notifications after it is registered.
// tsconfig.json maps the same name for the typechecker. Upstream issue: see README.
plugin({
  name: "onespace-onebase-email",
  setup(build) {
    build.module("@onebase/email", () => ({ exports: email, loader: "object" }));
  },
});
const { notifications } = await import("onebase-components/packages/notifications/src/index.ts");

// The vector size is fixed when the rag mount's index is built: it must match EMBED_DIMENSIONS
// in the server's environment at start-up (embeddinggemma-2: 768). ai.ts also pins the model
// name with the index and refuses to run if either changes.
const EMBED_DIMENSIONS = Number(process.env.EMBED_DIMENSIONS || 768);
const GPU_SLOTS = Math.max(1, Number(process.env.GPU_SLOTS || 4));

// The workspace (department) is one team: admin = workspace admin, member = employee.
// Space membership (manager|member|reader) is in the app's own spaceMembers table.
// notes: the in-app notification feed, one subject per user id. No email channel (on-prem,
// nothing leaves the server); the app only exposes it through notifications.ts wrappers.
export default defineComponents({
  workspace: teams({ roles: ["admin", "member"], manageRole: "admin", joinRole: "member" }),
  notes: notifications({ retentionMs: 90 * 86_400_000 }),
  // Document index: one namespace per space (the permission boundary), key = file id.
  docs: rag({ dimensions: EMBED_DIMENSIONS }),
  // Threads, messages and answer streams. The generation loop is ours (chat.ts runTurn).
  chat: agent({}),
  // File ingestion pipeline (ingest.ts): extract → normalize → chunk → embed, durable.
  ingest: workflow(),
  // Every chat turn goes through this queue: at most GPU_SLOTS generations at once (llama-server --parallel).
  gpu: workQueue({ maxParallelism: GPU_SLOTS, retry: { maxAttempts: 1 }, timeoutMs: 10 * 60_000 }),
  limiter: rateLimiter({
    rates: {
      // Per user: bursts of CHAT_BURST questions (6), then CHAT_RATE_PER_MIN per minute (10).
      chatTurn: { kind: "token bucket", rate: Number(process.env.CHAT_RATE_PER_MIN || 10), period: MINUTE, capacity: Number(process.env.CHAT_BURST || 6) },
      // Public pages (plans/11 step 3), per client address: views, form replies; and replies per page.
      publicView: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 30 },
      publicReply: { kind: "token bucket", rate: 4, period: MINUTE, capacity: 3 },
      publicReplyPerPage: { kind: "token bucket", rate: 120, period: MINUTE, capacity: 60 },
      // Apps (plans/13): data-API calls from a public page per address, and from a signed-in reader (or a test).
      appCall: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 20 },
      appCallUser: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 40 },
      // plans/21 §7: a page's questions to the model (onespace.ask), per person (or per address when not signed in).
      pageAsk: { kind: "token bucket", rate: 10, period: MINUTE, capacity: 6 },
    },
  }),
});
