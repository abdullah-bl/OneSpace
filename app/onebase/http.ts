import { httpRouter } from "onebase/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { requireUserId } from "./access";
import { registerDocumentRoutes } from "./documentsHttp";
import { registerPublicationRoutes } from "./publicationsHttp";

const http = httpRouter();

const SAFE_INLINE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|audio\/|video\/)/;

function contentDisposition(kind: "inline" | "attachment", name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const denied = () =>
  new Response("غير موجود أو لا تملك صلاحية الوصول إليه", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/**
 * GET /download?t=<one-time ticket>              (from files.requestDownload; works as a plain link)
 * GET /download?fileId=<id>[&v=<n>][&inline=1]   with Authorization: Bearer <session token>
 * Either way access is checked again here (assertCan read) and sensitive spaces are audited.
 */
http.route({
  path: "/download",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    let grant: { storageId: string; name: string; mime: string; size: number; inline: boolean } | null = null;
    try {
      const ticket = url.searchParams.get("t");
      if (ticket) {
        grant = await ctx.runMutation(internal.files.redeemTicket, { token: ticket });
      } else {
        const userId = await requireUserId(ctx);
        const fileId = url.searchParams.get("fileId") ?? "";
        const v = url.searchParams.get("v");
        grant = await ctx.runMutation(internal.files.authorizeDownload, {
          userId,
          fileId,
          version: v ? Number(v) : undefined,
          inline: url.searchParams.get("inline") === "1",
        });
      }
    } catch {
      grant = null;
    }
    if (!grant) return denied();
    const blob = await ctx.storage.get(grant.storageId as any);
    if (!blob) return denied();
    const inline = grant.inline && SAFE_INLINE.test(grant.mime);
    const type = inline && grant.mime.startsWith("text/") && !/charset=/i.test(grant.mime) ? `${grant.mime}; charset=utf-8` : grant.mime;
    return new Response(blob, {
      headers: {
        "Content-Type": inline ? type : "application/octet-stream",
        "Content-Length": String(blob.size),
        "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", grant.name),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
      },
    });
  }),
});

/**
 * plans/21 §3: a call from another system. POST /hooks/<triggerId> with the header
 * `X-Hook-Secret: <secret>` (the secret shown once when the trigger was made, or replaced; not
 * `Authorization`, which the server reads as a session). The body (up to 64 KB)
 * becomes the content of a task for the trigger's agent, as data. `X-Event-Id` (optional) names the
 * event, so a retried delivery fires once; without it the same body fires once.
 */
http.route({
  pathPrefix: "/hooks/",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    const id = new URL(request.url).pathname.slice("/hooks/".length).replace(/\/+$/, "");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return json({ ok: false, error: "not found" }, 404);
    const secret = (request.headers.get("x-hook-secret") ?? "").trim();
    if (!secret) return json({ ok: false, error: "unauthorized" }, 401);
    if (Number(request.headers.get("content-length") ?? 0) > 64 * 1024) return json({ ok: false, error: "too large" }, 413);
    const body = await request.text();
    if (body.length > 64 * 1024) return json({ ok: false, error: "too large" }, 413);
    const eventId = request.headers.get("x-event-id")?.trim() || undefined;
    let r: { status: number; error?: string; fired?: boolean };
    try {
      r = await ctx.runMutation(internal.triggers.incoming, { triggerId: id, secret, body, eventId });
    } catch (e) {
      console.error("hooks:", e instanceof Error ? e.message : String(e));
      return json({ ok: false, error: "failed" }, 500);
    }
    return r.status === 202 ? json({ ok: true, fired: !!r.fired }, 202) : json({ ok: false, error: r.error }, r.status);
  }),
});

/**
 * plans/21 §5: GET /connectors/callback?code=…&state=… — where a provider sends a person back after
 * «اربط حسابك». The browser carries no session here, so the code and state go on to the app
 * (#/connected/…), which finishes as the signed-in person (connectorAuth.finish): the sign-in must
 * be theirs, unexpired and unused. Nothing is exchanged or stored on this route.
 */
http.route({
  path: "/connectors/callback",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const q = new URL(request.url).searchParams;
    const state = q.get("state") ?? "";
    const code = q.get("code") ?? "";
    const ok = /^[A-Za-z0-9_-]{16,200}$/.test(state) && code.length > 0 && code.length <= 4000;
    const to = ok ? `/#/connected/${encodeURIComponent(state)}/${encodeURIComponent(code)}` : `/#/connected/error/${encodeURIComponent((q.get("error") ?? "invalid_request").replace(/[^\w.-]/g, "").slice(0, 60))}`;
    // No referrer: the code must not travel on to anything the app page loads.
    return new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  }),
});

// Phase 4: issued documents (/document) and public verification (/verify).
registerDocumentRoutes(http);
// plans/11: published pages, on the content origin only.
registerPublicationRoutes(http);

/**
 * POST /sandbox/bridge, X-Run-Token: <one-run token> (plans/21 §6; not Authorization, which is a session). Only sandbox-runner
 * calls it, carrying one call a made tool's script made (madeTools.ts decides and audits it). The
 * token names the run; it is refused once the run is over or past its time limit.
 */
http.route({
  path: "/sandbox/bridge",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    const token = (request.headers.get("x-run-token") ?? "").trim();
    if (token.length < 16 || token.length > 256) return reply({ status: "error", error: "انتهى هذا التشغيل" }, 401);
    const text = await request.text();
    if (text.length > 1024 * 1024) return reply({ status: "error", error: "الطلب أكبر من المسموح" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return reply({ status: "error", error: "طلب غير صالح" }, 400);
    }
    const tokenHash = new Bun.CryptoHasher("sha256").update(token).digest("hex");
    const r = await ctx.runAction(internal.madeTools.bridgeCall, { tokenHash, body });
    return reply(r, r.status === "error" && r.error === "انتهى هذا التشغيل" ? 401 : 200);
  }),
});

export default http;
