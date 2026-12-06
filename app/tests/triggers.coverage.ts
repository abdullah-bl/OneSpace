// plans/21 §3 (triggers): public functions, each checked in triggers.test.ts.
export const TRIGGERS_COVERED = ["triggers:forSpace", "triggers:options", "triggers:create", "triggers:setEnabled", "triggers:rotateSecret", "triggers:remove"];
// The one-step setup from a space's Triggers tab, each checked in space-agent-setup.test.ts.
TRIGGERS_COVERED.push("spaceAgent:draft", "spaceAgent:create");
