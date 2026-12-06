// Client for the use-case spaces (scripts/use-cases): signs in as a demo account from
// .demo-users.md and calls the public API as the web client does, so permissions and the audit log
// apply. ONESPACE_URL defaults to the local trial server on :8090.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export const URL_ = process.env.ONESPACE_URL ?? "http://127.0.0.1:8090";
const CREDS = join(import.meta.dir, "..", "..", ".demo-users.md");
export const STATE = join(import.meta.dir, ".state.json");
export const CONTENT = join(import.meta.dir, "content");

export const state = (): Record<string, any> => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {});
export const saveState = (patch: Record<string, any>) => writeFileSync(STATE, JSON.stringify({ ...state(), ...patch }, null, 2), { mode: 0o600 });

function password(email: string): string {
  for (const line of readFileSync(CREDS, "utf8").split("\n")) {
    const m = line.match(/\|\s*([\w.+-]+@[\w.-]+)\s*\|\s*`([^`]+)`/);
    if (m && m[1] === email) return m[2]!;
  }
  throw new Error(`no password for ${email} in .demo-users.md`);
}

export async function rawCall(kind: "query" | "mutation" | "action", path: string, args: any, token?: string) {
  const res = await fetch(`${URL_}/api/${kind}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ path, args }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (body.status !== "success") throw new Error(`${path}: ${body.errorMessage ?? body.error ?? res.status}`);
  return body.value;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Answer = { text: string; citations: any[]; toolRuns: any[]; proposals: any[]; steps: any[]; ms: number | null; error?: string };

export class Client {
  constructor(public email: string, public token: string, public userId: string) {}
  q = (path: string, args: any = {}) => rawCall("query", path, args, this.token);
  m = (path: string, args: any = {}) => rawCall("mutation", path, args, this.token);
  a = (path: string, args: any = {}) => rawCall("action", path, args, this.token);

  async upload(spaceId: string, path: string, name = basename(path)): Promise<string> {
    const uploadUrl: string = await this.m("files:generateUploadUrl");
    const res = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": mimeOf(name) }, body: readFileSync(path) });
    const body: any = await res.json();
    if (!body.storageId) throw new Error(`upload ${name}: ${JSON.stringify(body)}`);
    return await this.m("files:create", { storageId: body.storageId, name, spaceId });
  }

  async waitIngest(spaceId: string, timeoutMs = 10 * 60_000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const files: any[] = await this.q("ingest:statuses", { spaceId });
      const pending = files.filter((f) => f.state !== "ready" && f.state !== "failed");
      if (!pending.length) return files;
      if (Date.now() > end) throw new Error(`ingest timeout: ${pending.map((f) => f.name).join(", ")}`);
      await sleep(2000);
    }
  }

  async newChat(spaceId?: string): Promise<string> {
    const r = await this.m("chat:createThread", spaceId ? { spaceId } : {});
    return typeof r === "string" ? r : (r.threadId ?? r._id);
  }

  /** Waits for the turn running in a thread to end and returns the newest assistant message. */
  async settle(threadId: string, seen = new Set<string>(), timeoutMs = 8 * 60_000): Promise<Answer> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      await sleep(2500);
      const r: any = await this.q("chat:messages", { threadId });
      const msgs: any[] = r.messages ?? r;
      const turn = r.turn;
      if (turn?.state === "failed") return { text: "", citations: [], toolRuns: [], proposals: [], steps: turn.steps ?? [], ms: null, error: turn.error ?? "failed" };
      if (!turn || turn.state === "done") {
        const fresh = msgs.filter((m) => !seen.has(m.id) && m.role === "assistant");
        const last = fresh[fresh.length - 1];
        if (last) return { text: last.text, citations: last.citations ?? [], toolRuns: last.toolRuns ?? [], proposals: fresh.flatMap((m) => m.proposals ?? []), steps: last.steps ?? turn?.steps ?? [], ms: last.ms ?? null };
      }
      if (Date.now() > end) return { text: "", citations: [], toolRuns: [], proposals: [], steps: [], ms: null, error: "timeout" };
    }
  }

  async ask(threadId: string, text: string, opts: { mentions?: any[]; timeoutMs?: number } = {}): Promise<Answer> {
    const before: any = await this.q("chat:messages", { threadId });
    const seen = new Set<string>((before.messages ?? before).map((m: any) => m.id));
    await this.m("chat:send", { threadId, text, ...(opts.mentions ? { mentions: opts.mentions } : {}), to: "assistant" });
    return await this.settle(threadId, seen, opts.timeoutMs);
  }

  confirm = (proposalId: string) => this.a("chat:confirmProposal", { proposalId });
}

export async function login(email: string): Promise<Client> {
  const res = await fetch(`${URL_}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "password", params: { flow: "signIn", email, password: password(email) } }),
  });
  const body: any = await res.json();
  if (!body.token) throw new Error(`signIn ${email}: ${res.status}`);
  return new Client(email, body.token, body.userId);
}

export const ADMIN = "admin@onespace.test";
export const MANAGER = "manager@onespace.test";
export const EMPLOYEE = "employee@onespace.test";

export function mimeOf(name: string) {
  const ext = name.toLowerCase().split(".").pop()!;
  return (
    ({
      pdf: "application/pdf",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      csv: "text/csv",
      txt: "text/plain",
      md: "text/markdown",
      json: "application/json",
    } as Record<string, string>)[ext] ?? "application/octet-stream"
  );
}
