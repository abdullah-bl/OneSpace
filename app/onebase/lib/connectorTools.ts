// Connectors (plans/21 §5): every connector, whatever is behind it, is a list of tools in one shape.
//
// - An MCP server: its own tools, as the server lists them.
// - A database (postgres, mysql, sqlite): built-in tools OneSpace presents — one checked read-only
//   query, and per table «add rows», «edit rows», «delete rows» (structured requests, parameterised
//   statements; never free SQL for writes).
// - A REST system: GET (as before) plus POST/PUT/PATCH/DELETE per allowed path prefix.
// - A search engine: one search tool, read only.
//
// Each tool has a group (reads / changes / deletes) and a permission the admin sets: allow, ask,
// block. The list is pinned at «افحص» with a hash of each tool's definition; a tool the server adds
// or changes later is blocked until the admin looks at it (`review`).
//
// Pure functions only: no database, no network. Used by dataSources.ts (queries, mutations,
// actions), lib/sourceQuery.ts and tools/connect.ts.

import { createHash } from "node:crypto";
import type { SourceKind } from "./sourceQuery";

export type Group = "read" | "change" | "delete";
export type Permission = "allow" | "ask" | "block";
export type BuiltinOp = "query" | "add" | "edit" | "delete" | "get" | "post" | "put" | "patch" | "remove" | "search";

export type ConnectorTool = {
  /** What the model sends as `tool`. Unique within a connector. */
  name: string;
  /** For the admin (Arabic for built-ins; the server's name for MCP). */
  title: string;
  /** For the model and the admin. */
  description: string;
  inputSchema?: unknown;
  group: Group;
  permission: Permission;
  /** Of the definition pinned at the last «افحص». "" = from before connectors (not pinned yet). */
  hash: string;
  /** «افحص» found it new or changed since the last check: blocked until the admin saves it. */
  review?: "new" | "changed";
  /** OneSpace can take it back with «تراجع» (database writes with a key). */
  undo: boolean;
  /** Built-in tools only: what OneSpace runs for it. */
  op?: BuiltinOp;
  table?: string;
  columns?: string[];
  key?: string[];
  path?: string;
};

export const GROUP_LABEL: Record<Group, string> = { read: "قراءة", change: "تغيير", delete: "حذف" };
export const PERMISSION_LABEL: Record<Permission, string> = { allow: "مسموح دائماً", ask: "يحتاج موافقة", block: "محظور" };
/** A new connector's tools, by group, at its first «افحص». */
export const DEFAULT_PERMISSION: Record<Group, Permission> = { read: "allow", change: "ask", delete: "ask" };

/** The permission that holds now: a tool waiting for the admin's review is blocked whatever it says. */
export function effectivePermission(t: Pick<ConnectorTool, "permission" | "review">): Permission {
  return t.review ? "block" : t.permission;
}

/** Stable JSON (sorted keys), so the same definition always hashes the same. */
function stable(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  return `{${Object.keys(v as object)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

export function hashOf(def: unknown): string {
  return createHash("sha256").update(stable(def)).digest("hex").slice(0, 32);
}

// ---------------------------------------------------------------- MCP

export type McpToolDef = { name: string; description?: string; inputSchema?: unknown; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } & Record<string, unknown> };

/** A change to any of these makes it a different tool: its name, description, arguments and hints. */
export function mcpHash(t: McpToolDef): string {
  return hashOf({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema ?? null, annotations: t.annotations ?? null });
}

/** The group the server's hints suggest; without hints, "change" (the admin decides). */
export function mcpGroup(t: McpToolDef): Group {
  if (t.annotations?.readOnlyHint === true) return "read";
  if (t.annotations?.destructiveHint === true) return "delete";
  return "change";
}

export function fromMcp(t: McpToolDef): Omit<ConnectorTool, "permission"> {
  return { name: t.name, title: t.name, description: (t.description ?? "").slice(0, 1000), inputSchema: t.inputSchema, group: mcpGroup(t), hash: mcpHash(t), undo: false };
}

// ---------------------------------------------------------------- built-in tools

export type TableInfo = { name: string; columns: string[]; key: string[]; types?: string[] };

const isDb = (k: SourceKind) => k === "postgres" || k === "mysql" || k === "sqlite";

const valuesSchema = (columns: string[]) => ({ type: "object", properties: Object.fromEntries(columns.map((c) => [c, { type: ["string", "number", "boolean", "null"] }])), additionalProperties: false });

/** The built-in tools of a database, REST system or search engine. `tables` from «افحص» (databases). */
export function builtinTools(kind: SourceKind, o: { tables?: TableInfo[]; paths?: string[] }): Omit<ConnectorTool, "permission">[] {
  const out: Omit<ConnectorTool, "permission">[] = [];
  const add = (t: Omit<ConnectorTool, "permission" | "hash">) => out.push({ ...t, hash: hashOf({ op: t.op, table: t.table ?? null, columns: t.columns ?? null, key: t.key ?? null, path: t.path ?? null }) });
  if (kind === "search") {
    add({ name: "search", title: "بحث", description: "Search. Arguments: {query}.", group: "read", undo: false, op: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } });
    return out;
  }
  if (kind === "http") {
    add({ name: "get", title: "قراءة (GET)", description: "GET under the base URL and the allowed paths. Arguments: {path, params}.", group: "read", undo: false, op: "get", inputSchema: { type: "object", properties: { path: { type: "string" }, params: { type: "object" } } } });
    const prefixes = o.paths?.length ? o.paths.map((p) => "/" + p.trim().replace(/^\/+/, "")) : ["/"];
    for (const p of prefixes) {
      const schema = { type: "object", properties: { path: { type: "string", description: `under ${p}` }, params: { type: "object" }, body: { type: "object" } }, required: ["path"] };
      add({ name: `post:${p}`, title: `إضافة (POST) تحت ${p}`, description: `POST a JSON body to a path under ${p}. Arguments: {path, params, body}.`, group: "change", undo: false, op: "post", path: p, inputSchema: schema });
      add({ name: `put:${p}`, title: `استبدال (PUT) تحت ${p}`, description: `PUT a JSON body to a path under ${p}. Arguments: {path, params, body}.`, group: "change", undo: false, op: "put", path: p, inputSchema: schema });
      add({ name: `patch:${p}`, title: `تعديل (PATCH) تحت ${p}`, description: `PATCH a JSON body to a path under ${p}. Arguments: {path, params, body}.`, group: "change", undo: false, op: "patch", path: p, inputSchema: schema });
      add({ name: `delete:${p}`, title: `حذف (DELETE) تحت ${p}`, description: `DELETE a path under ${p}. Arguments: {path, params}.`, group: "delete", undo: false, op: "remove", path: p, inputSchema: schema });
    }
    return out;
  }
  if (!isDb(kind)) return out;
  add({ name: "query", title: "قراءة (استعلام SELECT)", description: "One read-only SELECT statement. Arguments: {sql}.", group: "read", undo: false, op: "query", inputSchema: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] } });
  for (const t of o.tables ?? []) {
    // Undo needs a way back to the same rows: the table's key (SQLite always has rowid).
    const key = t.key.length ? t.key : kind === "sqlite" ? ["rowid"] : [];
    const where = { ...valuesSchema(t.columns), description: "column = value conditions, all must hold" };
    add({ name: `add_rows:${t.name}`, title: `إضافة صفوف إلى ${t.name}`, description: `Insert rows into ${t.name}. Arguments: {rows: [{column: value}]}. Columns: ${t.columns.join(", ")}.`, group: "change", undo: key.length > 0 && kind !== "mysql", op: "add", table: t.name, columns: t.columns, key, inputSchema: { type: "object", properties: { rows: { type: "array", items: valuesSchema(t.columns) } }, required: ["rows"] } });
    add({ name: `edit_rows:${t.name}`, title: `تعديل صفوف في ${t.name}`, description: `Update rows of ${t.name} that match every condition. Arguments: {set: {column: value}, where: {column: value}}. Columns: ${t.columns.join(", ")}.`, group: "change", undo: key.length > 0, op: "edit", table: t.name, columns: t.columns, key, inputSchema: { type: "object", properties: { set: valuesSchema(t.columns), where }, required: ["set", "where"] } });
    add({ name: `delete_rows:${t.name}`, title: `حذف صفوف من ${t.name}`, description: `Delete rows of ${t.name} that match every condition. Arguments: {where: {column: value}}. Columns: ${t.columns.join(", ")}.`, group: "delete", undo: true, op: "delete", table: t.name, columns: t.columns, key, inputSchema: { type: "object", properties: { where }, required: ["where"] } });
  }
  return out;
}

/**
 * The tools of a connector from before connectors (or a new one never checked): only what reads,
 * allowed, as it always was. Databases: the query; REST: GET; search; MCP: the tools the admin had
 * listed (they were meant to read). Nothing else exists until «افحص» and the admin enable writes.
 */
export function baselineTools(kind: SourceKind, legacyMcpTools: string[] = []): ConnectorTool[] {
  if (kind === "mcp") return legacyMcpTools.map((name) => ({ name, title: name, description: "", group: "read", permission: "allow", hash: "", undo: false }));
  return builtinTools(kind, {})
    .filter((t) => t.group === "read")
    .map((t) => ({ ...t, permission: "allow" as const }));
}

/**
 * «افحص»: the tools found now, against the pinned list. A tool already pinned with the same hash
 * keeps the admin's choices. A changed one, or a new one after the first check, is blocked for review.
 * At the first check of a new connector, tools take the defaults by group. A tool from before
 * connectors keeps its permission (it was allowed to read); the rest of an old connector is new.
 */
export function pinTools(found: Omit<ConnectorTool, "permission">[], previous: ConnectorTool[], o: { firstCheck: boolean; legacy: boolean }): { tools: ConnectorTool[]; added: string[]; changed: string[]; gone: string[] } {
  const prev = new Map(previous.map((t) => [t.name, t]));
  const added: string[] = [];
  const changed: string[] = [];
  const tools = found.slice(0, 300).map((t): ConnectorTool => {
    const old = prev.get(t.name);
    if (old && (old.hash === t.hash || (old.hash === "" && (o.legacy || o.firstCheck)))) {
      // Same definition (or one from before pinning that the admin had allowed): keep their choices.
      return { ...t, group: old.group, permission: old.permission, ...(old.review ? { review: old.review } : {}) };
    }
    if (old) {
      changed.push(t.name);
      return { ...t, group: old.group, permission: "block", review: "changed" };
    }
    if (o.firstCheck && !o.legacy) return { ...t, permission: DEFAULT_PERMISSION[t.group] };
    added.push(t.name);
    return { ...t, permission: "block", review: "new" };
  });
  const gone = previous.filter((t) => !found.some((x) => x.name === t.name)).map((t) => t.name);
  return { tools, added, changed, gone };
}

/** How the model is told to call a tool (no secrets). */
export function toolLine(t: ConnectorTool): string {
  const p = effectivePermission(t);
  const how = p === "ask" ? "يحتاج موافقة الموظف بزر «نفّذ»" : t.group === "read" ? "قراءة" : "يُنفَّذ مباشرة";
  return `${t.name} (${GROUP_LABEL[t.group]}، ${how})${t.description ? `: ${t.description.replace(/\s+/g, " ").slice(0, 300)}` : ""}`;
}
