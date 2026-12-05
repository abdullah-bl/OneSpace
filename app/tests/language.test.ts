// plans/22 step 4 (first part): the assistant answers in the language of the question. The fixed
// rules no longer say «أجب بالعربية»; they say to answer in the question's language, and the
// person's chosen language is given as a fact for when the question doesn't show one.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must } from "./harness";
import { buildFixture, type Fixture } from "./fixture";
import { aiEnv, startFakeAI, type FakeAI } from "./fake-ai";
import { languageFact, OPEN_PROMPT, SYSTEM_PROMPT } from "../onebase/chat";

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
      expect(p).toContain("أجب بلغة سؤال الموظف");
    }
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
