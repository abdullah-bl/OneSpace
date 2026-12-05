import { internal } from "../_generated/api";
import { keyed, msg } from "../lib/say";
import type { AppTool } from "./types";

type Args = {
  title: string;
  kind: "markdown" | "html" | "table" | "slides";
  content?: string;
  table?: { columns: string[]; rows: (string | number | boolean | null)[][] };
  sources?: { type: "file" | "recordSet" | "artifact"; id: string }[];
  spaceId?: string;
};

/** Saves an output in the side panel. Where it is saved follows its sources (artifacts.ts). */
export const create_artifact: AppTool<Args> = {
  name: "create_artifact",
  label: "يُنشئ مخرجاً…",
  description:
    "Create an output shown in the side panel: a Markdown document, an HTML page (rendered sandboxed: no network, and its own <script> doesn't run), a table, or a slide deck. " +
    "For a presentation (عرض تقديمي، شرائح) use kind=slides: Markdown, slides separated by a line containing only ---, each slide starting with a # or ## heading, " +
    "a few short bullets per slide (not paragraphs). Presenter notes for a slide go after a line starting \"ملاحظات:\". The user presents it full screen from the panel " +
    "and can download it as PowerPoint. Raw HTML in slides is shown as text. " +
    "Every table in an output is interactive automatically: a search box, sortable columns and a row count. So for a searchable or sortable page of data, " +
    "make a table output (or an HTML page with a <table>) — never paste page code into the chat. For a whole spreadsheet, use python to write the HTML/CSV to /output (and save to keep it). " +
    "List the files/record sets/artifacts it was built from in `sources`; it is saved in their space (or the user's personal space). " +
    "Outputs are not official documents: certificates are only produced with fill_template. " +
    "Anything people must answer, fill in, choose or compute (a quiz, placement test, survey, registration, calculator) is NOT an output: its scripts don't run here. " +
    "Build it as an app with write_app (it runs its own JavaScript and server-side handlers), test it with test_app, then publish_output.",
  requiresConfirmation: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["title", "kind"],
    properties: {
      title: { type: "string", maxLength: 200 },
      kind: { type: "string", enum: ["markdown", "html", "table", "slides"] },
      content: { type: "string", description: "Markdown or HTML text (kind markdown/html), or the slides' Markdown (kind slides)." },
      table: {
        type: "object",
        description: "For kind=table.",
        additionalProperties: false,
        required: ["columns", "rows"],
        properties: {
          columns: { type: "array", items: { type: "string" } },
          rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "boolean", "null"] } } },
        },
      },
      sources: {
        type: "array",
        items: { type: "object", additionalProperties: false, required: ["type", "id"], properties: { type: { type: "string", enum: ["file", "recordSet", "artifact"] }, id: { type: "string" } } },
      },
      spaceId: { type: "string", description: "Optional target space; must be the sources' space or the personal space." },
    },
  },
  async run(t, args) {
    const content = args.kind === "table" ? (args.table ?? args.content) : args.content;
    if (typeof content === "string" ? !content.trim() : !content) throw new Error("المخرج فارغ: اكتب محتواه كاملاً");
    const sources = Array.isArray(args.sources) ? args.sources.map((s) => ({ type: s.type, id: String(s.id) })) : undefined;
    const r = await t.ctx.runMutation(internal.artifacts.createForUser, {
      userId: t.userId,
      scopeSpaceIds: t.scopeSpaceIds,
      threadId: t.threadId,
      title: String(args.title ?? ""),
      kind: args.kind,
      content: content ?? "",
      sources,
      spaceId: args.spaceId,
    });
    return {
      content: `أُنشئ المخرج "${args.title}" (النسخة 1)${r.classification === "sensitive" ? "، وهو مبني على مساحة حسّاسة فيبقى فيها" : ""}. artifactId=${r.artifactId}`,
      display: keyed(msg(r.classification === "sensitive" ? "srv.create_artifact.createdSensitive" : "srv.create_artifact.created", { title: String(args.title) })),
      artifactIds: [r.artifactId],
      spaceIds: [r.spaceId],
      data: { artifactId: r.artifactId },
      undo: { deleteArtifacts: [r.artifactId] },
    };
  },
};
