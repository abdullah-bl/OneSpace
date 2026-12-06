// plans/22: every key in the Arabic dictionary exists in English (so nothing ships half
// translated without a failing test), English has no keys of its own, the {placeholders} match,
// and t()/tn() fall back to Arabic and pick plural forms by the language's rules. Step 2: no screen
// holds Arabic text of its own. Step 3: server text carries a key and is worded for the reader.

import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ar } from "../src/i18n/ar";
import { en } from "../src/i18n/en";
import { getLang, say, setLang, t, tn, toolLabel } from "../src/i18n";
import { arabic, keyed, msg, unkey, wordIn } from "../src/i18n/msg";
import { tools } from "../onebase/tools";
import ts from "typescript";

// Arabic has plural forms English doesn't use; English needs `.one` and `.other` of each count.
const ARABIC_ONLY_PLURAL = /\.(zero|two|few|many)$/;
const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("dictionaries", () => {
  const arKeys = Object.keys(ar);
  const enKeys = new Set(Object.keys(en));

  test("every Arabic key exists in English", () => {
    const missing = arKeys.filter((k) => !ARABIC_ONLY_PLURAL.test(k) && !enKeys.has(k));
    expect(missing).toEqual([]);
  });

  test("English has no key Arabic lacks", () => {
    expect([...enKeys].filter((k) => !(k in ar))).toEqual([]);
  });

  test("a count in Arabic has its English .one and .other", () => {
    const bases = new Set(arKeys.filter((k) => ARABIC_ONLY_PLURAL.test(k) || k.endsWith(".other")).map((k) => k.replace(/\.\w+$/, "")));
    for (const b of bases) {
      expect(enKeys.has(`${b}.one`)).toBe(true);
      expect(enKeys.has(`${b}.other`)).toBe(true);
    }
  });

  test("the {placeholders} are the same in both", () => {
    const differ = [...enKeys].filter((k) => !/\.(one|other)$/.test(k) && vars((en as Record<string, string>)[k]!).join() !== vars((ar as Record<string, string>)[k]!).join());
    expect(differ).toEqual([]);
  });

  test("no «مقاطع/مقطع» on screen", () => {
    expect(Object.values(ar).filter((s) => /مقاطع|مقطع/.test(s))).toEqual([]);
  });

  test("English text has no Arabic letters", () => {
    expect(Object.entries(en).filter(([, s]) => /[؀-ۿ]/.test(s))).toEqual([]);
  });
});

describe("t and tn", () => {
  const before = getLang();
  afterAll(() => setLang(before));

  test("fill vars and follow the language", () => {
    setLang("ar");
    expect(t("chat.newIn", { space: "الموارد" })).toBe("محادثة جديدة في الموارد");
    setLang("en");
    expect(t("chat.newIn", { space: "HR" })).toBe("New chat in HR");
  });

  test("plural forms by each language's rules", () => {
    setLang("ar");
    expect([1, 2, 3, 11, 100].map((n) => tn("count.files", n))).toEqual(["ملف واحد", "ملفين", "3 ملفات", "11 ملفاً", "100 ملف"]);
    setLang("en");
    expect([1, 2, 1000].map((n) => tn("count.files", n))).toEqual(["1 file", "2 files", "1,000 files"]);
  });
});

// ---- Step 2: screens hold no Arabic text of their own ----

/**
 * Arabic that must stay in a screen's code, by file and the line's text. Keep it short: each is
 * something people type (matched as typed) or a name shown in its own script.
 */
const ARABIC_ALLOWED: [file: string, line: RegExp, why: string][] = [
  ["App.tsx", /"العربية"/, "the language's own name on the language switch"],
  ["AdminConsole.tsx", /"العربية"/, "the language's own name on the workspace language switch"],
  ["ChatView.tsx", /المساعد|مساعد/, "«@المساعد» typed by people calls the assistant (same rule as the server)"],
  ["CommandPalette.tsx", /\.replace\(\//, "folds Arabic letters in what people type into search"],
  ["HelpView.tsx", /\.replace\(\//, "folds Arabic letters in what people type into search"],
  ["ArtifactPanel.tsx", /const normAr/, "folds Arabic letters in what people type into table search"],
  ["ListView.tsx", /DONE_RE|split\(\/\[،/, "«منجزة» and the Arabic comma, typed by people in a list"],
  ["slides.ts", /const NOTES/, "«ملاحظات:» typed by people starts presenter notes"],
  ["paste.ts", /join\("، "\)/, "joins pasted table cells into document text, not screen text"],
];

const ARABIC = /[؀-ۿ]/;

function codeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "i18n" ? [] : codeFiles(p);
    return /\.tsx?$/.test(n) && !n.endsWith(".d.ts") ? [p] : [];
  });
}

/** The file's lines with comments blanked (block comments keep their line breaks). */
function withoutComments(src: string): string[] {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
    .split("\n")
    .map((l) => l.replace(/(^|[^:"'`\\])\/\/.*$/, "$1"));
}

describe("screens", () => {
  const SRC = join(import.meta.dir, "../src");

  test("no screen code holds Arabic text outside comments (the dictionaries hold it)", () => {
    const found: string[] = [];
    for (const file of codeFiles(SRC)) {
      const name = file.split("/").pop()!;
      withoutComments(readFileSync(file, "utf8")).forEach((line, i) => {
        if (!ARABIC.test(line)) return;
        if (ARABIC_ALLOWED.some(([f, re]) => f === name && re.test(line))) return;
        found.push(`${relative(SRC, file)}:${i + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
    expect(found).toEqual([]);
  });

  test("the allowlist has no stale entries", () => {
    const files = codeFiles(SRC);
    for (const [f, re] of ARABIC_ALLOWED) {
      const file = files.find((p) => p.endsWith(`/${f}`));
      expect(file).toBeDefined();
      expect(withoutComments(readFileSync(file!, "utf8")).some((l) => ARABIC.test(l) && re.test(l))).toBe(true);
    }
  });
});

// ---- Step 3: server text as a key and its values ----

describe("server text", () => {
  const before = getLang();
  afterAll(() => setLang(before));

  test("a keyed message reads in either language; what people wrote stays as written", () => {
    const m = msg("note.taskAssigned", { title: "تقرير الربع" });
    expect(wordIn("ar", m)).toBe("أُسندت إليك مهمة: تقرير الربع");
    expect(wordIn("en", m)).toBe("A task was assigned to you: تقرير الربع");
    setLang("en");
    expect(say(m)).toBe("A task was assigned to you: تقرير الربع");
    setLang("ar");
    expect(say(m)).toBe("أُسندت إليك مهمة: تقرير الربع");
  });

  test("values may be messages, and counts take the language's plural", () => {
    const m = msg("note.agentWaiting", { agent: msg("note.theAgent"), n: 3 });
    expect(wordIn("ar", m)).toBe("الوكيل ينتظر موافقتك على 3 إجراءات");
    expect(wordIn("en", m)).toBe("The agent is waiting for your approval on 3 actions");
    expect(wordIn("en", msg("taskLine.status", { from: msg("taskLine.status.new"), to: msg("taskLine.status.done") }))).toBe("Status: New → Done");
  });

  test("a keyed error keeps its Arabic first (logs, tests, the model) and reads in the reader's language", () => {
    const text = keyed(msg("refuse.maxPinned", { n: 20 }));
    expect(text.startsWith("يمكن تثبيت 20 محادثة على الأكثر")).toBe(true);
    expect(unkey(`${text}\n    at handler (chat.ts:1:1)`).msg?.key).toBe("refuse.maxPinned");
    setLang("en");
    expect(say(text)).toBe("You can pin at most 20 chats");
    expect(say("نص كتبه الخادم قبل المفاتيح")).toBe("نص كتبه الخادم قبل المفاتيح");
  });

  test("an old notification without a key shows its stored text; a new one is worded when read", () => {
    // What NotificationBell shows: say(titleMsg ?? title).
    const old = { title: "مهمة جديدة: قديمة", titleMsg: null };
    const fresh = { title: arabic(msg("note.taskNew", { title: "جديدة" })), titleMsg: msg("note.taskNew", { title: "جديدة" }) };
    setLang("en");
    expect(say(old.titleMsg ?? old.title)).toBe("مهمة جديدة: قديمة");
    expect(say(fresh.titleMsg ?? fresh.title)).toBe("New task: جديدة");
    expect(fresh.title).toBe("مهمة جديدة: جديدة");
  });

  test("the stopped-before-start notice is recognised by its key, and by its Arabic on old rows", () => {
    expect(arabic(msg("turn.stoppedBeforeStart"))).toBe("أوقفتَ الإجابة قبل أن تبدأ");
    expect(unkey(keyed(msg("turn.stoppedBeforeStart"))).msg?.key).toBe("turn.stoppedBeforeStart");
  });

  test("every tool's running label has a key, worded the same as the tool's own label in Arabic", () => {
    for (const tool of Object.values(tools)) {
      expect((ar as Record<string, string>)[`tool.${tool.name}`]).toBe(tool.label);
      setLang("en");
      expect(ARABIC.test(toolLabel(tool.name, tool.label))).toBe(false);
    }
    expect(toolLabel("made_by_someone", "يعمل…")).toBe("يعمل…");
  });
});

// ---- Step 3: no new server text a person reads stays Arabic-only ----
//
// Every Arabic string literal in app/onebase is either a dictionary key now, or text only the model
// (or a visitor without an account, or a stored record) reads. Model-only text is told apart in
// three ways, and anything else fails here:
//  1. by its place in the code: a regex or text matching (`.replace`, `.includes`, `===`, `case`),
//     a tool's `description`/`parameters`, a `content` the model reads, a tool's `label` (worded by
//     its `tool.<name>` key), or a constant named as a prompt (…PROMPT, …NOTE, …NUDGE, …RULE, …HINT);
//  2. by its file, when the whole file speaks to the model or to visitors (MODEL_FILES);
//  3. by a count per file of what is left in files that mix both (MODEL_TEXT_LEFT): refusals the
//     model reads to correct its call, tool results, prompt lines inside code, names stored in the
//     database. A new Arabic literal raises its file's count and fails: key it if a person reads it
//     (msg/keyed, src/i18n/parts/srv*.ts), or raise the count if only the model does.

const MODEL_FILES: Record<string, string> = {
  "lib/arabic.ts": "folds Arabic letters and digits in what people type, for search",
  "router.ts": "the router's prompt and the agent list it reads",
  "lib/platformSkills.ts": "built-in skills: instructions for the model",
  "lib/chatSummary.ts": "the summary prompt; the screen titles its sections from the dictionaries",
  "tools/validate.ts": "what the model must fix in its call",
  "lib/paths.ts": "plans/20 path refusals the model reads (refusalFor)",
  "workspaceTree.ts": "the path tree as the model lists it",
  "publicationsHttp.ts": "public pages for visitors, who have no account language",
  "pageLive.ts": "replies to a published page's own script, for its visitors",
};

// prettier-ignore
const MODEL_TEXT_LEFT: Record<string, number> = {
  "admin.ts": 4, "agentDrafts.ts": 6, "agentMembers.ts": 6, "agents.ts": 14, "analysis.ts": 6, "apps.ts": 59,
  "artifacts.ts": 26, "auth.config.ts": 1, "chat.ts": 122, "connectorAuth.ts": 6, "dataSources.ts": 32,
  "decisions.ts": 16, "delegations.ts": 29, "documents.ts": 2, "documentsHttp.ts": 5, "http.ts": 4,
  "lasting.ts": 25, "lib/appBundle.ts": 2, "lib/appFiles.ts": 16, "lib/appHandler.ts": 8, "lib/browserTest.ts": 6,
  "lib/chunk.ts": 2, "lib/connectorTools.ts": 20, "lib/delegationRules.ts": 2, "lib/docxTemplate.ts": 5,
  "lib/extract.ts": 5, "lib/inputLimit.ts": 1, "lib/levels.ts": 1, "lib/oauth.ts": 1,
  "lib/sandboxClient.ts": 3, "lib/skillImport.ts": 2, "lib/sourceQuery.ts": 6, "lib/tabular.ts": 14,
  "lists.ts": 26, "madeTools.ts": 18, "memory.ts": 11, "mentions.ts": 1, "palette.ts": 1, "pdf.ts": 3,
  "providers.ts": 7, "publications.ts": 16, "recordSources.ts": 1, "schedules.ts": 2, "skills.ts": 28,
  "tasks.ts": 21, "templates.ts": 7, "tiers.ts": 2, "tools/ask_person.ts": 1, "tools/connect.ts": 7,
  "tools/create_artifact.ts": 1, "tools/export_document.ts": 3, "tools/fill_template.ts": 5,
  "tools/general.ts": 37, "tools/notify_colleague.ts": 1, "tools/propose_record_set.ts": 5,
  "tools/publish_output.ts": 3, "tools/read_file.ts": 1, "tools/recall.ts": 2, "tools/python.ts": 3, "tools/run_analysis.ts": 30, "tools/save.ts": 2,
  "tools/run_tool.ts": 17, "tools/test_app.ts": 22, "tools/update_artifact.ts": 1, "tools/use_skill.ts": 3,
  "tools/wait_until.ts": 1, "tools/write_app.ts": 12, "triggers.ts": 7,
};

function serverFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "_generated" ? [] : serverFiles(p);
    return n.endsWith(".ts") ? [p] : [];
  });
}

const MODEL_NAME = /PROMPT|NOTE|NUDGE|RULE|HINT/;
const TEXT_CALL = /\.(replace|replaceAll|split|includes|startsWith|endsWith|test|match|indexOf|normalize|trim)$|^RegExp$/;
const MODEL_PROPS = new Set(["description", "parameters", "content"]);

/** Whether a literal's place in the code says only the model (or text matching) reads it. */
function modelOnlyPlace(n: ts.Node, sf: ts.SourceFile, toolFile: boolean): boolean {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isPropertyAssignment(p)) {
      const k = p.name.getText(sf).replace(/["']/g, "");
      if (MODEL_PROPS.has(k) || (toolFile && k === "label")) return true;
    }
    if (ts.isBinaryExpression(p) && (p.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken || p.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)) return true;
    if (ts.isCaseClause(p)) return true;
    if (ts.isCallExpression(p) && TEXT_CALL.test(p.expression.getText(sf))) return true;
    if (ts.isVariableDeclaration(p) && MODEL_NAME.test(p.name.getText(sf))) return true;
  }
  return false;
}

/** The Arabic literals of each server file that nothing above marks as model-only. */
function arabicLeft(): Record<string, string[]> {
  const ROOT = join(import.meta.dir, "../onebase");
  const out: Record<string, string[]> = {};
  for (const file of serverFiles(ROOT)) {
    const rel = relative(ROOT, file);
    if (rel in MODEL_FILES) continue;
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node) => {
      if (ts.isRegularExpressionLiteral(n)) return;
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) {
        const text = ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join("") : n.text;
        if (ARABIC.test(text) && !modelOnlyPlace(n, sf, rel.startsWith("tools/"))) {
          (out[rel] ??= []).push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${text.slice(0, 80)}`);
        }
        if (!ts.isTemplateExpression(n)) return;
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

describe("server code", () => {
  const left = arabicLeft();
  if (process.env.PRINT_MODEL_TEXT_LEFT) console.log(JSON.stringify(Object.fromEntries(Object.entries(left).map(([f, xs]) => [f, xs.length]).sort())));

  test("no new Arabic text a person could read: key it, or (model-only) raise its file's count", () => {
    const over = Object.entries(left).filter(([f, xs]) => xs.length > (MODEL_TEXT_LEFT[f] ?? 0));
    expect(over.map(([f, xs]) => `${f}: ${xs.length} (allowed ${MODEL_TEXT_LEFT[f] ?? 0})\n  ${xs.join("\n  ")}`)).toEqual([]);
  });

  test("the counts are not stale (lower a file's count when its text is keyed)", () => {
    const stale = Object.entries(MODEL_TEXT_LEFT).filter(([f, n]) => (left[f]?.length ?? 0) < n);
    expect(stale.map(([f, n]) => `${f}: ${left[f]?.length ?? 0} < ${n}`)).toEqual([]);
  });

  test("the model-only files exist", () => {
    for (const f of Object.keys(MODEL_FILES)) expect(statSync(join(import.meta.dir, "../onebase", f)).isFile()).toBe(true);
  });
});
