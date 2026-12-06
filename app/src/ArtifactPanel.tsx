// Output (artifact) panel, plans/07 §B. Full height beside the chat on desktop (draggable divider,
// width remembered), a full-screen sheet on tablets and phones. One toolbar row: close, title,
// version stepper, preview/edit, download menu, overflow menu. Markdown and HTML are untrusted,
// so they are shown only inside the fully sandboxed frame (src/sandbox.ts), except while a document
// is edited (src/editor, plans/19: built from parsed blocks, never from its HTML); tables are rendered by
// React (escaped). Each save of an edit is a new version; every output downloads as Word / PDF /
// PowerPoint (rendered by the server's sandbox), tables also as CSV / XLSX.

import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { marked } from "marked";
import { useAction, useMutation, useQuery } from "onebase/react";
import { api, errorText, formatDate, type SpaceInfo } from "./lib";
import { joinList, say, t, tn, type Key } from "./i18n";
import { appFrameAttributes, frameAttributes } from "./sandbox";
import { PublishBox } from "./PublishView";
import { SlidesView } from "./SlidesView";
import { Icon, type IconName } from "./icons";
import { EmptyState, Menu, type MenuItem, ask, askText, tell } from "./ui";
import { leaveUnsaved, setUnsaved } from "./unsaved";
import type { VisualEditorHandle } from "./editor/VisualEditor";

const VisualEditor = lazy(() => import("./editor/VisualEditor"));

/** If the visual editor can't open a document, its text can still be edited. */
class EditorBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Kind = "markdown" | "html" | "table" | "app" | "slides";
type Opened = { _id: string; title: string; kind: Kind; version: number; currentVersion: number; content: string; sha256: string; classification: string };
type Format = "docx" | "pdf" | "pptx";

const KIND_LABEL: Record<string, Key> = { markdown: "artifact.kind.markdown", html: "artifact.kind.html", table: "artifact.kind.table", app: "artifact.kind.app", slides: "artifact.kind.slides" };
const kindLabel = (kind: string): string => (KIND_LABEL[kind] ? t(KIND_LABEL[kind]) : kind);
const KIND_ICON: Record<string, IconName> = { markdown: "file", html: "code", table: "table", app: "code", slides: "play" };
const FORMAT_LABEL: Record<Format, string> = { docx: "Word", pdf: "PDF", pptx: "PowerPoint" };
/** What each kind can download as (mirrors onebase/lib/docExport.ts formatsFor). */
const DOC_FORMATS: Record<Kind, Format[]> = { markdown: ["docx", "pdf", "pptx"], table: ["docx", "pdf", "pptx"], html: ["pdf"], app: [], slides: ["pptx", "pdf"] };

export function saveBase64(fileName: string, mime: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * An app (plans/13): its files as text (React escapes them; nothing of it runs in the app's origin),
 * its grants, and «جرّبه», which opens a test link on the content origin where nothing is saved.
 */
function AppView({ artifactId, version, content, canTest, onAskEdit }: { artifactId: string; version: number; content: string; canTest: boolean; onAskEdit?: (part: string, file: string) => void }) {
  const pre = useRef<HTMLPreElement>(null);
  const files = useMemo(() => {
    try {
      return Object.entries((JSON.parse(content).files ?? {}) as Record<string, string>);
    } catch {
      return [];
    }
  }, [content]);
  const info = useQuery(api.apps.info, { artifactId, version }) as { grants: string[]; handlers: string[] } | null | undefined;
  const testLink = useMutation(api.apps.testLink);
  const [open, setOpen] = useState(files.find(([p]) => p === "index.html")?.[0] ?? files[0]?.[0] ?? "");
  const [err, setErr] = useState("");
  const body = files.find(([p]) => p === open)?.[1] ?? "";
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 space-y-2 border-b border-line px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {canTest && (
            <button
              className="btn-secondary h-8 text-xs"
              onClick={() => {
                setErr("");
                const w = window.open("about:blank", "_blank", "noopener");
                void testLink({ artifactId }).then(
                  (url: string) => (w ? (w.location.href = url) : window.open(url, "_blank", "noopener,noreferrer")),
                  (e: unknown) => (w?.close(), setErr(errorText(e))),
                );
              }}
              title={t("artifact.tryItHint")}
            >
              <Icon name="eye" size={14} /> {t("artifact.tryIt")}
            </button>
          )}
          {onAskEdit && (
            <button
              className="btn-secondary h-8 text-xs"
              title={t("editAsk.hint")}
              onClick={() => {
                // The selected part of the open file, exactly as it is in the file.
                const sel = window.getSelection();
                const inside = !!sel && !!pre.current && !!sel.anchorNode && pre.current.contains(sel.anchorNode) && !!sel.focusNode && pre.current.contains(sel.focusNode);
                const part = inside ? sel!.toString().trim() : "";
                if (!part) return void tell(t("editAsk.pickFirst"));
                onAskEdit(part, open);
              }}
            >
              <Icon name="bot" size={14} /> {t("editAsk.button")}
            </button>
          )}
                    {info?.handlers.length ? <span className="text-muted">{t("artifact.serverHandlers", { list: joinList(info.handlers) })}</span> : null}
        </div>
        {info && (info.grants.length ? <ul className="list-inside list-disc text-muted">{info.grants.map((g) => <li key={g}>{say(g)}</li>)}</ul> : <p className="text-muted">{t("artifact.noGrants")}</p>)}
        {err && <p className="text-negative">{err}</p>}
      </div>
      <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-2 py-1.5" role="tablist" aria-label={t("artifact.appFiles")}>
        {files.map(([p]) => (
          <button key={p} role="tab" aria-selected={p === open} className={`shrink-0 rounded px-2 py-1 text-xs ${p === open ? "bg-primary-soft font-medium text-primary" : "text-muted hover:bg-sunken"}`} onClick={() => setOpen(p)} dir="ltr">
            {p}
            {p.startsWith("server/") && <span className="ms-1 text-[10px] text-warning" dir="rtl">{t("artifact.serverOnly")}</span>}
          </button>
        ))}
      </div>
      <pre ref={pre} className="min-h-0 flex-1 overflow-auto bg-sunken p-3 text-[12.5px] leading-6" dir="ltr">
        {body}
      </pre>
    </div>
  );
}

/**
 * Generated HTML in the sandboxed frame. `app`: an app's own document (src/sandbox.ts appFrameAttributes),
 * whose scripts run by hash with no network; `frameRef` lets the caller answer the app's requests.
 */
export function SandboxedFrame({ html, title, className = "h-[60vh]", app, frameRef }: { html: string; title: string; className?: string; app?: { hashes: string[] }; frameRef?: Ref<HTMLIFrameElement> }) {
  const attrs = useMemo(() => (app ? appFrameAttributes(html, app.hashes) : frameAttributes(html)), [html, app]);
  return <iframe ref={frameRef} title={title} className={`w-full bg-white ${className}`} {...attrs} />;
}

/**
 * Around anything that shows one output: when the output is deleted (or no longer mine to read)
 * its live query fails, and only this piece says so. Without it the error reached the screen's
 * boundary and replaced the whole page (deleting an output opened from the home screen).
 */
export class OutputGone extends Component<{ children: ReactNode; fallback: ReactNode }, { gone: boolean }> {
  state = { gone: false };
  static getDerivedStateFromError() {
    return { gone: true };
  }
  render() {
    return this.state.gone ? this.props.fallback : this.props.children;
  }
}

/** An output that is no longer there, where its chip or link was. */
export function GoneChip({ small }: { small?: boolean }) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-md border border-dashed border-line text-muted ${small ? "h-7 px-2 text-xs" : "px-3 py-2 text-sm"}`} title={t("artifact.goneHint")}>
      <Icon name="file" size={small ? 13 : 15} /> {t("artifact.deleted")}
    </span>
  );
}

/** A compact link to an output (chat, tasks, analysis): type icon, title, version. */
export function OutputChip(props: { artifactId: string; onOpen: (id: string) => void }) {
  return (
    <OutputGone key={props.artifactId} fallback={<GoneChip />}>
      <OutputChipInner {...props} />
    </OutputGone>
  );
}

function OutputChipInner({ artifactId, onOpen }: { artifactId: string; onOpen: (id: string) => void }) {
  const meta = useQuery(api.artifacts.versions, { artifactId: artifactId as any });
  const a = meta?.artifact;
  return (
    <button
      className="inline-flex max-w-full animate-pop items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-start text-sm transition-colors hover:border-control hover:bg-sunken"
      onClick={() => onOpen(artifactId)}
    >
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
        <Icon name={KIND_ICON[a?.kind ?? "markdown"] ?? "file"} size={15} />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium">{a?.title ?? t("artifact.output")}</span>
        <span className="meta block">{a ? `${kindLabel(a.kind)} · ${t("artifact.version", { n: a.currentVersion })}` : "…"}</span>
      </span>
    </button>
  );
}

/**
 * plans/23 step 5: a file a python run wrote and nobody saved yet, under the answer. It opens in place
 * with the same views as an output (a table is React, a page or document only in the sandboxed frame);
 * it is the asker's own (the server checks), and saving it is a separate step (`save`).
 */
export function OutputPreview({ runId, name, kind, size }: { runId: string; name: string; kind: "markdown" | "html" | "table" | null; size: number }) {
  const load = useAction(api.analysis.preview);
  const [open, setOpen] = useState(false);
  const [got, setGot] = useState<{ kind: string | null; content: string | null } | "gone" | null>(null);
  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && got === null) {
      try {
        const r = await load({ runId, name });
        setGot({ kind: r.kind, content: r.content });
      } catch {
        setGot("gone");
      }
    }
  };
  const html = useMemo(() => (got && got !== "gone" && got.content ? (got.kind === "markdown" ? (marked.parse(got.content, { async: false }) as string) : got.kind === "html" ? got.content : "") : ""), [got]);
  return (
    <div className="overflow-hidden rounded-lg border border-dashed border-line bg-surface">
      <button className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-sunken" onClick={() => void toggle()} aria-expanded={open} title={t("preview.open", { name })}>
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-sunken text-muted">
          <Icon name={kind ? (KIND_ICON[kind] ?? "file") : "file"} size={15} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" dir="auto">{name}</span>
          <span className="meta block">{t("preview.unsaved")} · <span className="num">{size.toLocaleString()}</span> B</span>
        </span>
        <Icon name={open ? "up" : "down"} size={14} className="text-faint" />
      </button>
      {open && (
        <div className="border-t border-rule">
          {got === null && <p className="p-3 text-sm text-muted">…</p>}
          {got === "gone" && <p className="p-3 text-sm text-muted">{t("preview.gone")}</p>}
          {got && got !== "gone" && !got.content && <p className="p-3 text-sm text-muted">{t("preview.noView")}</p>}
          {got && got !== "gone" && got.content && got.kind === "table" && (
            <div className="h-80">
              <TableView content={got.content} />
            </div>
          )}
          {got && got !== "gone" && got.content && got.kind !== "table" && <SandboxedFrame title={name} html={html} className="h-80" />}
        </div>
      )}
    </div>
  );
}

const WIDTH_KEY = "onespace.outputPanelWidth";
function readWidth() {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY));
    return v >= 0.3 && v <= 0.72 ? v : 0.5;
  } catch {
    return 0.5;
  }
}

/**
 * Where the panel lives. "split": beside the content in a flex row (the chat), with a draggable
 * divider on desktop. "overlay": a sheet over the page from the inline end (tasks, analysis, space
 * outputs). Below lg both are a full-screen sheet.
 */
export function ArtifactDock({ artifactId, spaces, onClose, mode = "split", onAskEdit }: { artifactId: string; spaces: SpaceInfo[]; onClose: () => void; mode?: "split" | "overlay"; onAskEdit?: (text: string) => Promise<boolean> }) {
  const [width, setWidth] = useState(readWidth);
  const dock = useRef<HTMLDivElement>(null);
  const drag = (e: React.PointerEvent) => {
    const row = dock.current?.parentElement;
    if (!row) return;
    e.preventDefault();
    const rect = row.getBoundingClientRect();
    const rtl = getComputedStyle(row).direction === "rtl";
    let last = width;
    const move = (ev: PointerEvent) => {
      const px = rtl ? ev.clientX - rect.left : rect.right - ev.clientX;
      last = Math.min(0.72, Math.max(0.3, px / rect.width));
      setWidth(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      try {
        localStorage.setItem(WIDTH_KEY, String(last));
      } catch {}
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  if (mode === "overlay") {
    return (
      <div className="fixed inset-0 z-40 flex">
        <button className="hidden flex-1 animate-fade bg-ink/20 lg:block" aria-label={t("common.close")} onClick={() => void leaveUnsaved().then((ok) => ok && onClose())} />
        <div className="h-full w-full animate-slide-in border-s border-line bg-surface shadow-[0_0_40px_rgba(0,0,0,0.12)] lg:w-[min(820px,62vw)]">
          <OutputGone key={artifactId} fallback={<PanelGone onClose={onClose} />}>
          <ArtifactPanel key={artifactId} artifactId={artifactId} spaces={spaces} onClose={onClose} onAskEdit={onAskEdit} />
        </OutputGone>
        </div>
      </div>
    );
  }
  return (
    <div
      ref={dock}
      style={{ "--pw": `${Math.round(width * 1000) / 10}%` } as CSSProperties}
      className="fixed inset-0 z-40 flex animate-slide-in bg-surface lg:static lg:z-auto lg:w-(--pw) lg:shrink-0"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("artifact.resize")}
        onPointerDown={drag}
        className="group relative hidden w-1.5 shrink-0 cursor-col-resize bg-line transition-colors hover:bg-primary lg:block"
      >
        <span className="absolute inset-y-0 -inset-x-1.5" />
      </div>
      <div className="min-w-0 flex-1">
        <OutputGone key={artifactId} fallback={<PanelGone onClose={onClose} />}>
          <ArtifactPanel key={artifactId} artifactId={artifactId} spaces={spaces} onClose={onClose} onAskEdit={onAskEdit} />
        </OutputGone>
      </div>
    </div>
  );
}

/** The side panel when its output was deleted (by me just now, or by a colleague). */
function PanelGone({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex justify-end p-3">
        <button className="btn-icon" aria-label={t("common.close")} onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted">
        <Icon name="file" size={22} />
        <p>{t("artifact.gone")}</p>
        <button className="btn-secondary h-8" onClick={onClose}>
          {t("common.close")}
        </button>
      </div>
    </div>
  );
}

export function ArtifactPanel({ artifactId, spaces, onClose, onAskEdit }: { artifactId: string; spaces: SpaceInfo[]; onClose: () => void; onAskEdit?: (text: string) => Promise<boolean> }) {
  const textArea = useRef<HTMLTextAreaElement>(null);
  const meta = useQuery(api.artifacts.versions, { artifactId: artifactId as any });
  const open = useMutation(api.artifacts.open);
  const exportTable = useAction(api.artifacts.exportTable);
  const exportDocument = useAction(api.artifacts.exportDocument);
  const edit = useMutation(api.artifacts.edit);
  const remove = useMutation(api.artifacts.remove);
  const move = useMutation(api.artifacts.move);
  const requestTransfer = useMutation(api.artifacts.requestTransfer);
  const [version, setVersion] = useState<number | null>(null);
  const [doc, setDoc] = useState<Opened | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  // plans/18: the version my draft started from, and the newer one I was shown when they differ.
  const [base, setBase] = useState<{ version: number; content: string } | null>(null);
  const [compared, setCompared] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  // plans/19: documents are edited as documents; `raw` is the Markdown source, for who wants it.
  const [raw, setRaw] = useState(false);
  const [changed, setChanged] = useState(false); // in the visual editor, since it opened
  const [session, setSession] = useState(0); // a new one each time the editor must open afresh
  const editor = useRef<VisualEditorHandle>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const current = meta?.artifact.currentVersion;
  const wanted = version ?? current;
  const versions = meta?.versions ?? [];

  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    open({ artifactId: artifactId as any, version: wanted })
      .then((d) => alive && setDoc(d as Opened))
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [artifactId, wanted, reload]);

  // Escape closes the panel (not while editing: it would drop the draft).
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && draft === null && !document.fullscreenElement && !(e.target as HTMLElement)?.closest?.('[role="menu"]') && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [draft, onClose]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError("");
    setNote("");
    try {
      await fn();
      if (ok) setNote(ok);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const home = spaces.find((s) => s._id === meta?.artifact.spaceId);
  const canWrite = !!home?.canWrite;
  const canEdit = canWrite && (doc?.kind === "markdown" || doc?.kind === "html" || doc?.kind === "slides") && wanted === current;
  const writable = spaces.filter((s) => s.canWrite && s._id !== meta?.artifact.spaceId);
  const kind = (doc?.kind ?? meta?.artifact.kind ?? "markdown") as Kind;
  const preview = useMemo(() => (doc && doc.kind === "markdown" ? (marked.parse(draft ?? doc.content, { async: false }) as string) : doc?.kind === "html" ? (draft ?? doc.content) : ""), [doc, draft]);

  const download = (format: Format | "csv" | "xlsx") =>
    run(async () => {
      setBusy(format);
      try {
        const r = format === "csv" || format === "xlsx" ? await exportTable({ artifactId: artifactId as any, version: wanted, format }) : await exportDocument({ artifactId: artifactId as any, version: wanted, format });
        saveBase64(r.fileName, r.mime, r.base64);
      } finally {
        setBusy(null);
      }
    });
  // Someone saved while I edit: my draft stays, and it's saved only over a version I have seen.
  const visual = kind === "markdown" && !raw;
  const dirty = draft !== null && (draft !== base?.content || changed);
  useEffect(() => {
    setUnsaved(dirty);
    return () => setUnsaved(false);
  }, [dirty]);
  const conflict = dirty && !saving && !!base && !!current && current > base.version;
  const latest = conflict && doc?.version === current ? doc : null;
  const comparing = !!latest && compared === latest.version;
  // Nothing typed yet, so nothing to reconcile: the editor follows the newest version (saving the
  // untouched text would undo the colleague's edit).
  useEffect(() => {
    if (draft === null || dirty || saving || !base || !doc || doc.version !== current || doc.version <= base.version) return;
    setBase({ version: doc.version, content: doc.content });
    setDraft(doc.content);
    setSession((n) => n + 1);
    setCompared(null);
  }, [draft, dirty, saving, base, doc, current]);
  // Not everyone reads Markdown: the version to compare with is shown as a document.
  const latestHtml = useMemo(() => (comparing && latest?.kind === "markdown" ? (marked.parse(latest.content, { async: false }) as string) : null), [comparing, latest]);
  const startEdit = (from: Opened | null) => {
    if (!from || from.version !== current) return;
    setError("");
    setNote("");
    setVersion(null);
    setBase({ version: from.version, content: from.content });
    setCompared(null);
    setDraft(from.content);
    setChanged(false);
    setSession((n) => n + 1);
  };
  const stopEdit = () => {
    setDraft(null);
    setChanged(false);
    setRaw(false);
    setBase(null);
    setCompared(null);
    setError("");
  };
  const leaveEdit = () =>
    void (dirty ? ask(t("artifact.discardAsk"), { danger: true, confirmLabel: t("artifact.discard") }) : Promise.resolve(true)).then((ok) => {
      if (ok) stopEdit();
    });
  const takeLatest = () =>
    void (dirty ? ask(t("artifact.takeLatestAsk", { n: latest?.version ?? "" }), { danger: true, confirmLabel: t("artifact.startFromIt") }) : Promise.resolve(true)).then((ok) => {
      if (ok) startEdit(latest);
    });
  /** What's in the editor now, as Markdown. Null: not to be saved (said why, or the person said no). */
  const contentNow = async (): Promise<string | null> => {
    if (!visual) return draft;
    if (!editor.current) return null; // still opening
    try {
      const { markdown, lossy } = editor.current.result();
      if (typeof markdown !== "string") return null;
      if (lossy && !(await ask(t("artifact.lossySave"), { confirmLabel: t("artifact.continue") }))) return null;
      return markdown;
    } catch (e) {
      setError(errorText(e));
      return null;
    }
  };
  const switchSource = async () => {
    let text: string | null = null;
    if (visual && editor.current) {
      try {
        const { markdown, lossy } = editor.current.result();
        if (lossy && !(await ask(t("artifact.lossySource"), { confirmLabel: t("artifact.continue") }))) return;
        text = markdown;
      } catch {
        // The editor can't save it as it is: its source, to fix by hand (checked again on saving).
        text = editor.current.draft();
        setNote(t("artifact.sourceNote"));
      }
    } else text = draft;
    if (text === null) return;
    setError("");
    setDraft(text);
    setChanged(false);
    setRaw(!raw);
    setSession((n) => n + 1);
  };
  const save = async () => {
    if (draft === null || !base) return;
    const content = await contentNow();
    if (content === null) return;
    // Pinned before asking: a version that lands while the question is open is refused by the server.
    const over = comparing ? latest!.version : null;
    if (over !== null && !(await ask(t("artifact.overwriteAsk", { n: over }), { danger: true, confirmLabel: t("artifact.saveMine") }))) return;
    await run(async () => {
      setSaving(true);
      try {
        if (content !== base.content || over !== null) await edit({ artifactId: artifactId as any, content, baseVersion: over ?? base.version });
        stopEdit();
        setVersion(null);
      } finally {
        setSaving(false);
      }
    }, t("artifact.savedNew"));
  };
  /**
   * «عدّل بالمساعد» (plans/21 §7): the selected part and what should change go to the assistant in the
   * chat, which changes that part only (update_artifact / write_app with replace, pinned to this version).
   */
  const sendEdit = async (part: string, file: string | null) => {
    if (!onAskEdit || !meta) return;
    const instruction = await askText(t("editAsk.question"), "", { confirmLabel: t("editAsk.send"), maxLength: 2000 });
    if (!instruction) return;
    const text = t("editAsk.message", { title: meta.artifact.title, part, instruction, id: artifactId, file: file ? t("editAsk.file", { path: file }) : "" });
    if (await onAskEdit(text)) {
      if (draft !== null) stopEdit();
      setNote(t("editAsk.sent"));
    }
  };
  const askEdit = () => {
    if (dirty) return void tell(t("editAsk.saveFirst"));
    let part = "";
    if (visual) {
      const sel = editor.current?.selection();
      part = sel ? (sel.source ?? sel.text) : "";
    } else if (textArea.current) {
      const ta = textArea.current;
      part = ta.value.slice(ta.selectionStart, ta.selectionEnd).trim();
    }
    if (!part) return void tell(t("editAsk.pickFirst"));
    void sendEdit(part, null);
  };
  const moveTo = (to: string) => {
    const target = spaces.find((s) => s._id === to);
    if (meta?.artifact.classification === "sensitive") {
      void run(async () => {
        try {
          await move({ artifactId: artifactId as any, toSpaceId: to as any });
        } catch {
          await requestTransfer({ artifactId: artifactId as any, toSpaceId: to as any });
          throw new Error(t("artifact.sensitiveMove"));
        }
      }, t("artifact.moved"));
    } else {
      void ask(t("artifact.moveAsk", { space: (target?.kind === "personal" ? t("space.mine") : target?.name) ?? "" })).then((ok) => {
        if (ok) void run(() => move({ artifactId: artifactId as any, toSpaceId: to as any }), t("artifact.moved"));
      });
    }
  };

  const downloads: MenuItem[] = [
    ...DOC_FORMATS[kind].map((f): MenuItem => ({ label: FORMAT_LABEL[f], icon: "file", hint: f === "pptx" ? t("artifact.slidesHint") : undefined, onSelect: () => void download(f) })),
    ...(kind === "table" ? (["divider", { label: "Excel", icon: "table", onSelect: () => void download("xlsx") }, { label: "CSV", icon: "table", onSelect: () => void download("csv") }] as MenuItem[]) : []),
  ];
  const more: MenuItem[] = [
    ...(draft !== null && kind === "markdown" ? [{ label: raw ? t("artifact.backToEditor") : t("artifact.markdownSource"), icon: "code", onSelect: () => void switchSource() } as MenuItem, "divider" as MenuItem] : []),
    { label: details ? t("artifact.hideDetails") : t("artifact.details"), icon: "eye", onSelect: () => setDetails(!details) },
    { label: t("artifact.publish"), icon: "globe", onSelect: () => setPublishing(true) },
    ...(kind !== "table" && kind !== "app" && kind !== "slides" ? [{ label: t("artifact.fullscreen"), icon: "expand", onSelect: () => void body.current?.requestFullscreen?.() } as MenuItem] : []),
    ...(writable.length ? (["divider", ...writable.map((s): MenuItem => ({ label: t("artifact.moveTo", { space: s.kind === "personal" ? t("space.mine") : s.name }), icon: "folder", onSelect: () => moveTo(s._id) }))] as MenuItem[]) : []),
    ...(canWrite
      ? (["divider", { label: t("artifact.deleteOutput"), danger: true, onSelect: () => void ask(t("artifact.deleteAsk", { title: meta?.artifact.title ?? "" }), { danger: true, confirmLabel: t("common.delete") }).then((ok) => { if (ok) void run(async () => (await remove({ artifactId: artifactId as any }), onClose())); })}] as MenuItem[])
      : []),
  ];
  const idx = versions.findIndex((v) => v.version === wanted);
  const older = idx >= 0 ? versions[idx + 1] : undefined;
  const newer = idx > 0 ? versions[idx - 1] : undefined;

  return (
    <section className="panel h-full" aria-label={meta?.artifact.title ?? t("artifact.output")}>
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2">
        <button className="btn-icon" aria-label={t("common.close")} title={t("artifact.closeEsc")} onClick={() => void leaveUnsaved().then((ok) => ok && onClose())}>
          <Icon name="x" size={17} />
        </button>
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
          <Icon name={KIND_ICON[kind] ?? "file"} size={15} />
        </span>
        <div className="ms-1 min-w-0 flex-1">
          <h2 className="truncate text-sm font-bold">{meta?.artifact.title ?? "…"}</h2>
          <div className="flex items-center gap-1.5">
            <span className="meta">{kindLabel(kind)}</span>
            {meta?.artifact.classification === "sensitive" && <span className="badge-warning">{t("artifact.sensitive")}</span>}
            {wanted !== current && <span className="badge">{t("artifact.olderVersion")}</span>}
          </div>
        </div>
        {versions.length > 1 && (
          <div className="flex items-center rounded-md border border-line" aria-label={t("artifact.versions")}>
            <button className="btn-icon h-8 w-8" disabled={!older || draft !== null} aria-label={t("artifact.older")} title={t("artifact.olderShort")} onClick={() => older && setVersion(older.version)}>
              <Icon name="next" size={15} />
            </button>
            <span className="num px-1 text-xs text-muted">
              {wanted}/{current}
            </span>
            <button className="btn-icon h-8 w-8" disabled={!newer || draft !== null} aria-label={t("artifact.newer")} title={t("artifact.newerShort")} onClick={() => newer && setVersion(newer.version === current ? null : newer.version)}>
              <Icon name="chevron" size={15} />
            </button>
          </div>
        )}
        {canEdit && (
          <div className="hidden items-center rounded-md bg-raised p-0.5 sm:flex" role="tablist" aria-label={t("artifact.view")}>
            <button role="tab" aria-selected={draft === null} className={`flex h-7 items-center gap-1 rounded px-2 text-xs ${draft === null ? "bg-surface font-medium shadow-sm" : "text-muted"}`} onClick={() => draft !== null && leaveEdit()}>
              <Icon name="eye" size={14} /> {t("artifact.preview")}
            </button>
            <button role="tab" aria-selected={draft !== null} className={`flex h-7 items-center gap-1 rounded px-2 text-xs ${draft !== null ? "bg-surface font-medium shadow-sm" : "text-muted"}`} onClick={() => draft === null && startEdit(doc)}>
              <Icon name="pencil" size={14} /> {t("common.edit")}
            </button>
          </div>
        )}
        {canEdit && draft === null && (
          <button className="btn-icon sm:hidden" aria-label={t("common.edit")} onClick={() => startEdit(doc)}>
            <Icon name="pencil" size={16} />
          </button>
        )}
        {downloads.length > 0 && <Menu label={busy ? t("artifact.preparing") : t("artifact.download")} icon="download" items={downloads.map((m) => (m === "divider" ? m : { ...m, disabled: !!busy }))} />}
        <Menu label={t("common.more")} items={more} />
      </header>
      {publishing && <PublishBox artifactId={artifactId} onClose={() => setPublishing(false)} />}

      {conflict && (
        <div className="shrink-0 px-3 pt-2" role="status">
          <div className="alert-warning flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 basis-60">
              {comparing
                ? t("artifact.conflictCompare", { n: current ?? "" })
                : t("artifact.conflict", { n: current ?? "" })}
            </p>
            {!comparing && (
              <button className="btn-secondary h-8" disabled={!latest} onClick={() => { setError(""); setCompared(latest!.version); }}>
                {t("artifact.compareWith", { n: current ?? "" })}
              </button>
            )}
            <button className="btn-ghost h-8" disabled={!latest} onClick={takeLatest}>
              {t("artifact.startFrom", { n: current ?? "" })}
            </button>
            {!latest && error && (
              <button className="btn-secondary h-8" onClick={() => { setError(""); setReload((n) => n + 1); }}>
                {t("artifact.reloadVersion", { n: current ?? "" })}
              </button>
            )}
          </div>
        </div>
      )}
      {(error || note || busy) && (
        <div className="shrink-0 px-3 pt-2">
          {error && <p className="alert-negative">{error}</p>}
          {note && !error && <p className="alert-info animate-fade">{note}</p>}
          {busy && <p className="alert-info animate-fade">{t("artifact.preparingFormat", { format: FORMAT_LABEL[busy as Format] ?? busy.toUpperCase() })}</p>}
        </div>
      )}

      <div ref={body} className="@container relative min-h-0 flex-1 bg-surface">
        {!doc && !error && <div className="grid h-full place-items-center text-sm text-faint">{t("artifact.opening")}</div>}
        {doc && kind === "table" && <TableView content={doc.content} />}
        {doc && kind === "app" && (
          <AppView artifactId={artifactId} version={doc.version} content={doc.content} canTest={canWrite && wanted === current} onAskEdit={onAskEdit && canWrite && wanted === current ? (part, file) => void sendEdit(part, file) : undefined} />
        )}
        {/* A new frame per version: Chromium leaves a sandboxed frame blank when its srcdoc changes while it loads (after every save). */}
        {doc && kind === "slides" && draft === null && <SlidesView content={doc.content} title={doc.title} />}
        {doc && kind !== "table" && kind !== "app" && kind !== "slides" && draft === null && <SandboxedFrame key={doc.version} title={doc.title} html={preview} className="h-full" />}
        {doc && draft !== null && (
          <div className={`grid h-full min-h-0 grid-cols-[minmax(0,1fr)] ${!visual || comparing ? "@3xl:grid-cols-2" : ""} ${comparing ? "grid-rows-2 @3xl:grid-rows-1" : "grid-rows-[minmax(0,1fr)]"}`}>
            {visual ? (
              <div className="min-h-0 min-w-0 @3xl:border-e @3xl:border-line">
                <EditorBoundary
                  key={session}
                  onFail={() => {
                    setRaw(true);
                    setNote(t("artifact.editorFailed"));
                  }}
                >
                  <Suspense fallback={<div className="grid h-full place-items-center text-sm text-faint">{t("artifact.openingEditor")}</div>}>
                    <VisualEditor ref={editor} source={draft} disabled={saving} onDirty={setChanged} />
                  </Suspense>
                </EditorBoundary>
              </div>
            ) : (
              <div className="flex min-h-0 min-w-0 flex-col bg-sunken @3xl:border-e @3xl:border-line">
                <p className="shrink-0 border-b border-line px-4 py-2 text-xs text-muted">
                  {kind === "html" ? t("artifact.htmlHint") : kind === "slides" ? t("artifact.slidesSourceHint") : t("artifact.markdownHint")}
                </p>
                <textarea
                  ref={textArea}
                  className="min-h-0 w-full flex-1 resize-none border-0 bg-sunken p-4 text-[14px] leading-7 outline-none"
                  dir="auto"
                  value={draft}
                  autoFocus
                  readOnly={saving}
                  onChange={(e) => setDraft(e.target.value)}
                  aria-label={t("artifact.textLabel")}
                />
              </div>
            )}
            {comparing ? (
              <div className="flex min-h-0 flex-col border-t border-line @3xl:border-t-0">
                <p className="meta shrink-0 px-4 pt-2">{t("artifact.readOnlyVersion", { n: latest!.version })}</p>
                {latestHtml !== null ? (
                  <SandboxedFrame key={latest!.version} title={t("artifact.version", { n: latest!.version })} html={latestHtml} className="min-h-0 flex-1" />
                ) : (
                  <textarea className="min-h-0 w-full flex-1 resize-none border-0 bg-surface p-4 text-[14px] leading-7 outline-none" dir="auto" readOnly value={latest!.content} aria-label={t("artifact.versionText", { n: latest!.version })} />
                )}
              </div>
            ) : kind === "slides" ? (
              <div className="hidden h-full min-h-0 @3xl:block">
                <SlidesView content={draft} title={t("artifact.preview")} />
              </div>
            ) : (
              !visual && <SandboxedFrame title={t("artifact.preview")} html={preview} className="hidden h-full @3xl:block" />
            )}
          </div>
        )}
      </div>

      {draft !== null && (
        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2">
          <button className="btn-primary" onClick={() => void save()} disabled={saving || (conflict ? !comparing || (!visual && draft === latest?.content) : !dirty)}>
            {saving ? t("artifact.savingShort") : t("artifact.saveAs", { n: (current ?? 0) + 1 })}
          </button>
          <button className="btn-ghost" onClick={leaveEdit} disabled={saving}>
            {t("common.cancel")}
          </button>
          {onAskEdit && !comparing && (
            // Mouse down keeps the editor's selection (the button would take the focus).
            <button className="btn-secondary" onMouseDown={(e) => e.preventDefault()} onClick={askEdit} disabled={saving} title={t("editAsk.hint")}>
              <Icon name="bot" size={15} /> {t("editAsk.button")}
            </button>
          )}
                    <span className="meta ms-auto">{dirty ? t("artifact.unsaved") : t("artifact.noChanges")}</span>
        </footer>
      )}

      {details && doc && (
        <footer className="shrink-0 animate-fade space-y-1 border-t border-line px-4 py-3 text-xs text-muted">
          <div>
            {t("artifact.versionOf", { n: doc.version, total: current ?? "" })} · {formatDate(versions.find((v) => v.version === doc.version)?.createdAt ?? Date.now())} · {tn("count.sources", meta?.artifact.sourceCount ?? 0)}
          </div>
          {versions.find((v) => v.version === doc.version)?.note && <div>{t("artifact.note", { note: versions.find((v) => v.version === doc.version)?.note ?? "" })}</div>}
          <div className="truncate text-faint" dir="ltr">
            sha256 {doc.sha256}
          </div>
        </footer>
      )}
    </section>
  );
}

const normAr = (x: string) => x.toLowerCase().replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");

/** A table output: search across all cells, click a column to sort (numbers as numbers). */
function TableView({ content }: { content: string }) {
  const table = useMemo(() => {
    try {
      return JSON.parse(content) as { columns: string[]; rows: unknown[][] };
    } catch {
      return { columns: [], rows: [] };
    }
  }, [content]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const cell = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const rows = useMemo(() => {
    const needle = normAr(q.trim());
    let out = needle ? table.rows.filter((r) => normAr(r.map(cell).join(" ")).includes(needle)) : table.rows;
    if (sort) {
      const num = (v: unknown) => {
        const n = typeof v === "number" ? v : parseFloat(cell(v).replace(/[,\s]/g, ""));
        return Number.isFinite(n) ? n : null;
      };
      out = [...out].sort((a, b) => {
        const x = a[sort.col], y = b[sort.col];
        const nx = num(x), ny = num(y);
        return (nx !== null && ny !== null ? nx - ny : cell(x).localeCompare(cell(y), "ar")) * sort.dir;
      });
    }
    return out;
  }, [table, q, sort]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-rule px-3 py-2">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line px-2.5 focus-within:border-primary">
          <Icon name="search" size={14} className="text-faint" />
          <input className="min-w-0 flex-1 bg-transparent text-sm outline-none" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("artifact.searchTable")} aria-label={t("artifact.searchTableLabel")} />
        </div>
        <span className="meta num shrink-0">
          {rows.length === table.rows.length ? tn("count.rows", table.rows.length) : t("artifact.rowsOf", { shown: rows.length, total: table.rows.length })}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-sunken">
            <tr>
              {table.columns.map((c, i) => (
                <th key={i} className="th p-0">
                  <button
                    className="flex w-full items-center gap-1 px-3 py-2 text-start hover:bg-active"
                    onClick={() => setSort((s) => (s?.col === i ? (s.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 }))}
                    aria-sort={sort?.col === i ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
                    title={t("artifact.sortHint")}
                  >
                    {c}
                    {sort?.col === i && <Icon name={sort.dir === 1 ? "up" : "down"} size={12} />}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-rule">
                {table.columns.map((_, j) => (
                  <td key={j} className="td">
                    {cell(r[j])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-4 text-center text-sm text-muted">{t("artifact.noResultsFor", { q })}</p>}
      </div>
    </div>
  );
}

/** The outputs of one space, with the side panel. */
export function OutputsTab({ space, spaces }: { space: SpaceInfo; spaces: SpaceInfo[] }) {
  const list = useQuery(api.artifacts.list, { spaceId: space._id as any });
  const transfers = useQuery(api.artifacts.transfers, space.canManage ? { spaceId: space._id as any } : "skip");
  const decide = useMutation(api.artifacts.decideTransfer);
  const remove = useMutation(api.artifacts.remove);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState("");
  return (
    <div>
      <div className="space-y-3">
        {error && <p className="alert-negative">{error}</p>}
        {transfers && transfers.length > 0 && (
          <div className="card space-y-2 p-3">
            <div className="text-sm font-bold">{t("artifact.transfers")}</div>
            {transfers.map((tr) => (
              <div key={tr._id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="flex-1">
                  {t("artifact.transferLine", { title: tr.artifactTitle, space: say(tr.toSpaceName), by: tr.requestedByName })}
                </span>
                <button className="btn-primary" onClick={() => decide({ transferId: tr._id as any, approve: true }).catch((e) => setError(errorText(e)))}>
                  {t("artifact.approve")}
                </button>
                <button className="btn-ghost" onClick={() => decide({ transferId: tr._id as any, approve: false }).catch((e) => setError(errorText(e)))}>
                  {t("artifact.reject")}
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="card divide-y divide-rule">
          {list?.map((a) => (
            <div key={a._id} className={`flex items-center gap-2 p-3 text-sm ${openId === a._id ? "bg-raised" : ""}`}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
                <Icon name={KIND_ICON[a.kind] ?? "file"} size={15} />
              </span>
              <button className="flex-1 text-start" onClick={() => setOpenId(a._id)}>
                <div className="font-medium">{a.title}</div>
                <div className="text-xs text-muted">
                  {kindLabel(a.kind)} · {t("artifact.version", { n: a.currentVersion })} · {formatDate(a.updatedAt)}
                </div>
              </button>
              {space.canWrite && (
                <button className="btn-ghost text-xs" onClick={() => void ask(t("artifact.deleteAsk", { title: a.title }), { danger: true, confirmLabel: t("common.delete") }).then((ok) => { if (ok) void remove({ artifactId: a._id as any }).catch((e) => setError(errorText(e))); })}>
                  {t("common.delete")}
                </button>
              )}
            </div>
          ))}
          {list?.length === 0 && (
            <div className="p-3">
              <EmptyState icon="file" title={t("artifact.empty")}>
                {t("artifact.emptyBody")}
              </EmptyState>
            </div>
          )}
        </div>
      </div>
      {openId && <ArtifactDock key={openId} artifactId={openId} spaces={spaces} onClose={() => setOpenId(null)} mode="overlay" />}
    </div>
  );
}
