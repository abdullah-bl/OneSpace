// The short directory an admin adds a connector from (plans/21 §5): general kinds only, no vendor
// entries, each pre-filling the form (kind, the usual header, limits, who it runs as). The address
// is always the admin's own; `example` is only a placeholder shape. Titles and hints are i18n keys
// (src/i18n), so the screen shows them in the reader's language.

import type { SourceKind } from "./sourceQuery";

export type DirectoryEntry = {
  id: string;
  kind: SourceKind;
  title: string; // i18n key
  detail: string; // i18n key
  icon: "database" | "globe" | "search" | "chip";
  /** What the form starts with. */
  prefill: { kind: SourceKind; headerName: string; rowLimit: number; writeLimit: number; runAs: "shared" | "person"; example: string; paths: string[] };
  /** Whether each person may sign in with their own account (OAuth). */
  personAllowed: boolean;
  /** An MCP server can advertise its sign-in details (MCP authorization). */
  discover: boolean;
};

export const DIRECTORY: DirectoryEntry[] = [
  { id: "postgres", kind: "postgres", title: "sources.kind.postgres", detail: "sources.kind.database", icon: "database", prefill: { kind: "postgres", headerName: "", rowLimit: 100, writeLimit: 20, runAs: "shared", example: "postgres://onespace:password@db.local:5432/hr", paths: [] }, personAllowed: false, discover: false },
  { id: "mysql", kind: "mysql", title: "sources.kind.mysql", detail: "sources.kind.database", icon: "database", prefill: { kind: "mysql", headerName: "", rowLimit: 100, writeLimit: 20, runAs: "shared", example: "mysql://onespace:password@db.local:3306/erp", paths: [] }, personAllowed: false, discover: false },
  { id: "sqlite", kind: "sqlite", title: "sources.kind.sqlite", detail: "sources.kind.sqliteDetail", icon: "database", prefill: { kind: "sqlite", headerName: "", rowLimit: 100, writeLimit: 20, runAs: "shared", example: "sqlite:///data/reports.db", paths: [] }, personAllowed: false, discover: false },
  { id: "rest", kind: "http", title: "sources.kind.http", detail: "sources.kind.httpDetail", icon: "globe", prefill: { kind: "http", headerName: "Authorization", rowLimit: 100, writeLimit: 20, runAs: "shared", example: "https://hr.internal/api/v1", paths: [] }, personAllowed: true, discover: false },
  { id: "search", kind: "search", title: "sources.kind.search", detail: "sources.kind.searchDetail", icon: "search", prefill: { kind: "search", headerName: "", rowLimit: 10, writeLimit: 20, runAs: "shared", example: "http://searx.local/search", paths: [] }, personAllowed: true, discover: false },
  { id: "mcp", kind: "mcp", title: "sources.kind.mcp", detail: "sources.kind.mcpDetail", icon: "chip", prefill: { kind: "mcp", headerName: "Authorization", rowLimit: 100, writeLimit: 20, runAs: "shared", example: "https://mcp.internal/mcp", paths: [] }, personAllowed: true, discover: true },
];
