// plans/22 step 3: text the server shows people travels as a key and its values ({ key, values }),
// and is worded in the reader's language where it is read: on the screen for a live turn, and when
// a stored notification is listed (the writer and the reader may use different languages). The
// server keeps a plain Arabic copy beside it (`arabic(m)`) for the model, the audit log and rows
// written before keys existed; a row without a key shows that stored text as it is.
//
// No React here: the server imports this file too. What people wrote goes in `values` untouched.

import { ar, type Key } from "./ar";
import { en } from "./en";

export type Lang = "ar" | "en";
/**
 * A value is data (a name, a number), another message worded the same way («إجراء» / "an action"),
 * or a list of values, joined with the language's separator («أ، ب» / "A, B").
 */
export type MsgValue = string | number | Msg | MsgValue[];
export type Msg = { key: string; values?: Record<string, MsgValue> };

type Bases<K> = K extends `${infer B}.other` ? B : never;
/** A key, or the base of a counted key (`count.files` for `count.files.one|…|other`, with values.n). */
export type MsgKey = Key | Bases<Key>;

const DICTS: Record<Lang, Record<string, string | undefined>> = { ar, en };

export const msg = (key: MsgKey, values?: Record<string, MsgValue>): Msg => (values ? { key, values } : { key });

export const isMsg = (x: unknown): x is Msg => !!x && typeof x === "object" && typeof (x as Msg).key === "string";

export const localeOf = (lang: Lang): string => (lang === "en" ? "en-GB" : "ar-SA-u-nu-latn");

const num = (n: number, lang: Lang) => n.toLocaleString(localeOf(lang));

/** The dictionary text for a key: the language's own, else Arabic, else the key itself. */
export function lookupIn(lang: Lang, key: string): string {
  return DICTS[lang][key] ?? DICTS.ar[key] ?? key;
}

/** Fills {name} from values; a number is written with the language's digits and separators. */
export function fillIn(lang: Lang, s: string, values?: Record<string, MsgValue>): string {
  if (!values) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => {
    const v = values[k];
    if (v === undefined) return m;
    return valueIn(lang, v);
  });
}

function valueIn(lang: Lang, v: MsgValue): string {
  if (Array.isArray(v)) return v.map((x) => valueIn(lang, x)).join(lookupIn(lang, "common.sep"));
  return typeof v === "number" ? num(v, lang) : typeof v === "string" ? v : wordIn(lang, v);
}

/** A counted key: the plural form for values.n by the language's rules. */
function plural(lang: Lang, base: string, n: number): string | undefined {
  const d = DICTS[lang];
  return d[`${base}.${new Intl.PluralRules(lang).select(n)}`] ?? d[`${base}.other`];
}

/** A message in a language. A key the dictionaries lack shows as the key (the tests list none). */
export function wordIn(lang: Lang, m: Msg): string {
  const n = m.values?.n;
  const text = DICTS.ar[m.key] === undefined && typeof n === "number" ? (plural(lang, m.key, n) ?? plural("ar", m.key, n)) : undefined;
  return fillIn(lang, text ?? lookupIn(lang, m.key), m.values);
}

/** The plain Arabic copy the server stores beside a key and gives the model. */
export const arabic = (m: Msg): string => wordIn("ar", m);

// ---- Errors ----
// A thrown error carries only its text to the screen. A keyed one is its Arabic text, then a mark
// and the message as JSON; errorText() on the screen words it in the reader's language, and
// anything that only reads the text (tests, logs, the model) still finds the Arabic first.

const MARK = "⁣⁣";

/** The text of an Error whose message is keyed: `throw new Error(keyed(msg("…")))`. */
export const keyed = (m: Msg): string => `${arabic(m)}${MARK}${JSON.stringify(m)}`;

/**
 * A text that may start with a keyed message, as plain Arabic: the message's Arabic, then any lines
 * after it (a link the screen reads, e.g. `#/tasks/…`). What the model and the audit log get.
 */
export function plainText(text: string): string {
  const i = text.indexOf(MARK);
  if (i < 0) return text;
  const nl = text.indexOf("\n", i);
  return text.slice(0, i) + (nl < 0 ? "" : text.slice(nl));
}

/** Splits a (possibly) keyed text: what to show without a key, and the key when there is one. */
export function unkey(text: string): { plain: string; msg: Msg | null } {
  const i = text.indexOf(MARK);
  if (i < 0) return { plain: text, msg: null };
  const plain = text.slice(0, i);
  try {
    const m: unknown = JSON.parse(text.slice(i + MARK.length).split("\n")[0]!);
    return { plain, msg: isMsg(m) ? m : null };
  } catch {
    return { plain, msg: null };
  }
}
