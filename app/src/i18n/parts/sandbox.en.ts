// plans/23 step 1: English for sandbox.ar.ts (same keys).

import type { sandboxAr } from "./sandbox.ar";

export const sandboxEn = {
  "sandbox.title": "Analysis environment",
  "sandbox.state.working": "Working",
  "sandbox.state.outOfDate": "Out of date",
  "sandbox.state.unreachable": "Not reachable",
  "sandbox.state.unconfigured": "Not set up",
  "sandbox.outOfDate": "The analysis environment on the server is out of date. Update it with {command} in the deploy folder.",
  "sandbox.oldList": "Out of date: {list}.",
  "sandbox.old.runner": "the runner",
  "sandbox.old.image": "the run image",
  "sandbox.old.checks": "the isolation check",
  "sandbox.old.bridge": "the connection made tools need",
  "sandbox.plainStillWork": "Plain analysis works; made tools don't until it's updated.",
  "sandbox.unreachableBody": "The app can't reach the runner, so file analysis doesn't work. Check it on the server with {command}.",
  "sandbox.unconfiguredBody": "SANDBOX_URL and SANDBOX_SECRET aren't set on the server, so file analysis doesn't work.",
  "sandbox.runtime": "Isolation: {runtime}",
  "sandbox.runtimeWeak": "weaker than gVisor",
  "sandbox.copy": "Copy",
  "sandbox.copied": "Copied",
} satisfies Record<keyof typeof sandboxAr, string>;
