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
  "sandbox.old.sessions": "keeping variables between runs",
  "sandbox.sessionsFull": "The analysis environment is busy right now. Try again in a moment.",
  "sandbox.plainStillWork": "Plain analysis works; made tools don't until it's updated.",
  "sandbox.unreachableBody": "The app can't reach the runner, so file analysis doesn't work. Check it on the server with {command}.",
  "sandbox.unconfiguredBody": "SANDBOX_URL and SANDBOX_SECRET aren't set on the server, so file analysis doesn't work.",
  "sandbox.runtime": "Isolation: {runtime}",
  "sandbox.runtimeWeak": "weaker than gVisor",
  "sandbox.state.gvisorMissing": "gVisor required but missing",
  "sandbox.gvisorMissingBody": "This server requires gVisor (SANDBOX_REQUIRE_GVISOR), but runs use {runtime}, so file analysis doesn't work. Install it as {doc} says.",
  "sandbox.weakBody": "Analysis runs in plain Docker ({runtime}). For stronger isolation, install gVisor as {doc} says.",
  "sandbox.gvisorNoBridge": "Runs under gVisor can't reach the connection made tools need. Register runsc with {flag} as {doc} says.",
  "sandbox.gvisorRequiredRun": "File analysis is off: this server requires gVisor and it isn't installed. Tell the platform admin.",
  "sandbox.copy": "Copy",
  "sandbox.copied": "Copied",
  "sandbox.sessionRestarted": "The analysis session started again: variables and files loaded before are gone, so load them again.",
  "sandbox.sessionEndedByRun": "This run ended the analysis session; the next run starts a new one.",
} satisfies Record<keyof typeof sandboxAr, string>;
