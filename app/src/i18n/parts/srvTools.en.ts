// plans/22 step 3: English for srvTools.ar.ts (same keys).

import type { srvToolsAr } from "./srvTools.ar";

export const srvToolsEn = {
  "tool.ls": "Listing the contents…",
  "tool.read": "Reading…",
  "tool.search": "Searching…",
  "tool.write": "Writing…",
  "tool.edit": "Editing…",
  "tool.run": "Running…",
  "tool.skill": "Loading the skill…",
  "tool.share": "Sharing…",

  "srv.general.skillFileSaved": "Saved {file} in /{skill}",
  "srv.save.saved": "Saved {name} in {space}",
  "srv.save.mySpace": "My space",
  "srv.save.gone": "This file is no longer there; run the analysis again.",
  "srv.general.skillFileEdited": "Edited {file} in /{skill}",
  "srv.general.memoryEdited": "Memory: corrected {changed}, removed {removed}.",
} satisfies Partial<Record<keyof typeof srvToolsAr, string>>;
