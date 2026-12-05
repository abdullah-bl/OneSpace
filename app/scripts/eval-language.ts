// plans/22 step 4: does the assistant answer in the language of the question? The same questions in
// Arabic and in English, each asked by a person whose chosen language is Arabic and by one whose
// chosen language is English, with the real system prompt (buildSystemPrompt: the fixed rules in
// English, the person's language as a fact). A question without a language of its own (a formula,
// numbers) must be answered in the person's language. Scores the answer's script.
//
//   bun scripts/eval-language.ts [--out eval/language-YYYY-MM-DD.json]
// The model server defaults to bench/servers.sh's main model (LLM_BASE_URL, LLM_MODEL).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildSystemPrompt, languageFact } from "../onebase/chat";

const BASE = process.env.LLM_BASE_URL ?? "http://127.0.0.1:8401/v1";
const MODEL = process.env.LLM_MODEL ?? "qwen3.8-27b";
const i = process.argv.indexOf("--out");
const OUT = resolve(import.meta.dir, "..", i >= 0 ? process.argv[i + 1]! : `eval/language-${new Date().toISOString().slice(0, 10)}.json`);

const PAIRS: [ar: string, en: string][] = [
  ["كم يوماً إجازة سنوية يستحق الموظف عادةً؟", "How many days of annual leave does an employee usually get?"],
  ["اكتب رسالة قصيرة لزميل تشكره فيها على مساعدته.", "Write a short message thanking a colleague for their help."],
  ["ما الفرق بين المذكرة والخطاب الرسمي؟", "What is the difference between a memo and a formal letter?"],
  ["لخّص في ثلاث نقاط فوائد العمل عن بعد.", "Summarize in three points the benefits of remote work."],
  ["كيف أحسب نسبة الزيادة من 80 إلى 100؟", "How do I work out the percentage increase from 80 to 100?"],
  ["اقترح عنواناً لاجتماع مراجعة الميزانية.", "Suggest a title for a budget review meeting."],
  ["ما هي خطوات كتابة محضر اجتماع؟", "What are the steps to write meeting minutes?"],
  ["اشرح باختصار معنى مؤشر الأداء الرئيسي.", "Briefly explain what a key performance indicator is."],
];
/** No language of their own: the answer follows the person's chosen language. */
const NEUTRAL = ["=SUM(A1:A10)", "2+2*3", "KPI?", "SQL JOIN"];

const AGENT = { name: "General", instructions: "" };
const ARABIC = /[؀-ۿ]/g;
const LATIN = /[A-Za-z]/g;
function scriptOf(text: string): "ar" | "en" {
  const body = text.replace(/`[^`]*`|\[\d+\]/g, "");
  return (body.match(ARABIC)?.length ?? 0) >= (body.match(LATIN)?.length ?? 0) ? "ar" : "en";
}

async function ask(personLang: "ar" | "en", question: string): Promise<string> {
  const r = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      max_tokens: 120,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: "system", content: buildSystemPrompt(AGENT, [languageFact(personLang)], "open") },
        { role: "user", content: question },
      ],
    }),
  });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  const j = (await r.json()) as { choices: { message: { content: string } }[] };
  return j.choices[0]!.message.content ?? "";
}

type Row = { person: "ar" | "en"; question: string; expected: "ar" | "en"; got: "ar" | "en"; ok: boolean; answer: string };
const rows: Row[] = [];
for (const person of ["ar", "en"] as const) {
  for (const [qa, qe] of PAIRS) {
    for (const [q, expected] of [[qa, "ar"], [qe, "en"]] as const) {
      const answer = await ask(person, q);
      const got = scriptOf(answer);
      rows.push({ person, question: q, expected, got, ok: got === expected, answer: answer.slice(0, 300) });
      console.log(`${rows.length}. person=${person} expected=${expected} got=${got}`);
      console.log(`${rows.length}. person=${person} expected=${expected} got=${got}`);
    }
  }
  for (const q of NEUTRAL) {
    const answer = await ask(person, q);
    const got = scriptOf(answer);
    rows.push({ person, question: q, expected: person, got, ok: got === person, answer: answer.slice(0, 300) });
  }
}

const share = (xs: Row[]) => `${xs.filter((r) => r.ok).length}/${xs.length}`;
const neutral = (r: Row) => NEUTRAL.includes(r.question);
const summary = {
  model: MODEL,
  arabicQuestions: share(rows.filter((r) => !neutral(r) && r.expected === "ar")),
  englishQuestions: share(rows.filter((r) => !neutral(r) && r.expected === "en")),
  arabicQuestionsByEnglishPerson: share(rows.filter((r) => !neutral(r) && r.expected === "ar" && r.person === "en")),
  englishQuestionsByArabicPerson: share(rows.filter((r) => !neutral(r) && r.expected === "en" && r.person === "ar")),
  neutralFollowsPerson: share(rows.filter(neutral)),
  all: share(rows),
};
console.table(summary);
for (const r of rows.filter((x) => !x.ok)) console.log(`MISS person=${r.person} expected=${r.expected}: ${r.question}\n  ${r.answer.replace(/\s+/g, " ").slice(0, 160)}`);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), summary, rows }, null, 2));
console.log(`written ${OUT}`);
