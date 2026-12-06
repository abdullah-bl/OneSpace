// Finance: the weekly schedule runs as «محلل التحصيل» (run now), then a person asks for files in a chat.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN, CONTENT, login, state } from "./lib";
import { show } from "./run-lib";

const st = state().finance;
const admin = await login(ADMIN);
const want = JSON.parse(readFileSync(join(CONTENT, "expected.json"), "utf8")).finance;
const step = process.argv[2] ?? "schedule";
console.log("EXPECTED:", JSON.stringify(want));
if (step === "schedule") {
  const t0 = Date.now();
  const r = await admin.m("schedules:runNow", { scheduleId: st.scheduleId });
  console.log("runNow:", JSON.stringify(r));
  const before: any = await admin.q("chat:messages", { threadId: r.threadId });
  const a = await admin.settle(r.threadId, new Set<string>((before.messages ?? []).filter((m: any) => m.role === "assistant").map((m: any) => m.id)));
  console.log(`→ ${Math.round((Date.now() - t0) / 1000)}s`);
  show(a);
} else {
  const thread = st.chatThread ?? (await admin.newChat(st.spaceId));
  const q =
    step === "chat"
      ? "طابق ملف الفواتير مع كشف البنك. أريد ملف Excel باسم «الفواتير المفتوحة» فيه كل فاتورة لم تُسدَّد كاملة: رقمها، العميل، الإجمالي، المدفوع، المتبقي، أيام التأخير، ورسماً بيانياً لأعمار الديون. واذكر لي الإجمالي المتبقي وأكبر عميل مديونية."
      : process.argv.slice(3).join(" ");
  const t0 = Date.now();
  const a = await admin.ask(thread, q);
  console.log(`thread ${thread} → ${Math.round((Date.now() - t0) / 1000)}s`);
  show(a);
}
