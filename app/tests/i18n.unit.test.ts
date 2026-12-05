// plans/22: every key in the Arabic dictionary exists in English (so nothing ships half
// translated without a failing test), English has no keys of its own, the {placeholders} match,
// and t()/tn() fall back to Arabic and pick plural forms by the language's rules.

import { afterAll, describe, expect, test } from "bun:test";
import { ar } from "../src/i18n/ar";
import { en } from "../src/i18n/en";
import { getLang, setLang, t, tn } from "../src/i18n";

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
