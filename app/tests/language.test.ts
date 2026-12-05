// plans/22 step 4 (first part): the assistant answers in the language of the question. The fixed
// rules no longer say «أجب بالعربية»; they say to answer in the question's language, and the
// person's chosen language is given as a fact for when the question doesn't show one.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { languageFact, OPEN_PROMPT, openPrompt, SYSTEM_PROMPT, systemPrompt } from "../onebase/chat";
import { wordIn } from "../src/i18n/msg";

let ai: FakeAI;
let s: Server;
let f: Fixture;
const tok = (a: string) => (f.tokens as any)[a] as string;

beforeAll(async () => {
  ai = startFakeAI();
  s = await new Server(undefined, aiEnv(ai)).start();
  f = await buildFixture(s);
}, 120_000);

afterAll(async () => {
  await s?.stop();
  ai?.stop();
});

async function ask(token: string, text: string) {
  const threadId = must(await s.call("mutation", "chat:createThread", {}, token));
  must(await s.call("mutation", "chat:send", { to: "assistant", threadId, text }, token));
  for (let i = 0; i < 800; i++) {
    const r = must(await s.call("query", "chat:messages", { threadId }, token));
    if (!r.turn && r.messages.at(-1)?.role === "assistant") return;
    await Bun.sleep(25);
  }
  throw new Error("no answer");
}
const systemOf = (marker: string) =>
  ai.requests
    .filter((r) => r.path === "/v1/chat/completions" && JSON.stringify(r.body.messages ?? []).includes(marker))
    .map((r) => (r.body.messages as any[]).find((m) => m.role === "system")?.content ?? "")
    .join("\n");

describe("answer language", () => {
  test("the rules answer in the question's language, not always Arabic", () => {
    for (const p of [SYSTEM_PROMPT, OPEN_PROMPT]) {
      expect(p).not.toContain("أجب بالعربية");
      expect(p).toContain("Answer in the language of the employee's question");
    }
  });

  test("step 4: the rules are written once in English; what the model repeats follows the person's language", () => {
    const rules = (p: string) => p.replace(/«[^»]*»|"[^"]*"/g, "");
    for (const lang of ["ar", "en"] as const) {
      for (const p of [systemPrompt(lang), openPrompt(lang)]) expect(rules(p)).not.toMatch(/[؀-ۿ]/);
    }
    expect(systemPrompt("ar")).toContain(`"${wordIn("ar", { key: "srv.chat.abstain" })}"`);
    expect(systemPrompt("en")).toContain(`"${wordIn("en", { key: "srv.chat.abstain" })}"`);
    expect(openPrompt("ar")).toContain("«تراجع»");
    expect(openPrompt("en")).toContain("«Undo»");
  });

  test("the person's chosen language reaches the prompt as a fact", async () => {
    must(await s.call("mutation", "account:setLanguage", { lang: "en" }, tok("mem")));
    await ask(tok("mem"), "What is the leave policy? LANG-EN-1");
    expect(systemOf("LANG-EN-1")).toContain(languageFact("en"));
    await ask(tok("mgr"), "ما سياسة الإجازات؟ LANG-AR-1");
    expect(systemOf("LANG-AR-1")).toContain(languageFact("ar"));
    expect(systemOf("LANG-AR-1")).not.toContain(languageFact("en"));
    must(await s.call("mutation", "account:setLanguage", { lang: null }, tok("mem")));
  });
});

// plans/22 step 3: a notice is kept as a key and its values and worded when read, so one written
// while its author used Arabic reads in English for an English reader. Its stored text stays Arabic
// (for rows and screens without the key).
describe("notifications are worded when read", () => {
  test("a task assignment by an Arabic manager reads in English; the stored text is Arabic", async () => {
    must(await s.call("mutation", "account:setLanguage", { lang: "ar" }, tok("mgr")));
    must(await s.call("mutation", "account:setLanguage", { lang: "en" }, tok("mem")));
    must(await s.call("mutation", "tasks:create", { spaceId: f.spaces.S_plain, title: "مراجعة العقود LANG-N1", assigneeId: f.ids.mem }, tok("mgr")));
    const feed = must(await s.call("query", "notifications:list", {}, tok("mem"))) as any[];
    const n = feed.find((x) => String(x.title).includes("LANG-N1"));
    expect(n.titleMsg).toEqual({ key: "note.taskNew", values: { title: "مراجعة العقود LANG-N1" } });
    expect(n.title).toBe("مهمة جديدة: مراجعة العقود LANG-N1");
    expect(wordIn("en", n.titleMsg)).toBe("New task: مراجعة العقود LANG-N1");
    expect(wordIn("en", n.bodyMsg)).toStartWith("Assigned to you by ");
    must(await s.call("mutation", "account:setLanguage", { lang: null }, tok("mem")));
    must(await s.call("mutation", "account:setLanguage", { lang: null }, tok("mgr")));
  });
});
