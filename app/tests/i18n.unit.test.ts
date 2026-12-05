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
