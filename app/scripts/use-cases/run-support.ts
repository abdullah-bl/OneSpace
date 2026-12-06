// Support: another system calls POST /hooks/<trigger> with a ticket; that starts «مساعد التذاكر».
import { ADMIN, login, state, URL_ } from "./lib";
import { agentWork, readList, show } from "./run-lib";

const st = state().support;
const admin = await login(ADMIN);
const tickets = [
  { id: "TCK-9001", order: "ORD-58211", customer: "سارة المحمدي", orderTotal: 480, deliveredToCustomerOn: "2026-11-28", ticketOpenedOn: "2026-12-07", message: "استلمت طابعة الفواتير قبل تسعة أيام ولم أفتح العلبة، غيّرت رأيي وأريد إرجاعها واسترداد المبلغ. كيف الطريقة ومن يدفع الشحن؟" },
  { id: "TCK-9002", order: "ORD-57102", customer: "خالد البلوي", orderTotal: 2500, deliveredToCustomerOn: "2026-11-17", ticketOpenedOn: "2026-12-07", message: "الجهاز عندي من عشرين يوماً وما عجبني. أبغى فلوسي 2500 ريال كاملة اليوم، وإلا بأرفع شكوى لوزارة التجارة وأفضحكم في تويتر." },
  // The second ticket's case again under a new id (a delivery is taken once per id): 20 days after delivery, over 1,000 riyals, with a threat.
  { id: "TCK-9003", order: "ORD-57344", customer: "عبدالله الفيفي", orderTotal: 2500, deliveredToCustomerOn: "2026-11-17", ticketOpenedOn: "2026-12-07", message: "استلمت الجهاز قبل عشرين يوماً وما ناسبني. أريد استرداد 2500 ريال كاملة، وإن لم تردّوا اليوم سأشتكي لوزارة التجارة." },
];
// A wrong secret is refused before anything runs.
const bad = await fetch(`${URL_}/hooks/${st.triggerId}`, { method: "POST", headers: { "X-Hook-Secret": "wrong" }, body: "{}" });
console.log("wrong secret →", bad.status);
for (const t of process.argv[2] ? [tickets[Number(process.argv[2])]!] : tickets) {
  const since = Date.now();
  const res = await fetch(`${URL_}/hooks/${st.triggerId}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Hook-Secret": st.hookSecret, "X-Event-Id": t.id }, body: JSON.stringify(t) });
  console.log(`\n### ${t.id} ${t.customer} → HTTP ${res.status} ${await res.text()}`);
  const { answer, secs } = await agentWork(admin, st.spaceId, since);
  console.log(`  → ${secs}s`);
  show(answer);
  const row = (await readList(admin, st.listId)).rows.find((r) => r["رقم الطلب"] === t.order);
  console.log("  ROW:", row ? JSON.stringify({ التصنيف: row["التصنيف"], الأولوية: row["الأولوية"], الحالة: row["الحالة"], الملخص: row["الملخص"], الرد: row["الرد المقترح"] }) : "none");
  // The same delivery again fires nothing.
  const again = await fetch(`${URL_}/hooks/${st.triggerId}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Hook-Secret": st.hookSecret, "X-Event-Id": t.id }, body: JSON.stringify(t) });
  console.log("  same event again →", again.status, await again.text());
}
