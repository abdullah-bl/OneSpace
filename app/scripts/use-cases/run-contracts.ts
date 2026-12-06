// Contracts: a new contract file starts «مراجع العقود», who fills the obligations list and asks for tasks.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ADMIN, CONTENT, login, state } from "./lib";
import { agentWork, readList, show, tasksSince } from "./run-lib";

const st = state().contracts;
const admin = await login(ADMIN);
const dir = join(CONTENT, process.argv[2] ?? "contracts"); // "contracts-amendment": a second file, for a second run
const since = Date.now();
for (const f of readdirSync(dir)) await admin.upload(st.spaceId, join(dir, f));
const { answer, secs } = await agentWork(admin, st.spaceId, since, 8 * 60_000);
console.log(`→ ${secs}s`);
show(answer);
for (const r of (await readList(admin, st.listId)).rows) console.log("  ROW:", [r["الالتزام"], r["على من"], r["الموعد"], r["المبلغ (ريال)"], r["البند"], r["الحالة"]].join(" | "));
for (const t of await tasksSince(admin, st.spaceId, since)) console.log("  TASK:", t.title, "| due", t.due ? new Date(t.due).toISOString().slice(0, 10) : "-", "|", t.status, "|", (t.assignees ?? []).map((x: any) => x.name).join(","));
