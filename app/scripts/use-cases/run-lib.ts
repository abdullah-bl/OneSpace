// Helpers for running the use cases and reading what the agents did.
import { Client, sleep, type Answer } from "./lib";

/** A list with its rows as { column name: value }. */
export async function readList(c: Client, listId: string) {
  const l: any = await c.q("lists:get", { listId });
  const cols: any[] = l.columns ?? l.list?.columns;
  const rows: any[] = (l.rows ?? []).map((r: any) => ({ _id: r._id ?? r.id, ...Object.fromEntries(cols.map((col) => [col.name, r.cells?.[col.key] ?? ""])) }));
  return { cols, rows };
}

/** Adds a row by column names. */
export async function addRow(c: Client, listId: string, values: Record<string, any>) {
  const { cols } = await readList(c, listId);
  const cells: Record<string, any> = {};
  for (const [name, v] of Object.entries(values)) {
    const col = cols.find((x) => x.name === name);
    if (!col) throw new Error(`no column ${name}`);
    cells[col.key] = v;
  }
  return await c.m("lists:addRow", { listId, cells });
}

export async function setCell(c: Client, listId: string, rowId: string, name: string, value: any) {
  const { cols } = await readList(c, listId);
  await c.m("lists:updateRow", { rowId, cells: { [cols.find((x) => x.name === name).key]: value } });
}

/** The tasks of a space made after `since`, newest first. */
export async function tasksSince(c: Client, spaceId: string, since: number): Promise<any[]> {
  const b: any = await c.q("tasks:board", { spaceId });
  const all: any[] = Array.isArray(b) ? b : (b.tasks ?? Object.values(b).flat());
  return all.filter((t: any) => (t.createdAt ?? 0) >= since).sort((x: any, y: any) => y.createdAt - x.createdAt);
}

/** Waits for the task a trigger made after `since` and for the agent's turn on it. */
export async function agentWork(c: Client, spaceId: string, since: number, timeoutMs = 6 * 60_000): Promise<{ task: any; answer: Answer; secs: number }> {
  const t0 = Date.now();
  let task: any;
  while (!task) {
    const found = (await tasksSince(c, spaceId, since))[0];
    if (found) task = await c.q("tasks:get", { taskId: found._id }); // the board has no threadId
    if (!task?.threadId) {
      task = undefined;
      if (Date.now() - t0 > 60_000) throw new Error("no task appeared: the trigger did not fire");
      await sleep(1500);
    }
  }
  const answer = await c.settle(task.threadId, new Set(), timeoutMs);
  return { task, answer, secs: Math.round((Date.now() - t0) / 1000) };
}

/** What the agent ran and changed, one line each. */
export function show(a: Answer) {
  if (a.error) console.log("  ERROR:", a.error);
  for (const s of a.steps ?? []) {
    const label = String(s.label ?? "").split("⁣")[0];
    const cmd = s.shell?.command ? `  $ ${String(s.shell.command).replace(/\s+/g, " ").slice(0, 160)}` : "";
    console.log(`  · ${label}${s.ms ? ` (${s.ms} ms)` : ""}${cmd}`);
    for (const ch of s.shell?.changes ?? []) console.log(`      ↳ ${JSON.stringify(ch).slice(0, 200)}`);
  }
  for (const p of a.proposals ?? []) console.log(`  ▸ ${p.tool ?? p.toolName ?? ""}: ${p.state ?? p.status ?? ""}${p.auto ? " (ran without asking)" : ""} ${String(p.summary ?? p.title ?? "").split("\u2063")[0].slice(0, 120)}`);
  console.log("  ANSWER:", a.text.replace(/\n{2,}/g, "\n").slice(0, 1500));
}
