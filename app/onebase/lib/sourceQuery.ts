// Running one call of a connector's tool (dataSources.ts, lib/connectorTools.ts), from an action.
//
// Reads, as before:
//   Databases (Bun.SQL: postgres, mysql, sqlite): one SELECT/WITH statement only, checked here, then
//   run inside a read-only transaction with a statement timeout and wrapped in an outer LIMIT, so
//   even a statement that slips past the check can't write or run long.
//   HTTP: GET only, under the base URL and the allowed path prefixes; the auth header is added here.
//   Search: a SearxNG-style JSON endpoint (…/search?q=…&format=json) or any URL with {q}.
// Writes (plans/21 §5), only when the connector's tool allows them (checked by the caller):
//   Databases: a structured request (table, values, where as column = value) that code turns into a
//   parameterised statement — never SQL from the model. Edits and deletes need a condition and have
//   a row ceiling counted inside the transaction (rolled back when over); the rows as they were are
//   kept so «تراجع» can put them back (undoDbWrite).
//   HTTP: POST/PUT/PATCH/DELETE with a JSON body, under the tool's path prefix.
// MCP: a Model Context Protocol server over Streamable HTTP (JSON-RPC POST; JSON or SSE replies).
// A tool pinned at «افحص» is called only while the server still describes it the same way.

import { SQL } from "bun";
import { mcpHash, type ConnectorTool, type McpToolDef, type TableInfo } from "./connectorTools";
import { arabic, keyed, msg, type Msg, type MsgValue } from "./say";

/** An error people may read (the admin's «افحص», an action card), keyed (plans/22). */
const fail = (key: Parameters<typeof msg>[0], values?: Record<string, MsgValue>) => new Error(keyed(msg(key, values)));

export type SourceKind = "postgres" | "mysql" | "sqlite" | "http" | "search" | "mcp";
/** `bearer`: the caller's own access token, for a connector that runs as each person's account (plans/21 §5). */
export type SourceSecret = { kind: SourceKind; url: string; headerName?: string; headerValue?: string; paths?: string[]; rowLimit: number; writeLimit: number; bearer?: string };
/** `said`: a database write's `text` as a message, for the action card (plans/22). */
export type SourceAnswer = { columns?: string[]; rows?: Record<string, unknown>[]; text?: string; said?: Msg; truncated: boolean; changed?: number; undo?: DbUndo };
/** What «تراجع» needs to put a database write back. Server code only; never the model's words. */
export type DbUndo = { op: "add" | "edit" | "delete"; table: string; key: string[]; columns: string[]; rows: Record<string, unknown>[]; keys: Record<string, unknown>[] };

export const TIMEOUT_MS = 15_000;
const MAX_TEXT = 60_000;
const WRITE_WORDS =
  /\b(insert|update|delete|merge|upsert|drop|alter|create|truncate|grant|revoke|copy|call|exec|execute|attach|detach|pragma|vacuum|reindex|lock|into|outfile|dumpfile|nextval|setval|pg_sleep|sleep|benchmark|dblink|lo_import|lo_export|pg_read_file|pg_read_binary_file|pg_ls_dir|load_file)\b/i;

/** Comments and string literals removed, for checking only (the query runs as written). */
function skeleton(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/`[^`]*`/g, "``");
}

/** Throws with an Arabic reason unless `sql` is a single read-only SELECT. Returns it without a trailing ";". */
export function checkReadOnlySql(sql: string): string {
  const text = sql.trim().replace(/;\s*$/, "");
  if (!text) throw fail("srv.sourceQuery.emptyQuery");
  if (text.length > 8000) throw fail("srv.sourceQuery.queryTooLong");
  const sk = skeleton(text);
  if (sk.includes(";")) throw fail("srv.sourceQuery.oneQuery");
  if (!/^\s*(select|with)\b/i.test(sk)) throw fail("srv.sourceQuery.selectOnly");
  const bad = sk.match(WRITE_WORDS);
  if (bad) throw fail("srv.sourceQuery.wordNotAllowed", { word: bad[0] });
  return text;
}

function connectUrl(kind: SourceKind, url: string, write = false): string {
  if (kind === "sqlite") {
    const path = url.replace(/^sqlite:\/\//, "").replace(/\?.*$/, "");
    return `sqlite://${path}?mode=${write ? "rw" : "ro"}`;
  }
  return url;
}

function plain(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return `<${v.length} بايت>`;
  if (typeof v === "object") return JSON.stringify(v).slice(0, 500);
  if (typeof v === "string" && v.length > 1000) return v.slice(0, 1000) + "…";
  return v;
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const t = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(fail("srv.sourceQuery.timeout")), TIMEOUT_MS)));
  return Promise.race([work, t]).finally(() => clearTimeout(timer));
}

async function runSql(src: SourceSecret, raw: string): Promise<SourceAnswer> {
  const q = checkReadOnlySql(raw);
  const limit = Math.max(1, Math.min(src.rowLimit, 1000));
  const db = new SQL(connectUrl(src.kind, src.url), { max: 1, idleTimeout: 5, connectionTimeout: 8 } as any);
  const wrapped = `SELECT * FROM (${q}) AS onespace_q LIMIT ${limit + 1}`;
  try {
    const work = (async () => {
      if (src.kind === "sqlite") return await db.unsafe(wrapped);
      return await db.begin(async (tx: any) => {
        if (src.kind === "postgres") {
          await tx.unsafe("SET TRANSACTION READ ONLY");
          await tx.unsafe(`SET LOCAL statement_timeout = ${TIMEOUT_MS}`);
        } else {
          await tx.unsafe(`SET SESSION max_execution_time = ${TIMEOUT_MS}`);
        }
        return await tx.unsafe(wrapped);
      });
    })();
    const rows = (await withTimeout(work)) as Record<string, unknown>[];
    const list = [...rows].slice(0, limit).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])));
    return { columns: list[0] ? Object.keys(list[0]) : [], rows: list, truncated: rows.length > limit };
  } finally {
    db.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- database writes

type Value = string | number | boolean | null;

/** An identifier quoted for the dialect. Tables of postgres may be schema.table. */
function qid(kind: SourceKind, name: string, table = false): string {
  const parts = table && kind === "postgres" ? name.split(".") : [name];
  return parts.map((p) => (kind === "mysql" ? "`" + p.replace(/`/g, "``") + "`" : '"' + p.replace(/"/g, '""') + '"')).join(".");
}

/** Values go in as parameters, never as text in the statement. */
class Params {
  list: unknown[] = [];
  constructor(private kind: SourceKind) {}
  add(v: Value): string {
    this.list.push(typeof v === "boolean" && this.kind === "sqlite" ? (v ? 1 : 0) : v);
    return this.kind === "postgres" ? `$${this.list.length}` : "?";
  }
}

function checkValues(what: MsgValue, raw: unknown, columns: string[], required: boolean): Record<string, Value> {
  if (raw === undefined || raw === null) {
    if (required) throw fail("srv.sourceQuery.send", { what });
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) throw fail("srv.sourceQuery.notObject", { what });
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!columns.includes(k)) throw fail("srv.sourceQuery.noColumn", { what, column: k, columns });
    if (v !== null && typeof v !== "string" && typeof v !== "boolean" && !(typeof v === "number" && Number.isFinite(v))) throw fail("srv.sourceQuery.badValue", { what, column: k });
    if (typeof v === "string" && v.length > 100_000) throw fail("srv.sourceQuery.valueTooLong", { what, column: k });
    out[k] = v as Value;
  }
  if (required && !Object.keys(out).length) throw fail("srv.sourceQuery.empty", { what });
  return out;
}

function whereSql(kind: SourceKind, p: Params, cond: Record<string, unknown>): string {
  return Object.entries(cond)
    .map(([c, v]) => (v === null ? `${qid(kind, c)} IS NULL` : `${qid(kind, c)} = ${p.add(v as Value)}`))
    .join(" AND ");
}

/** A value as it can be put back later: plain JSON, nothing lost. Binary data can't be kept. */
function keepable(v: unknown): Value {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) throw fail("srv.sourceQuery.binary");
  if (typeof v === "object") return JSON.stringify(v);
  return v as Value;
}

function keepRow(r: Record<string, unknown>, cols: string[]): Record<string, Value> {
  return Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, keepable(r[c])]));
}

/** The key columns to select: SQLite's rowid by name, the rest as they are. */
function keySelect(kind: SourceKind, key: string[]): string {
  return key.map((k) => (k === "rowid" && kind === "sqlite" ? `rowid AS "rowid"` : qid(kind, k))).join(", ");
}

/** Over the ceiling: thrown inside the transaction, so nothing is written. */
export class OverCeiling extends Error {}

async function inWriteTx<T>(src: SourceSecret, fn: (tx: any) => Promise<T>): Promise<T> {
  const db = new SQL(connectUrl(src.kind, src.url, true), { max: 1, idleTimeout: 5, connectionTimeout: 8 } as any);
  try {
    return await withTimeout(
      db.begin(async (tx: any) => {
        if (src.kind === "postgres") await tx.unsafe(`SET LOCAL statement_timeout = ${TIMEOUT_MS}`);
        return await fn(tx);
      }),
    );
  } finally {
    db.close().catch(() => {});
  }
}

const countOf = (r: any): number => Number(r?.count ?? r?.affectedRows ?? 0);

/**
 * Adds, edits or deletes rows through a built-in database tool. The table and columns come from the
 * tool pinned at «افحص» (never from the model); values only ever travel as parameters.
 */
export async function runDbWrite(src: SourceSecret, tool: ConnectorTool, args: Record<string, unknown>): Promise<SourceAnswer> {
  const kind = src.kind;
  const table = tool.table!;
  const columns = tool.columns ?? [];
  const key = tool.key ?? [];
  const ceiling = Math.max(1, Math.min(src.writeLimit, 500));
  const T = qid(kind, table, true);
  const lock = kind === "sqlite" ? "" : " FOR UPDATE";
  if (tool.op === "add") {
    const rows = Array.isArray(args.rows) ? args.rows : args.values ? [args.values] : [];
    if (!rows.length) throw fail("srv.sourceQuery.sendRows");
    if (rows.length > ceiling) throw fail("srv.sourceQuery.overLimit", { limit: ceiling });
    const vals = rows.map((r, i) => checkValues(msg("srv.sourceQuery.row", { n: i + 1 }), r, columns, true));
    const returning = tool.undo && kind !== "mysql" ? ` RETURNING ${keySelect(kind, key)}` : "";
    const keys = await inWriteTx(src, async (tx) => {
      const out: Record<string, unknown>[] = [];
      for (const v of vals) {
        const p = new Params(kind);
        const cols = Object.keys(v);
        const r = await tx.unsafe(`INSERT INTO ${T} (${cols.map((c) => qid(kind, c)).join(", ")}) VALUES (${cols.map((c) => p.add(v[c]!)).join(", ")})${returning}`, p.list);
        if (returning) out.push(keepRow([...r][0] ?? {}, key));
      }
      return out;
    });
    const said = msg("srv.sourceQuery.rowsAdded", { n: vals.length, table });
    return { changed: vals.length, text: arabic(said), said, truncated: false, ...(returning ? { undo: { op: "add", table, key, columns, rows: [], keys } } : {}) };
  }
  if (tool.op !== "edit" && tool.op !== "delete") throw fail("srv.sourceQuery.unknownTool");
  const where = checkValues(msg("srv.sourceQuery.whereWhat"), args.where, columns, true);
  const set = tool.op === "edit" ? checkValues(msg("srv.sourceQuery.setWhat"), args.set, columns, true) : {};
  const captured = await inWriteTx(src, async (tx) => {
    // Count (and lock) the matching rows first: over the ceiling, nothing is changed.
    const p = new Params(kind);
    const sel = `SELECT ${key.length ? keySelect(kind, key) + ", " : ""}* FROM ${T} WHERE ${whereSql(kind, p, where)} LIMIT ${ceiling + 1}${lock}`;
    const before = [...(await tx.unsafe(sel, p.list))] as Record<string, unknown>[];
    if (before.length > ceiling) throw new OverCeiling(keyed(msg("srv.sourceQuery.matchOver", { limit: ceiling })));
    if (!before.length) return { rows: [] as Record<string, Value>[], keys: [] as Record<string, unknown>[] };
    const kept = before.map((r) => keepRow(r, [...new Set([...key, ...(tool.op === "edit" ? Object.keys(set) : columns)])]));
    const q = new Params(kind);
    const stmt =
      tool.op === "edit"
        ? `UPDATE ${T} SET ${Object.keys(set)
            .map((c) => `${qid(kind, c)} = ${q.add(set[c]!)}`)
            .join(", ")} WHERE ${whereSql(kind, q, where)}`
        : `DELETE FROM ${T} WHERE ${whereSql(kind, q, where)}`;
    const r = await tx.unsafe(stmt, q.list);
    // Counted again in the same transaction: anything else means roll back.
    if (countOf(r) !== before.length) throw new OverCeiling(keyed(msg("srv.sourceQuery.countChanged", { got: countOf(r), want: before.length })));
    // Where the edited rows are now: their key, with any new key values from `set`.
    const keys = kept.map((row) => Object.fromEntries(key.map((k) => [k, k in set ? set[k] : row[k]])));
    return { rows: kept, keys };
  });
  const n = captured.rows.length;
  const said = n ? msg(tool.op === "edit" ? "srv.sourceQuery.rowsEdited" : "srv.sourceQuery.rowsDeleted", { n, table }) : msg("srv.sourceQuery.noMatch", { table });
  return {
    changed: n,
    text: arabic(said),
    said,
    truncated: false,
    ...(n && tool.undo ? { undo: { op: tool.op, table, key, columns: tool.op === "edit" ? Object.keys(set) : columns, rows: captured.rows, keys: captured.keys } } : {}),
  };
}

/** «تراجع» for a database write: puts the rows back as they were, in one transaction. */
export async function undoDbWrite(src: SourceSecret, u: DbUndo): Promise<number> {
  const kind = src.kind;
  const T = qid(kind, u.table, true);
  const keyWhere = (p: Params, k: Record<string, unknown>) => u.key.map((c) => (k[c] === null ? `${c === "rowid" && kind === "sqlite" ? "rowid" : qid(kind, c)} IS NULL` : `${c === "rowid" && kind === "sqlite" ? "rowid" : qid(kind, c)} = ${p.add(k[c] as Value)}`)).join(" AND ");
  const stale = () => fail("srv.sourceQuery.stale");
  return await inWriteTx(src, async (tx) => {
    let n = 0;
    if (u.op === "add") {
      for (const k of u.keys) {
        const p = new Params(kind);
        if (countOf(await tx.unsafe(`DELETE FROM ${T} WHERE ${keyWhere(p, k)}`, p.list)) !== 1) throw stale();
        n++;
      }
    } else if (u.op === "edit") {
      for (const [i, row] of u.rows.entries()) {
        const p = new Params(kind);
        const sets = u.columns.map((c) => `${qid(kind, c)} = ${p.add(row[c] as Value)}`).join(", ");
        if (countOf(await tx.unsafe(`UPDATE ${T} SET ${sets} WHERE ${keyWhere(p, u.keys[i]!)}`, p.list)) !== 1) throw stale();
        n++;
      }
    } else {
      for (const row of u.rows) {
        const p = new Params(kind);
        // SQLite's rowid goes back too, so the row returns where it was.
        const cols = [...new Set([...(u.key.includes("rowid") && kind === "sqlite" ? ["rowid"] : []), ...u.columns])].filter((c) => c in row);
        await tx.unsafe(`INSERT INTO ${T} (${cols.map((c) => (c === "rowid" && kind === "sqlite" ? "rowid" : qid(kind, c))).join(", ")}) VALUES (${cols.map((c) => p.add(row[c] as Value)).join(", ")})`, p.list);
        n++;
      }
    }
    return n;
  });
}

// ---------------------------------------------------------------- HTTP

/** The connector's own header, and the person's bearer on top (it replaces a shared Authorization). */
function authHeaders(src: SourceSecret): Record<string, string> {
  const out: Record<string, string> = src.headerName && src.headerValue ? { [src.headerName]: src.headerValue } : {};
  if (src.bearer) {
    for (const k of Object.keys(out)) if (k.toLowerCase() === "authorization") delete out[k];
    out.Authorization = `Bearer ${src.bearer}`;
  }
  return out;
}

function headers(src: SourceSecret): Record<string, string> {
  return { Accept: "application/json, text/plain;q=0.8, */*;q=0.5", ...authHeaders(src) };
}

async function readBody(res: Response): Promise<{ text: string; truncated: boolean }> {
  const body = await res.text();
  let text = body;
  if ((res.headers.get("content-type") ?? "").includes("json")) {
    try {
      text = JSON.stringify(JSON.parse(body), null, 1);
    } catch {}
  }
  return { text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT };
}

/** The full URL for a request under the source's base, or an error if it leaves it. */
export function httpTarget(src: Pick<SourceSecret, "url" | "paths">, path = "", params: Record<string, string> = {}): string {
  const base = new URL(src.url.endsWith("/") ? src.url : src.url + "/");
  const rel = String(path).replace(/^\/+/, "");
  if (/^[a-z]+:/i.test(rel) || rel.includes("..") || rel.includes("\\")) throw fail("srv.sourceQuery.pathNotAllowed");
  const url = new URL(rel, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw fail("srv.sourceQuery.pathOutside");
  const sub = "/" + url.pathname.slice(base.pathname.length);
  if (src.paths?.length && !src.paths.some((p) => sub.startsWith("/" + p.replace(/^\/+/, "")))) throw fail("srv.sourceQuery.allowedPaths", { paths: src.paths });
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(String(k), String(v));
  return url.toString();
}

const stringParams = (p: unknown): Record<string, string> => (p && typeof p === "object" && !Array.isArray(p) ? Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])) : {});

async function runHttp(src: SourceSecret, args: Record<string, unknown>): Promise<SourceAnswer> {
  const res = await fetch(httpTarget(src, String(args.path ?? ""), stringParams(args.params)), { method: "GET", headers: headers(src), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw fail("srv.sourceQuery.httpStatus", { status: String(res.status) });
  return await readBody(res);
}

const METHOD = { post: "POST", put: "PUT", patch: "PATCH", remove: "DELETE" } as const;

async function runHttpWrite(src: SourceSecret, tool: ConnectorTool, args: Record<string, unknown>): Promise<SourceAnswer> {
  const method = METHOD[tool.op as keyof typeof METHOD];
  if (!method) throw fail("srv.sourceQuery.unknownTool");
  // Only under this tool's prefix (and the base URL), whatever the model sends.
  const url = httpTarget({ url: src.url, paths: [tool.path ?? "/"] }, String(args.path ?? ""), stringParams(args.params));
  const body = args.body === undefined ? undefined : JSON.stringify(args.body);
  if (body && body.length > 200_000) throw fail("srv.sourceQuery.bodyTooLong");
  const res = await fetch(url, { method, headers: { ...headers(src), ...(body ? { "Content-Type": "application/json" } : {}) }, body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw fail("srv.sourceQuery.httpStatus", { status: String(res.status) });
  return { ...(await readBody(res)), changed: 1 };
}

async function runSearch(src: SourceSecret, query: string): Promise<SourceAnswer> {
  const q = query.trim().slice(0, 400);
  if (!q) throw fail("srv.sourceQuery.writeQuery");
  let url: string;
  if (src.url.includes("{q}")) url = src.url.replace("{q}", encodeURIComponent(q));
  else {
    const u = new URL(src.url);
    u.searchParams.set("q", q);
    if (!u.searchParams.has("format")) u.searchParams.set("format", "json");
    url = u.toString();
  }
  const res = await fetch(url, { headers: headers(src), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw fail("srv.sourceQuery.searchStatus", { status: String(res.status) });
  const data: any = await res.json().catch(() => null);
  const items: any[] = data?.results ?? data?.items ?? data?.hits ?? [];
  if (!Array.isArray(items)) return await readBody(res);
  const limit = Math.max(1, Math.min(src.rowLimit, 20));
  const rows = items.slice(0, limit).map((r) => ({ title: plain(r.title ?? r.name ?? ""), url: plain(r.url ?? r.link ?? ""), snippet: plain(r.content ?? r.snippet ?? r.description ?? "") }));
  return { columns: ["title", "url", "snippet"], rows, truncated: items.length > limit };
}

// ---------------------------------------------------------------- MCP (Streamable HTTP)

/** One JSON-RPC exchange; reads a JSON body or the first matching `data:` line of an SSE stream. */
async function rpc(src: SourceSecret, session: { id?: string }, method: string, params: unknown, id: number | null): Promise<any> {
  const res = await fetch(src.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      ...(session.id ? { "Mcp-Session-Id": session.id } : {}),
      ...authHeaders(src),
    },
    body: JSON.stringify(id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const sid = res.headers.get("mcp-session-id");
  if (sid) session.id = sid;
  if (id === null) return null;
  if (!res.ok) throw res.status === 401 || res.status === 403 ? fail("srv.sourceQuery.mcpDenied") : fail("srv.sourceQuery.mcpStatus", { status: String(res.status) });
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let reply: any = null;
  if (type.includes("event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try {
        const m = JSON.parse(line.slice(5).trim());
        if (m?.id === id) reply = m;
      } catch {}
    }
  } else reply = JSON.parse(text);
  if (!reply) throw fail("srv.sourceQuery.mcpUnclear");
  if (reply.error) throw fail("srv.sourceQuery.mcpError", { error: reply.error.message ? String(reply.error.message).slice(0, 200) : msg("srv.sourceQuery.error") });
  return reply.result;
}

async function mcpSession(src: SourceSecret) {
  const session: { id?: string } = {};
  await rpc(src, session, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "onespace", version: "1" } }, 1);
  await rpc(src, session, "notifications/initialized", {}, null).catch(() => {});
  return session;
}

async function toolsIn(src: SourceSecret, session: { id?: string }): Promise<McpToolDef[]> {
  const tools: McpToolDef[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await rpc(src, session, "tools/list", cursor ? { cursor } : {}, 2 + page);
    tools.push(...((r?.tools ?? []) as McpToolDef[]).filter((t) => t && typeof t.name === "string"));
    cursor = r?.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

export async function listMcpTools(src: SourceSecret): Promise<McpToolDef[]> {
  return await toolsIn(src, await mcpSession(src));
}

/** The server describes a pinned tool differently now (or dropped it): it is not called. */
export class ToolChanged extends Error {
  constructor() {
    super(keyed(msg("srv.sourceQuery.toolChanged")));
  }
}

async function runMcp(src: SourceSecret, tool: ConnectorTool, args: Record<string, unknown>): Promise<SourceAnswer> {
  const session = await mcpSession(src);
  // Pinned at «افحص»: the server must still describe it the same way (a tool from before pinning has no hash).
  if (tool.hash) {
    const now = (await toolsIn(src, session)).find((t) => t.name === tool.name);
    if (!now || mcpHash(now) !== tool.hash) throw new ToolChanged();
  }
  const r = await rpc(src, session, "tools/call", { name: tool.name, arguments: args ?? {} }, 90);
  const parts: string[] = [];
  for (const c of (r?.content ?? []) as any[]) {
    if (c?.type === "text") parts.push(String(c.text));
    else if (c?.type === "resource" && c.resource?.text) parts.push(String(c.resource.text));
    else if (c?.type) parts.push(`<${c.type}>`);
  }
  if (!parts.length && r?.structuredContent) parts.push(JSON.stringify(r.structuredContent, null, 1));
  const text = parts.join("\n\n");
  if (r?.isError) throw fail("srv.sourceQuery.mcpFailed", { text: text.slice(0, 300) });
  return { text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT };
}

/** Runs one call of a connector's tool. The caller has already decided it may run. */
export async function runTool(src: SourceSecret, tool: ConnectorTool, args: Record<string, unknown>): Promise<SourceAnswer> {
  if (src.kind === "mcp") return await runMcp(src, tool, args);
  switch (tool.op) {
    case "query":
      if (typeof args.sql !== "string" || !args.sql.trim()) throw fail("srv.sourceQuery.sendSql");
      return await runSql(src, args.sql);
    case "add":
    case "edit":
    case "delete":
      return await runDbWrite(src, tool, args);
    case "get":
      return await runHttp(src, args);
    case "post":
    case "put":
    case "patch":
    case "remove":
      return await runHttpWrite(src, tool, args);
    case "search":
      return await runSearch(src, String(args.query ?? ""));
  }
  throw fail("srv.sourceQuery.unknownTool");
}

// ---------------------------------------------------------------- «افحص»

/** Tables, their columns and their key, for a database. */
export async function describeTables(src: SourceSecret): Promise<TableInfo[]> {
  const sql =
    src.kind === "sqlite"
      ? "SELECT m.name AS t, p.name AS c, p.type AS ty, p.pk AS k FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid"
      : src.kind === "postgres"
        ? "SELECT c.table_schema || '.' || c.table_name AS t, c.column_name AS c, c.data_type AS ty, CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage u ON u.constraint_name = tc.constraint_name AND u.table_schema = tc.table_schema AND u.table_name = tc.table_name WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name AND u.column_name = c.column_name) THEN 1 ELSE 0 END AS k FROM information_schema.columns c WHERE c.table_schema NOT IN ('pg_catalog','information_schema') ORDER BY c.table_schema, c.table_name, c.ordinal_position"
        : "SELECT table_name AS t, column_name AS c, data_type AS ty, CASE WHEN column_key = 'PRI' THEN 1 ELSE 0 END AS k FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position";
  const db = new SQL(connectUrl(src.kind, src.url), { max: 1, idleTimeout: 5, connectionTimeout: 8 } as any);
  try {
    const rows = (await withTimeout(db.unsafe(sql))) as { t: string; c: string; ty: string; k: number }[];
    const tables = new Map<string, TableInfo & { types: string[] }>();
    for (const r of rows) {
      const t = tables.get(r.t) ?? { name: r.t, columns: [], key: [], types: [] };
      t.columns.push(r.c);
      t.types.push(String(r.ty).toLowerCase());
      if (Number(r.k) > 0) t.key.push(r.c);
      tables.set(r.t, t);
    }
    return [...tables.values()].slice(0, 60);
  } finally {
    db.close().catch(() => {});
  }
}

/** «افحص»: connects and describes what's there (tables and columns, or the first response). */
export async function describeSource(src: SourceSecret, tables?: (TableInfo & { types?: string[] })[]): Promise<string> {
  if (src.kind === "mcp") {
    const tools = await listMcpTools(src);
    return tools.map((t) => `${t.name}: ${(t.description ?? "").replace(/\s+/g, " ").slice(0, 300)}${t.inputSchema ? `\n  args: ${JSON.stringify((t.inputSchema as any)?.properties ?? {}).slice(0, 400)}` : ""}`).join("\n") || "لا أدوات";
  }
  if (src.kind === "http") {
    const r = await runHttp(src, { path: src.paths?.[0] ?? "" });
    return `GET ${src.paths?.length ? src.paths.join("، ") : "/"}\nمثال من الرد:\n${(r.text ?? "").slice(0, 1200)}`;
  }
  if (src.kind === "search") {
    await runSearch(src, "test");
    return "بحث نصي: أرسل query.";
  }
  const list = tables ?? (await describeTables(src));
  return list.map((t) => `${t.name}(${t.columns.slice(0, 40).map((c, i) => `${c} ${t.types?.[i] ?? ""}`.trim()).join(", ")})`).join("\n") || "لا جداول";
}
