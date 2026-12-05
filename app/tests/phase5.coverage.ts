// Phase 5 public functions; each is checked per actor × space in phase5.permissions.test.ts.
export const PHASE5_COVERED = [
  "analysis:run",
  "analysis:myRuns",
  "analysis:getRun",
  // plans/23 step 5: an unsaved output's preview, only for the person who ran it (python-sessions.test.ts).
  "analysis:preview",
];
