// Apps (plans/13): an output of kind "app" whose version is JSON { files, data }. Pure helpers, shared
// by the server (apps.ts, publicationsHttp.ts) and tests:
//   - checking an app's files and grants;
//   - bundling index.html (+ its local .js/.css) into ONE document with our bootstrap first, and the
//     CSP that lets exactly those scripts run (by hash) and talk only to the page's own API;
//   - grants in words, for the publish card.
// `server/…` files are private: nothing here ever puts them into a page.

import { keyed, msg, type Msg, type MsgValue } from "./say";

export type WriteMode = "none" | "page" | "handler";
export type ReadMode = "none" | "own" | "aggregate" | "viewer";
/** A grant as stored: the list, the modes, and column KEYS (renaming a column keeps them). */
export type Grant = { listId: string; write: WriteMode; read: ReadMode; columns?: string[]; sender?: string };
/**
 * plans/21 §7: what the page may do beyond its lists, declared per version, shown on the publish card
 * and pinned with the publication. Each call is still checked as the viewer (pageLive.ts):
 *   ask      the model, as the viewer, counted against their level ("anyone": also visitors who are
 *            not signed in, on a public page, if the admin allows it);
 *   connect  these connectors (ids), as the viewer, with the connector's own permissions;
 *   store    a small key/value store private to each viewer;
 *   upload   files into the page's space, for viewers who may write there.
 */
export type Uses = { ask?: "signedIn" | "anyone"; connect?: string[]; store?: boolean; upload?: boolean };
export type AppContent = { files: Record<string, string>; data: Record<string, Grant>; uses?: Uses };

export const APP_LIMITS = { files: 40, totalChars: 500 * 1024, aliases: 5, handlerRows: 20 };
const PATH_RE = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_\-./]{1,120}$/;
export const ALIAS_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
export const HANDLER_RE = /^server\/([A-Za-z][A-Za-z0-9_]{0,39})\.py$/;

export class AppError extends Error {}

export const isPrivate = (path: string) => path.startsWith("server/");

export function emptyApp(): AppContent {
  return { files: {}, data: {} };
}

export function parseApp(content: string): AppContent {
  try {
    const j = JSON.parse(content);
    const uses = cleanUses(j?.uses);
    return { files: j && typeof j.files === "object" ? j.files : {}, data: j && typeof j.data === "object" && j.data ? j.data : {}, ...(uses ? { uses } : {}) };
  } catch {
    return emptyApp();
  }
}

/** The declaration as stored: only known fields, nothing when it declares nothing. */
export function cleanUses(u: unknown): Uses | undefined {
  if (!u || typeof u !== "object") return undefined;
  const x = u as Record<string, unknown>;
  const out: Uses = {};
  if (x.ask === "anyone" || x.ask === "signedIn") out.ask = x.ask;
  else if (x.ask === true) out.ask = "signedIn";
  if (Array.isArray(x.connect)) {
    const ids = [...new Set(x.connect.map(String).filter(Boolean))].slice(0, 10);
    if (ids.length) out.connect = ids;
  }
  if (x.store === true) out.store = true;
  if (x.upload === true) out.upload = true;
  return Object.keys(out).length ? out : undefined;
}

export function cleanPath(p: string): string {
  const s = String(p ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!PATH_RE.test(s) || s.endsWith("/")) throw new AppError(`مسار غير صالح: «${p}» (حروف إنجليزية وأرقام و _ . / - فقط، بلا ..)`);
  if (isPrivate(s) && s.split("/").length !== 2) throw new AppError(`ملفات الخادم في server/ مباشرة بلا مجلدات فرعية: «${p}»`);
  return s;
}

/** The files after a write: new and changed ones set, `null` deletes. Checked against the limits. */
export function applyFiles(current: Record<string, string>, changes: Record<string, string | null>): Record<string, string> {
  const out = { ...current };
  for (const [raw, content] of Object.entries(changes ?? {})) {
    const p = cleanPath(raw);
    if (content === null) delete out[p];
    else if (typeof content !== "string") throw new AppError(`محتوى «${p}» يجب أن يكون نصاً`);
    else out[p] = content.replace(/\u0000/g, "");
  }
  const names = Object.keys(out);
  if (names.length > APP_LIMITS.files) throw new AppError(`الحد ${APP_LIMITS.files} ملفاً للتطبيق`);
  const total = names.reduce((n, k) => n + k.length + out[k]!.length, 0);
  if (total > APP_LIMITS.totalChars) throw new AppError("ملفات التطبيق أكبر من 500 ك.ب");
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

export function serializeApp(app: AppContent): string {
  const uses = cleanUses(app.uses);
  return JSON.stringify({ files: app.files, data: app.data, ...(uses ? { uses } : {}) });
}

export function handlersOf(files: Record<string, string>): string[] {
  return Object.keys(files).map((p) => p.match(HANDLER_RE)?.[1]).filter((x): x is string => !!x);
}

type Rec = Map<string, string>;
const PAIR_RE = /["']?([A-Za-z_\u0600-\u06FF][\w\u0600-\u06FF]*)["']?\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[[^\[\]]*\]|-?[\w.]+)/g;
const normVal = (v: string) => v.replace(/^["']|["']$/g, "").replace(/["'\s]/g, "").replace(/\b(True|False)\b/g, (m) => m.toLowerCase());

/** Flat record literals ({ key: value, … }, 2+ pairs) in a file: Python dicts, JS objects, JSON. */
function records(text: string): Rec[] {
  const out: Rec[] = [];
  for (const m of text.matchAll(/\{[^{}]{3,2000}\}/g)) {
    const rec: Rec = new Map();
    for (const p of m[0].matchAll(PAIR_RE)) rec.set(p[1]!.toLowerCase(), normVal(p[2]!));
    if (rec.size >= 2) out.push(rec);
  }
  return out;
}

/** Fields that name or show a record rather than decide anything about it. */
const SHOWN_KEYS = /^(id|key|name|title|label|text|type|slug|stem|question|q|prompt|options|choices|o|description|desc|image|icon|category|section|hint)$/i;
/** A short value (a number, flag or token), the shape of an answer, a price or a rule; long text and lists are what pages show. */
const decisive = (k: string, v: string) => !SHOWN_KEYS.test(k) && !v.startsWith("[") && v.length <= 40;

/**
 * Data of server/ files copied into public files: records whose fields (2+) all reappear, with the same
 * values, in a record of a public file, and that carry a short value field besides what a page shows
 * (ids, texts, options) — the shape of a copied answer, internal price or rule. The page is readable
 * in full, so that leaks it. Returns one line per pair of files.
 */
export function serverDataCopies(files: Record<string, string>): string[] {
  const pub = Object.entries(files).filter(([p]) => !isPrivate(p) && /\.(js|json|html|mjs)$/.test(p)).map(([p, c]) => [p, records(c)] as const);
  const out: string[] = [];
  for (const [sp, sc] of Object.entries(files)) {
    if (!isPrivate(sp)) continue;
    const srv = records(sc);
    if (!srv.length) continue;
    for (const [pp, recs] of pub) {
      const keys = new Set<string>();
      const suspect = new Set<string>();
      let n = 0;
      for (const r of srv) {
        const hit = recs.find((q) => [...r].every(([k, v]) => q.get(k) === v));
        if (hit) {
          n++;
          for (const [k, v] of r) {
            keys.add(k);
            if (decisive(k, v)) suspect.add(k);
          }
        }
      }
      if (n >= 1 && suspect.size)
        out.push(`«${pp}» فيه نسخة من بيانات «${sp}» (${n} سجلاً بالحقول: ${[...keys].join("، ")}؛ منها ${[...suspect].map((k) => `«${k}»`).join("، ")}). الصفحة يقرؤها الزائر كاملة: إن كان حقل منها يحدد النتيجة أو يجب أن يبقى سراً (الإجابة الصحيحة، السعر الداخلي، القاعدة) فاحذفه من الصفحة وأبقِ ما يُعرض فقط؛ الخادم وحده يعرفه.`);
    }
  }
  return out;
}

/** Problems a test or the tool reports (not errors: the model fixes them). */
export function appWarnings(app: AppContent): string[] {
  const out: string[] = [];
  if (!app.files["index.html"]) out.push("لا يوجد index.html (مدخل التطبيق).");
  for (const [p, c] of Object.entries(app.files)) {
    if (isPrivate(p)) continue;
    // Answers, keys, prices: anything the visitor must not see belongs in server/.
    if (/\.(js|json|html)$/.test(p) && /["']?(correct(_?answer)?|answer_?key|solution|is_?correct|الإجابة_?الصحيحة)["']?\s*[:=]/i.test(c))
      out.push(`«${p}» يبدو أنه يحوي إجابات أو مفتاحاً يراه الزائر. انقل ما يجب أن يبقى سراً إلى server/ (ملف بيانات يقرؤه المعالج).`);
    if (/\son[a-z]+\s*=\s*["']/i.test(c) && /\.html$/.test(p)) out.push(`«${p}» فيه معالجات أحداث داخل الوسوم (onclick=…) وهي لا تعمل في الصفحة المنشورة: استخدم addEventListener في السكربت.`);
    if (/\bfetch\s*\(/.test(c) && /\.(js|html)$/.test(p)) out.push(`«${p}» يستخدم fetch: الصفحة لا تتصل إلا بواجهتها، فاستخدم onespace.file/json للملفات و onespace.call/append/mine/stats للبيانات.`);
    if (/\b(localStorage|sessionStorage|document\.cookie)\b/.test(c)) out.push(`«${p}» يستخدم localStorage/cookies: غير متاحة في الصفحة المعزولة؛ احفظ في الذاكرة أو عبر onespace.`);
  }
  out.push(...serverDataCopies(app.files));
  for (const h of handlersOf(app.files)) if (!/^def\s+handle\s*\(/m.test(app.files[`server/${h}.py`]!)) out.push(`server/${h}.py يحتاج دالة def handle(request):`);
  return out;
}

// ---------------------------------------------------------------- the page bundle

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const sha256b64 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("base64");

/** Text safe inside <script>…</script>: no closing tag, no comment opener. */
const scriptSafe = (s: string) => s.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");

function localRef(ref: string): string | null {
  const r = ref.trim().replace(/^\.\//, "").split(/[?#]/)[0]!;
  if (!r || /^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith("//") || r.startsWith("/")) return null;
  return r;
}

function attr(attrs: string, name: string): string | null {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

export type PageConfig = {
  /**
   * Direct (a test link): the page itself calls `api` with `token`. Hosted (a published page): no
   * token at all in the page; every call goes to the host frame around it (hostPage), which holds the
   * token, asks the viewer where a call needs their yes, and shows when the data was last read.
   */
  api?: string;
  token?: string;
  visitor: { signedIn: boolean; name: string | null };
  lists: Record<string, { write: WriteMode; read: ReadMode; columns: { name: string; type: string; options?: string[] }[] }>;
  /** What the page declared beyond lists (plans/21 §7); the page's code reads it as onespace.can. */
  can?: { ask: boolean; connect: { id: string; name: string }[]; store: boolean; upload: boolean };
  test?: boolean;
};

/** The largest file onespace.upload sends (the host and the API refuse more). */
export const UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

/** The bootstrap: `onespace` for the app's code. Its text varies per page (token, visitor), so it is hashed per response. */
export function bootstrapScript(files: Record<string, string>, cfg: PageConfig): string {
  const pub: Record<string, string> = {};
  for (const [p, c] of Object.entries(files)) if (!isPrivate(p) && p !== "index.html" && !/\.(js|css)$/.test(p)) pub[p] = c;
  const can = cfg.can ?? { ask: false, connect: [], store: false, upload: false };
  const C = JSON.stringify({ ...(cfg.token ? { api: cfg.api, t: cfg.token } : {}), visitor: cfg.visitor, lists: cfg.lists, can, files: pub, test: !!cfg.test, max: UPLOAD_MAX_BYTES })
    .replace(/</g, "\\u003c")
    .replace(/[\u2028\u2029]/g, " ");
  return `(function(){var C=${C};var P={},N=0,R=[];
function direct(op,b){b.t=C.t;b.op=op;return fetch(C.api,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(b)}).then(function(r){return r.json().catch(function(){return{ok:false,error:"HTTP "+r.status};});}).then(function(j){if(!j||!j.ok)throw new Error((j&&j.error)||"تعذّر الطلب");return j.value;});}
function hosted(op,b){return new Promise(function(res,rej){var id=++N;P[id]={res:res,rej:rej};parent.postMessage({os:1,id:id,op:op,body:b},"*");});}
window.addEventListener("message",function(e){if(C.t||e.source!==parent)return;var m=e.data;if(!m||m.os!==1)return;
if(m.type==="refresh"){if(!R.length){location.reload();return;}R.forEach(function(f){try{f();}catch(x){}});return;}
var p=P[m.id];if(!p)return;delete P[m.id];if(m.ok)p.res(m.value);else p.rej(new Error(m.error||"تعذّر الطلب"));});
function req(op,b){b=b||{};return C.t?direct(op,b):hosted(op,b);}
function readFile(f){return new Promise(function(res,rej){if(!f||typeof f.size!=="number")return rej(new Error("onespace.upload: أرسل ملفاً"));if(f.size>C.max)return rej(new Error("الملف أكبر من "+Math.round(C.max/1048576)+" م.ب"));var r=new FileReader();r.onload=function(){var s=String(r.result);res({name:String(f.name||"ملف"),mime:String(f.type||"application/octet-stream"),b64:s.slice(s.indexOf(",")+1)});};r.onerror=function(){rej(new Error("تعذّرت قراءة الملف"));};r.readAsDataURL(f);});}
window.onespace={visitor:C.visitor,lists:C.lists,can:C.can,test:C.test,
file:function(p){if(!Object.prototype.hasOwnProperty.call(C.files,p))throw new Error("onespace.file: لا يوجد ملف "+p);return C.files[p];},
json:function(p){return JSON.parse(this.file(p));},
call:function(h,payload){return req("call",{handler:h,payload:payload===undefined?null:payload});},
append:function(l,row){return req("append",{list:l,row:row||{}});},
mine:function(l){return req("mine",{list:l});},
stats:function(l){return req("stats",{list:l});},
rows:function(l){return req("rows",{list:l});},
ask:function(prompt,o){o=o||{};return req("ask",{prompt:String(prompt==null?"":prompt),files:(o.files||[]).map(function(x){return x&&x.id?x.id:String(x);}),search:!!o.search}).then(function(v){return v.text;});},
connect:function(c,tool,args){return req("connect",{connector:String(c),tool:String(tool),args:args||{}});},
store:{get:function(k){return req("store_get",{key:String(k)});},set:function(k,v){return req("store_set",{key:String(k),value:v===undefined?null:v});}},
upload:function(f){return readFile(f).then(function(x){return req("upload",x);});},
onRefresh:function(f){if(typeof f==="function")R.push(f);}};})();`;
}

/**
 * index.html as one document: <meta> removed (meta refresh would navigate), local stylesheets and
 * scripts inlined, local SVG images as data: URLs, our meta and bootstrap first, a small footer.
 * Returns the HTML and the CSP whose script-src lists the hash of every inline script in it.
 */
export function bundlePage(files: Record<string, string>, cfg: PageConfig, opts: { title: string; footer: string; origin: string }) {
  const { html, hashes } = bundleDocument(files, cfg, opts);
  const csp = [
    "default-src 'none'",
    `script-src ${[...hashes].join(" ") || "'none'"}`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    `connect-src ${cfg.api}`,
    "media-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "sandbox allow-scripts allow-forms",
  ].join("; ");
  return { html, csp };
}

function bundleDocument(files: Record<string, string>, cfg: PageConfig, opts: { title: string; footer: string | null }) {
  let html = files["index.html"] ?? "<p>لا يوجد index.html.</p>";
  html = html.replace(/<meta\b[^>]*>/gi, "").replace(/<base\b[^>]*>/gi, "");
  html = html.replace(/<link\b([^>]*)>/gi, (whole, attrs: string) => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(attrs)) return /\brel\s*=\s*["']?(icon|preload|prefetch|manifest)/i.test(attrs) ? "" : whole;
    const ref = localRef(attr(attrs, "href") ?? "");
    const css = ref && !isPrivate(ref) ? files[ref] : undefined;
    return css !== undefined ? `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>` : whole;
  });
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (whole, attrs: string, body: string) => {
    const src = attr(attrs, "src");
    if (src === null) return whole;
    const ref = localRef(src);
    const js = ref && !isPrivate(ref) ? files[ref] : undefined;
    if (js === undefined) return whole; // an outside script: the CSP blocks it, and the test reports it
    const rest = attrs.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, "").replace(/\b(defer|async)\b/gi, "");
    // A deferred script ran after parsing; inline it at the end of <body> to keep that order.
    const deferred = /\bdefer\b/i.test(attrs) && !/type\s*=\s*["']?module/i.test(attrs);
    const tag = `<script${rest}>${scriptSafe(js)}</script>`;
    return deferred ? `<!--os-defer-->${tag.replace(/^<script/, "<script data-os-defer")}` : tag;
  });
  // Move deferred scripts to the end of the body.
  const deferred: string[] = [];
  html = html.replace(/<!--os-defer--><script data-os-defer([\s\S]*?<\/script>)/g, (_w, rest: string) => {
    deferred.push(`<script${rest}`);
    return "";
  });
  html = html.replace(/<img\b([^>]*)>/gi, (whole, attrs: string) => {
    const ref = localRef(attr(attrs, "src") ?? "");
    const svg = ref && !isPrivate(ref) && ref.endsWith(".svg") ? files[ref] : undefined;
    return svg !== undefined ? whole.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"`) : whole;
  });
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><script>${bootstrapScript(files, cfg)}</script>`;
  const foot = `${deferred.join("")}${opts.footer === null ? "" : `<p style="margin:32px 0 8px;color:#94a3b8;font:12px system-ui;text-align:center">${esc(opts.footer)}</p>`}`;
  if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, (h) => h + head);
  else if (/<html\b[^>]*>/i.test(html)) html = html.replace(/<html\b[^>]*>/i, (h) => `${h}<head>${head}<title>${esc(opts.title)}</title></head>`);
  else html = `<!doctype html><html lang="ar" dir="rtl"><head>${head}<title>${esc(opts.title)}</title></head><body>${html}`;
  if (!/<title\b/i.test(html)) html = html.replace(/<\/head>/i, `<title>${esc(opts.title)}</title></head>`);
  html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${foot}</body>`) : html + foot;
  if (!/^\s*<!doctype/i.test(html)) html = `<!doctype html>${html}`;
  const hashes = new Set<string>();
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) if (attr(m[1]!, "src") === null) hashes.add(`'sha256-${sha256b64(m[2]!)}'`);
  return { html, hashes };
}

// ---------------------------------------------------------------- the host frame (plans/21 §7)

/**
 * Our script in the host frame around a published app. Fixed text (one hash). The app runs in a
 * sandboxed srcdoc frame inside it, with no token and no network: it posts requests here, and this
 * forwards the allowed operations with the page's token. Calls the server answers with "needs the
 * viewer's yes" (a connector) are shown here, outside the app's reach, exactly as the server
 * describes them; only a click here sends «approve». It also shows when data was last read.
 */
export const HOST_SCRIPT = `(function(){
var C=JSON.parse(document.getElementById("os-cfg").textContent);
var F=document.getElementById("os-app"),fresh=document.getElementById("os-fresh"),dlg=document.getElementById("os-dlg");
var OPS={append:1,mine:1,stats:1,call:1,rows:1,ask:1,connect:1,store_get:1,store_set:1,upload:1};
var queue=[],showing=null;
function post(body){return fetch(C.api,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(body)}).then(function(r){return r.json().catch(function(){return{ok:false,error:"HTTP "+r.status};});},function(){return{ok:false,error:"تعذّر الاتصال"};});}
function reply(id,ok,v){F.contentWindow.postMessage(ok?{os:1,id:id,ok:true,value:v}:{os:1,id:id,ok:false,error:String(v||"تعذّر الطلب")},"*");}
function stamp(){var d=new Date();fresh.textContent="آخر تحديث "+d.toLocaleTimeString("ar",{hour:"2-digit",minute:"2-digit",second:"2-digit"});}
function done(id,j){if(j&&j.ok){if(j.live)stamp();reply(id,true,j.value);}else if(j&&j.approval){queue.push({id:id,a:j.approval});next();}else reply(id,false,j&&j.error);}
function el(tag,text,cls){var x=document.createElement(tag);if(text!==undefined)x.textContent=text;if(cls)x.className=cls;return x;}
function next(){if(showing||!queue.length)return;showing=queue.shift();var a=showing.a;dlg.textContent="";
var box=el("div",undefined,"os-box");box.appendChild(el("h2",a.firstUse?"هذه الصفحة تريد استخدام «"+a.connector+"» بحسابك":"هذه الصفحة تطلب تنفيذ هذا بحسابك"));
box.appendChild(el("p",a.firstUse?"يُطلب منك مرة واحدة لكل نسخة من الصفحة. لا يصل إلا ما تسمح به صلاحياتك.":"تحدد الصلاحية أن يوافق من يفتح الصفحة قبل كل تنفيذ."));
var dl=el("dl");[["الموصّل",a.connector],["الأداة",a.tool],["النوع",a.group]].forEach(function(r){dl.appendChild(el("dt",r[0]));dl.appendChild(el("dd",r[1]));});box.appendChild(dl);
box.appendChild(el("pre",a.args));var row=el("div",undefined,"os-row");var yes=el("button","نفّذ","os-yes");var no=el("button","لا","os-no");yes.type=no.type="button";yes.disabled=no.disabled=true;
setTimeout(function(){yes.disabled=no.disabled=false;no.focus();},700);
yes.onclick=function(){var s=showing;close();post({t:C.t,op:"approve",id:a.id}).then(function(j){done(s.id,j);});};
no.onclick=function(){var s=showing;close();post({t:C.t,op:"decline",id:a.id});reply(s.id,false,"لم يوافق من فتح الصفحة على التنفيذ");};
row.appendChild(yes);row.appendChild(no);box.appendChild(row);dlg.appendChild(box);dlg.hidden=false;}
function close(){dlg.hidden=true;dlg.textContent="";showing=null;setTimeout(next,0);}
window.addEventListener("message",function(e){if(e.source!==F.contentWindow)return;var m=e.data;if(!m||m.os!==1||typeof m.id!=="number")return;
if(!OPS[m.op]){reply(m.id,false,"عملية غير معروفة");return;}var b=m.body&&typeof m.body==="object"?m.body:{};var body={};for(var k in b)if(Object.prototype.hasOwnProperty.call(b,k)&&k!=="t"&&k!=="op"&&k!=="id")body[k]=b[k];
body.t=C.t;body.op=m.op;post(body).then(function(j){done(m.id,j);});});
document.getElementById("os-refresh").addEventListener("click",function(){F.contentWindow.postMessage({os:1,type:"refresh"},"*");});
})();`;

const HOST_STYLE = `html,body{margin:0;height:100%}body{display:flex;flex-direction:column;font:13px system-ui,"Segoe UI",Tahoma,sans-serif;color:#0f172a;background:#fff}
#os-app{flex:1;width:100%;border:0;min-height:0}
#os-bar{display:flex;align-items:center;gap:10px;padding:6px 12px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;background:#f8fafc}
#os-bar button{font:inherit;padding:3px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer}#os-foot{margin-inline-start:auto}
#os-dlg{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px}#os-dlg[hidden]{display:none}
.os-box{background:#fff;border-radius:12px;max-width:520px;width:100%;padding:18px 20px;box-shadow:0 12px 40px rgba(0,0,0,.25)}.os-box h2{margin:0 0 6px;font-size:16px}.os-box p{margin:0 0 10px;color:#475569}
.os-box dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0 0 10px}.os-box dt{color:#64748b}.os-box dd{margin:0;font-weight:600}
.os-box pre{direction:ltr;text-align:left;max-height:180px;overflow:auto;background:#f1f5f9;border-radius:8px;padding:8px;font-size:12px;white-space:pre-wrap;word-break:break-word}
.os-row{display:flex;gap:8px}.os-row button{font:inherit;font-weight:600;padding:8px 18px;border-radius:8px;cursor:pointer;border:1px solid #cbd5e1;background:#fff}.os-row .os-yes{background:#1d4ed8;color:#fff;border-color:#1d4ed8}.os-row button:disabled{opacity:.5;cursor:default}`;

/**
 * A published app as the viewer gets it: our host frame (HOST_SCRIPT, the token, the bar with «آخر
 * تحديث» and «حدّث», the approval dialog) around the app in a sandboxed srcdoc frame. The app's
 * document carries its own CSP (meta, first) with no connection at all; the response's CSP lets run
 * our script and the app's (by hash), and connect only to the page's own API. Nothing is framed.
 */
export function hostPage(files: Record<string, string>, cfg: PageConfig & { api: string; token: string }, opts: { title: string; footer: string }) {
  const app = bundleDocument(files, { ...cfg, token: undefined, api: undefined }, { title: opts.title, footer: null });
  const inner = [
    "default-src 'none'",
    `script-src ${[...app.hashes].join(" ") || "'none'"}`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "connect-src 'none'",
    "media-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  // The policy before any byte of the app (the parser puts a leading <meta> in the head).
  const srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${esc(inner)}">${app.html.replace(/^\s*<!doctype[^>]*>/i, "")}`;
  const json = JSON.stringify({ api: cfg.api, t: cfg.token, test: !!cfg.test }).replace(/</g, "\\u003c");
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>${esc(opts.title)}</title><style>${HOST_STYLE}</style></head><body><iframe id="os-app" title="${esc(opts.title)}" sandbox="allow-scripts allow-forms" srcdoc="${esc(srcdoc)}"></iframe><div id="os-bar"><span id="os-fresh"></span><button id="os-refresh" type="button">حدّث</button><span id="os-foot">${esc(opts.footer)}</span></div><div id="os-dlg" role="dialog" aria-modal="true" hidden></div><script type="application/json" id="os-cfg">${json}</script><script>${HOST_SCRIPT}</script></body></html>`;
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${sha256b64(HOST_SCRIPT)}' ${[...app.hashes].join(" ")}`.trim(),
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    `connect-src ${cfg.api}`,
    "media-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "sandbox allow-scripts allow-forms",
  ].join("; ");
  return { html, csp };
}

// ---------------------------------------------------------------- grants in words

// plans/22: each line is keyed (the screen words it); the model's copies take plainText().
const WRITE_TEXT: Record<WriteMode, Msg | null> = { none: null, page: msg("srv.appFiles.writePage"), handler: msg("srv.appFiles.writeHandler") };
const READ_TEXT: Record<ReadMode, Msg | null> = {
  none: null,
  own: msg("srv.appFiles.readOwn"),
  aggregate: msg("srv.appFiles.readAggregate"),
  viewer: msg("srv.appFiles.readViewer"),
};

/**
 * The declaration in words, for the publish card and the panel, next to the grants. `connectors`:
 * id → name (a connector removed since shows as such); `spaceName`: where uploads go.
 */
export function usesLines(uses: Uses | undefined, connectors: Map<string, string>, spaceName: MsgValue): string[] {
  if (!uses) return [];
  const out: string[] = [];
  if (uses.ask) out.push(keyed(msg(uses.ask === "anyone" ? "srv.appFiles.usesAskAnyone" : "srv.appFiles.usesAsk")));
  for (const id of uses.connect ?? []) out.push(keyed(msg("srv.appFiles.usesConnect", { name: connectors.get(id) ?? msg("srv.appFiles.deletedConnector") })));
  if (uses.store) out.push(keyed(msg("srv.appFiles.usesStore")));
  if (uses.upload) out.push(keyed(msg("srv.appFiles.usesUpload", { space: spaceName })));
  return out;
}

/** «نتائج الاختبار»: يضيف صفوفاً عبر منطق الخادم فقط (الأعمدة: …) · يملأ «المرسل» بالزائر */
export function grantLines(data: Record<string, Grant>, lists: Map<string, { title: string; columns: { key: string; name: string }[] } | null>): string[] {
  const out: string[] = [];
  for (const g of Object.values(data)) {
    const list = lists.get(g.listId);
    const name = (k: string) => list?.columns.find((c) => c.key === k)?.name ?? k;
    const parts = [WRITE_TEXT[g.write], READ_TEXT[g.read]].filter((x): x is Msg => !!x);
    if (!parts.length) continue;
    out.push(
      keyed(
        msg("srv.appFiles.grantLine", {
          list: list?.title ?? msg("srv.appFiles.deletedList"),
          parts: parts.length > 1 ? msg("srv.appFiles.both", { a: parts[0]!, b: parts[1]! }) : parts[0]!,
          cols: g.columns?.length ? msg("srv.appFiles.cols", { cols: g.columns.map(name) }) : "",
          sender: g.sender ? msg("srv.appFiles.sender", { col: name(g.sender) }) : "",
        }),
      ),
    );
  }
  return out;
}
