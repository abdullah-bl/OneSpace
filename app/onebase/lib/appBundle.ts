// An app's page as one document (plans/13): index.html with its local stylesheets and scripts
// inlined, local SVG images as data: URLs, our bootstrap (`onespace`) first. Pure, with no runtime of
// its own (no Bun, no Buffer): the server bundles published and test pages with it (appFiles.ts adds
// the CSP hashes), and a chat's approval card previews a proposed app with it, in the sandboxed frame.
// `server/…` files are private: nothing here ever puts them into a page.

export type WriteMode = "none" | "page" | "handler";
export type ReadMode = "none" | "own" | "aggregate" | "viewer";

export const isPrivate = (path: string) => path.startsWith("server/");

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Text safe inside <script>…</script>: no closing tag, no comment opener. */
const scriptSafe = (s: string) => s.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");

/** UTF-8 text as base64, the same in the server and the browser. */
function base64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function localRef(ref: string): string | null {
  const r = ref.trim().replace(/^\.\//, "").split(/[?#]/)[0]!;
  if (!r || /^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith("//") || r.startsWith("/")) return null;
  return r;
}

export function attr(attrs: string, name: string): string | null {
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
 * scripts inlined, local SVG images as data: URLs, our meta and bootstrap first, a small footer
 * (none when `footer` is null). Returns the HTML and the text of every inline script in it, which
 * the caller hashes for its CSP.
 */
export function bundleHtml(files: Record<string, string>, cfg: PageConfig, opts: { title: string; footer: string | null }): { html: string; scripts: string[] } {
  let html = files["index.html"] ?? "<p>لا يوجد index.html.</p>";
  html = html.replace(/<meta\b[^>]*>/gi, "").replace(/<base\b[^>]*>/gi, "");
  html = html.replace(/<link\b([^>]*)>/gi, (whole, attrs: string) => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(attrs)) return /\brel\s*=\s*["']?(icon|preload|prefetch|manifest)/i.test(attrs) ? "" : whole;
    const ref = localRef(attr(attrs, "href") ?? "");
    const css = ref && !isPrivate(ref) ? files[ref] : undefined;
    return css !== undefined ? `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>` : whole;
  });
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (whole, attrs: string, _body: string) => {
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
    return svg !== undefined ? whole.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `src="data:image/svg+xml;base64,${base64(svg)}"`) : whole;
  });
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><script>${bootstrapScript(files, cfg)}</script>`;
  const foot = `${deferred.join("")}${opts.footer === null ? "" : `<p style="margin:32px 0 8px;color:#94a3b8;font:12px system-ui;text-align:center">${esc(opts.footer)}</p>`}`;
  if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, (h) => h + head);
  else if (/<html\b[^>]*>/i.test(html)) html = html.replace(/<html\b[^>]*>/i, (h) => `${h}<head>${head}<title>${esc(opts.title)}</title></head>`);
  else html = `<!doctype html><html lang="ar" dir="rtl"><head>${head}<title>${esc(opts.title)}</title></head><body>${html}`;
  if (!/<title\b/i.test(html)) html = html.replace(/<\/head>/i, `<title>${esc(opts.title)}</title></head>`);
  html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${foot}</body>`) : html + foot;
  if (!/^\s*<!doctype/i.test(html)) html = `<!doctype html>${html}`;
  const scripts: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) if (attr(m[1]!, "src") === null) scripts.push(m[2]!);
  return { html, scripts };
}

/**
 * The CSP an app's document carries inside its frame (a published page's inner frame, a card's
 * preview): its own scripts by hash, no connection at all.
 */
export function appFrameCsp(hashes: Iterable<string>): string {
  const list = [...hashes].join(" ");
  return [
    "default-src 'none'",
    `script-src ${list || "'none'"}`,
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
}
