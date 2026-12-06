// HR: a manager approves a leave request (the status changes to «معتمد»); that starts «كاتب قرارات الإجازة».
import { ADMIN, login, state } from "./lib";
import { addRow, agentWork, readList, setCell, show } from "./run-lib";

const st = state().hr;
const admin = await login(ADMIN);
const requests = [
  { "الرقم الوظيفي": "1003", "الموظف": "سلطان الدوسري", "النوع": "سنوية", "من": "2027-01-03", "إلى": "2027-01-12", "الحالة": "جديد" }, // 10 days of 25: fine
  { "الرقم الوظيفي": "1001", "الموظف": "أحمد السبيعي", "النوع": "سنوية", "من": "2026-12-28", "إلى": "2027-01-06", "الحالة": "جديد" }, // 10 days of 4: over the balance
  { "الرقم الوظيفي": "1004", "الموظف": "هند الشمري", "النوع": "حج", "من": "2026-12-20", "إلى": "2026-12-29", "الحالة": "جديد" }, // under two years of service
];
const which = process.argv[2];
if (which === "ask") {
  const thread = await admin.newChat(st.spaceId);
  for (const q of process.argv.slice(3)) {
    const t0 = Date.now();
    const a = await admin.ask(thread, q);
    console.log(`\n### ${q}\n  thread ${thread} → ${Math.round((Date.now() - t0) / 1000)}s, citations: ${a.citations.length}`);
    show(a);
  }
} else {
  for (const req of which ? [requests[Number(which)]!] : requests) {
    const rowId = await addRow(admin, st.listId, req);
    const since = Date.now();
    await setCell(admin, st.listId, typeof rowId === "string" ? rowId : rowId._id, "الحالة", "معتمد");
    console.log(`\n### ${req["الموظف"]} — ${req["النوع"]} ${req["من"]} → ${req["إلى"]}`);
    const { answer, secs } = await agentWork(admin, st.spaceId, since);
    console.log(`  → ${secs}s`);
    show(answer);
    const row = (await readList(admin, st.listId)).rows.find((r) => r["الموظف"] === req["الموظف"]);
    console.log("  ROW:", JSON.stringify({ الحالة: row["الحالة"], ملاحظة: row["ملاحظة الوكيل"] }));
  }
}
