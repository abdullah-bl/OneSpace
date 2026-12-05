// The document editor for people who don't write Markdown (plans/19): they see the document and a
// toolbar; what's saved is still Markdown (document.ts). Loaded only when someone edits.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { Extension, type Editor, type NodeViewRenderer } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Icon, type IconName } from "../icons";
import { renderAnswer } from "../markdown";
import { t } from "../i18n";
import { askText, tell } from "../ui";
import { draftSource, openDocument, saveDocument, unchanged, type OpenDocument } from "./document";
import { editorExtensions } from "./extensions";
import { docJson, safeHref } from "./model";
import { tidyPastedTables } from "./paste";
import "./editor.css";

export type VisualEditorHandle = {
  /** The document as edited, as Markdown. Throws (SaveError) rather than returning something else. */
  result: () => { markdown: string; lossy: boolean };
  /** The document as Markdown without the checks, for fixing by hand when `result` refuses. */
  draft: () => string;
  /**
   * «عدّل بالمساعد» (plans/21 §7): the selected text, and the exact saved source of the blocks it
   * touches (null once something was edited: then the blocks no longer match the saved text).
   */
  selection: () => { text: string; source: string | null } | null;
};

type Props = { source: string; disabled?: boolean; onDirty: (dirty: boolean) => void };

const DATA_IMAGE = /^!\[([^\]]*)\]\((data:image\/(?:png|jpe?g|gif|webp|svg\+xml)[;,][^)\s]+)\)$/i;

/** A locked part: a chart shows as the chart, anything else as safe text. Never as live HTML. */
function keptView(kept: Map<string, string>): NodeViewRenderer {
  return ({ node }) => {
    const raw = kept.get(String(node.attrs.id)) ?? "";
    const dom = document.createElement("div");
    dom.className = "doc-kept";
    dom.contentEditable = "false";
    dom.dataset.keep = String(node.attrs.id);
    const label = document.createElement("p");
    label.className = "doc-kept-label";
    const body = document.createElement("div");
    const image = DATA_IMAGE.exec(raw.trim());
    if (image) {
      label.textContent = t("editor.keptImage");
      const img = document.createElement("img");
      img.src = image[2]!;
      img.alt = image[1]!;
      body.append(img);
    } else {
      label.textContent = t("editor.keptPart");
      body.inert = true;
      if (/^\s*</.test(raw)) {
        // HTML: its words only. A parsed document runs and loads nothing.
        body.textContent = new DOMParser().parseFromString(raw, "text/html").body.textContent?.trim() || t("editor.htmlElement");
      } else {
        const html = renderAnswer(raw, new Set()).trim();
        if (html) body.innerHTML = html;
        else body.textContent = raw; // a link's definition shows as nothing
      }
    }
    dom.append(label, body);
    return { dom, ignoreMutation: () => true };
  };
}

/** Arabic or Latin, as the Word export decides it: by the majority of the letters. */
function directionOf(text: string): "rtl" | "ltr" {
  const prose = text.replace(/\]\([^)]*\)/g, "]").slice(0, 20_000);
  const ar = prose.match(/[֐-ࣿ]/g)?.length ?? 0;
  const latin = prose.match(/[A-Za-z]/g)?.length ?? 0;
  return latin > ar ? "ltr" : "rtl";
}

/**
 * A paragraph in the other language runs its own way. One with no letters (a number, an empty line)
 * stays on the document's side, and so do table cells, as in the preview.
 */
function paragraphDirection(dir: "rtl" | "ltr") {
  return Extension.create({
    name: "paragraphDirection",
    addProseMirrorPlugins: () => [
      new Plugin({
        props: {
          decorations(state) {
            const found: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name === "table") return false;
              if (!node.isTextblock || node.type.name === "codeBlock") return true;
              const first = /[A-Za-z\u0590-\u08FF]/.exec(node.textContent)?.[0];
              if (first) {
                const own = /[A-Za-z]/.test(first) ? "ltr" : "rtl";
                if (own !== dir) found.push(Decoration.node(pos, pos + node.nodeSize, { dir: own }));
              }
              return false;
            });
            return DecorationSet.create(state.doc, found);
          },
        },
      }),
    ],
  });
}

/** Text copied from a chat answer is Markdown: pasted as the formatting it stands for. */
function pastedMarkdown(editor: Editor, text: string): boolean {
  if (editor.isActive("table") || editor.isActive("codeBlock")) return false;
  const parsed = openDocument(text);
  if (!parsed.parts.length || parsed.kept.size) return false;
  const formatted = parsed.parts.some((p) => p.block.t !== "p" || p.block.spans.some((s) => s.b || s.href || s.code || s.x));
  if (!formatted) return false;
  const { content } = editor.schema.nodeFromJSON(docJson(parsed.parts.map((p) => p.block)));
  editor.view.dispatch(editor.state.tr.replaceSelection(Slice.maxOpen(content)).scrollIntoView());
  return true;
}

const VisualEditor = forwardRef<VisualEditorHandle, Props>(function VisualEditor({ source, disabled, onDirty }, handle) {
  const [doc] = useState<OpenDocument>(() => openDocument(source));
  const [notice, setNotice] = useState("");
  const dirty = useRef(onDirty);
  dirty.current = onDirty;
  const locked = useRef(!!disabled);
  locked.current = !!disabled;
  const self = useRef<Editor | null>(null);
  const [setup] = useState(() => {
    const dir = directionOf(doc.text);
    return { dir, extensions: [...editorExtensions({ kept: doc.kept, keptView: keptView(doc.kept) }), paragraphDirection(dir)] };
  });
  const editor = useEditor({
    extensions: setup.extensions,
    content: doc.json,
    autofocus: "start",
    injectCSS: true,
    editorProps: {
      attributes: { class: "doc-editor", dir: setup.dir, role: "textbox", "aria-multiline": "true", "aria-label": t("editor.ariaEditor") },
      // While saving, shortcuts (Ctrl+B, Tab…) change nothing either.
      handleKeyDown: () => locked.current,
      transformPastedHTML: tidyPastedTables,
      handlePaste: (view, event) => {
        if (locked.current) return true;
        const data = event.clipboardData;
        if (!data) return false;
        const html = data.getData("text/html");
        const text = data.getData("text/plain");
        const image = /<img\b/i.test(html) || [...data.files].some((f) => f.type.startsWith("image/"));
        setNotice(image ? t("editor.noPasteImages") : "");
        if (self.current?.isActive("table") && !/<table/i.test(html)) {
          // A cell is one line. Pasted as blocks, the second line would land on the next cell's text.
          const words = text || new DOMParser().parseFromString(html, "text/html").body.textContent || "";
          view.dispatch(view.state.tr.insertText(words.replace(/\s+/g, " ").trim()).scrollIntoView());
          return true;
        }
        return !html && !!text && !!self.current && pastedMarkdown(self.current, text);
      },
      handleDrop: (view, event, slice) => {
        if ([...(event.dataTransfer?.files ?? [])].length) {
          event.preventDefault();
          setNotice(t("editor.noDropFiles"));
          return true;
        }
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!at) return false;
        const $at = view.state.doc.resolve(at.pos);
        const intoCell = Array.from({ length: $at.depth + 1 }, (_, d) => $at.node(d).type.name).includes("table");
        if (!intoCell || (slice.content.childCount <= 1 && slice.content.firstChild?.type.name !== "table" && (slice.content.firstChild?.isTextblock || slice.content.firstChild?.isInline))) return false;
        event.preventDefault();
        setNotice(t("editor.cellOneLine"));
        return true;
      },
    },
    onUpdate: ({ editor }) => dirty.current(!unchanged(doc, editor.getJSON())),
  });
  self.current = editor;

  useEffect(() => {
    editor?.setEditable(!disabled, false);
  }, [editor, disabled]);

  useImperativeHandle(
    handle,
    () => ({
      result: () => (editor ? saveDocument(doc, editor.getJSON()) : { markdown: source, lossy: false }),
      draft: () => (editor ? draftSource(doc, editor.getJSON()) : source),
      selection: () => {
        if (!editor) return null;
        const { from, to, empty } = editor.state.selection;
        if (empty) return null;
        const text = editor.state.doc.textBetween(from, to, "\n").trim();
        if (!text) return null;
        if (!unchanged(doc, editor.getJSON())) return { text, source: null };
        // Unedited, top-level block i is the document's part i: their source is the saved text itself.
        let first = -1;
        let last = -1;
        editor.state.doc.forEach((node, offset, index) => {
          if (offset + node.nodeSize > from && offset < to) {
            if (first < 0) first = index;
            last = index;
          }
        });
        const a = doc.parts[first];
        const b = doc.parts[last];
        if (!a || !b) return { text, source: null };
        const at = (i: number) => (doc.at ? doc.at[i]! : i);
        const src = doc.source.slice(at(a.start), at(b.end)).trim();
        return { text, source: src || null };
      },
    }),
    [editor, doc, source],
  );

  if (!editor) return null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <Toolbar editor={editor} disabled={!!disabled} />
      {notice && (
        <p className="shrink-0 bg-warning-soft px-3 py-1.5 text-xs text-warning" role="status">
          {notice}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto bg-surface">
        <EditorContent editor={editor} className="h-full" />
      </div>
    </div>
  );
});
export default VisualEditor;

function Tool({ icon, label, run, on, disabled, children }: { icon?: IconName; label: string; run: () => void; on?: boolean; disabled?: boolean; children?: ReactNode }) {
  return (
    <button
      type="button"
      className={`flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-xs disabled:opacity-30 ${on ? "bg-primary-soft text-primary" : "text-ink hover:bg-active"}`}
      aria-label={label}
      title={label}
      aria-pressed={on}
      disabled={disabled}
      // The selection stays in the document.
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  );
}

const Gap = () => <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden="true" />;

function Toolbar({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      undo: e.can().undo(),
      redo: e.can().redo(),
      level: e.isActive("heading") ? Number(e.getAttributes("heading").level) : 0,
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      bullets: e.isActive("bulletList"),
      numbers: e.isActive("orderedList"),
      tasks: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
      table: e.isActive("table"),
      item: e.isActive("taskItem") ? "taskItem" : "listItem",
      inList: e.isActive("listItem") || e.isActive("taskItem"),
      header: e.isActive("tableHeader"),
    }),
  });
  const go = () => editor.chain().focus();

  const setLink = async () => {
    const { from, to } = editor.state.selection;
    const answer = await askText(t("editor.linkAddress"), String(editor.getAttributes("link").href ?? ""), { confirmLabel: t("editor.addLink"), maxLength: 4000 });
    if (!answer) return;
    const href = /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(answer) ? `https://${answer}` : answer;
    if (!safeHref(href)) return void tell(t("editor.badLink"));
    if (from === to && !editor.isActive("link")) go().setTextSelection(from).insertContent({ type: "text", text: answer, marks: [{ type: "link", attrs: { href } }] }).run();
    else go().setTextSelection({ from, to }).extendMarkRange("link").setLink({ href }).run();
  };

  return (
    // While saving, nothing changes: what's on screen is what was sent.
    <fieldset disabled={disabled} className="m-0 min-w-0 shrink-0 border-0 border-b border-line bg-surface p-0">
      <div className="flex items-center gap-0.5 overflow-x-auto px-2 py-1.5 [scrollbar-width:none]" role="toolbar" aria-label={t("editor.toolbar")}>
        <Tool icon="undo" label={t("editor.undo")} disabled={!s.undo} run={() => go().undo().run()} />
        <Tool icon="redo" label={t("editor.redo")} disabled={!s.redo} run={() => go().redo().run()} />
        <Gap />
        <select
          className="h-8 shrink-0 rounded-md border border-line bg-surface px-2 text-xs"
          aria-label={t("editor.textType")}
          value={s.level}
          disabled={s.table}
          onChange={(e) => {
            const level = Number(e.target.value);
            if (level) go().setHeading({ level: level as 1 }).run();
            else go().setParagraph().run();
          }}
        >
          <option value={0}>{t("editor.paragraph")}</option>
          <option value={1}>{t("editor.heading1")}</option>
          <option value={2}>{t("editor.heading2")}</option>
          <option value={3}>{t("editor.heading3")}</option>
          {s.level > 3 && <option value={s.level}>{t("editor.headingN", { n: s.level })}</option>}
        </select>
        <Gap />
        <Tool icon="bold" label={t("editor.bold")} on={s.bold} run={() => go().toggleBold().run()} />
        <Tool icon="italic" label={t("editor.italic")} on={s.italic} run={() => go().toggleItalic().run()} />
        <Tool icon="strike" label={t("editor.strike")} on={s.strike} run={() => go().toggleStrike().run()} />
        <Gap />
        <Tool icon="bullets" label={t("editor.bullets")} on={s.bullets} disabled={s.table} run={() => go().toggleBulletList().run()} />
        <Tool icon="numbers" label={t("editor.numbers")} on={s.numbers} disabled={s.table} run={() => go().toggleOrderedList().run()} />
        <Tool icon="tasks" label={t("editor.tasks")} on={s.tasks} disabled={s.table} run={() => go().toggleTaskList().run()} />
        {s.inList && (
          <>
            <Tool icon="indent" label={t("editor.indent")} run={() => go().sinkListItem(s.item).run()} />
            <Tool icon="outdent" label={t("editor.outdent")} run={() => go().liftListItem(s.item).run()} />
          </>
        )}
        <Gap />
        <Tool icon="link" label={s.link ? t("editor.editLink") : t("editor.link")} on={s.link} run={() => void setLink()} />
        {s.link && <Tool icon="x" label={t("editor.removeLink")} run={() => go().extendMarkRange("link").unsetLink().run()} />}
        <Tool icon="table" label={t("editor.insertTable")} on={s.table} disabled={s.table || s.inList} run={() => go().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
        <Tool icon="quote" label={t("editor.quote")} on={s.quote} disabled={s.table} run={() => go().toggleBlockquote().run()} />
        <Tool icon="rule" label={t("editor.rule")} disabled={s.table || s.inList} run={() => go().setHorizontalRule().run()} />
      </div>
      {s.table && (
        <div className="flex animate-fade items-center gap-0.5 overflow-x-auto border-t border-line bg-sunken px-2 py-1 [scrollbar-width:none]" role="toolbar" aria-label={t("editor.table")}>
          <Tool icon="plus" label={t("editor.rowBelow")} run={() => go().addRowAfter().run()}>{t("editor.rowBelow")}</Tool>
          <Tool icon="plus" label={t("editor.rowAbove")} disabled={s.header} run={() => go().addRowBefore().run()}>{t("editor.rowAbove")}</Tool>
          <Tool icon="plus" label={t("editor.colAfter")} run={() => go().addColumnAfter().run()}>{t("editor.colAfter")}</Tool>
          <Tool icon="plus" label={t("editor.colBefore")} run={() => go().addColumnBefore().run()}>{t("editor.colBefore")}</Tool>
          <Gap />
          <Tool label={t("editor.deleteRow")} run={() => go().deleteRow().run()}>{t("editor.deleteRow")}</Tool>
          <Tool label={t("editor.deleteCol")} run={() => go().deleteColumn().run()}>{t("editor.deleteCol")}</Tool>
          <Tool label={t("editor.deleteTable")} run={() => go().deleteTable().run()}>{t("editor.deleteTable")}</Tool>
        </div>
      )}
    </fieldset>
  );
}
