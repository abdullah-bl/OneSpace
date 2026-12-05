// plans/22: the screen language. One dictionary per language, keyed by name (ar.ts, en.ts); a
// screen asks for a key and never holds the sentence. A key missing in English shows the Arabic
// (tests/i18n.unit.test.ts lists any). What people wrote is never passed through here.
//
// The language is module state: main.tsx re-keys <App> when it changes, so a plain t() during
// render is always current. Nothing is translated at import time (no t() in module constants).

import { createElement, Fragment, useSyncExternalStore, type ReactNode } from "react";
import type { Key } from "./ar";
import { fillIn, isMsg, localeOf, lookupIn, unkey, wordIn, type Lang, type Msg } from "./msg";

export type { Key, Lang, Msg };
export { msg } from "./msg";
const STORE_KEY = "onespace.lang";
const PICKED_KEY = "onespace.langPicked";

/** Before sign-in: the language last used on this device, else the browser's if it is English, else Arabic. */
export function deviceLang(): Lang {
  try {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved === "ar" || saved === "en") return saved;
  } catch {}
  const first = (typeof navigator !== "undefined" && (navigator.languages?.[0] ?? navigator.language)) || "";
  return first.toLowerCase().startsWith("en") ? "en" : "ar";
}

let current: Lang = typeof window === "undefined" ? "ar" : deviceLang();
const listeners = new Set<() => void>();

export const getLang = (): Lang => current;

/** Applies a language to the page (lang, dir, title) and remembers it on this device. */
export function setLang(lang: Lang) {
  const changed = lang !== current;
  current = lang;
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.title = t("app.name");
  }
  try {
    localStorage.setItem(STORE_KEY, lang);
  } catch {}
  if (changed) for (const l of listeners) l();
}

/** The sign-in screen's switch: also remembered so the account takes it on first sign-in. */
export function pickLangBeforeSignIn(lang: Lang) {
  try {
    sessionStorage.setItem(PICKED_KEY, lang);
  } catch {}
  setLang(lang);
}

/** The language picked on the sign-in screen in this tab, kept until the account has its own. */
export function pickedLang(): Lang | null {
  try {
    const v = sessionStorage.getItem(PICKED_KEY);
    return v === "ar" || v === "en" ? v : null;
  } catch {
    return null;
  }
}

export function clearPickedLang() {
  try {
    sessionStorage.removeItem(PICKED_KEY);
  } catch {}
}

export function useLang(): Lang {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
    () => current,
    () => current,
  );
}

type Vars = Record<string, string | number>;

const lookup = (key: string): string => lookupIn(current, key);

/** The sentence for a key in the current language, with {name} filled from vars. */
export function t(key: Key, vars?: Vars): string {
  return fillIn(current, lookup(key), vars);
}

type Bases<K> = K extends `${infer B}.other` ? B : never;
export type PluralKey = Bases<Key>;

/** A count with its noun: `${base}.one|two|few|many|other` by the language's plural rules ({n} is the count). */
export function tn(base: PluralKey, n: number, vars?: Vars): string {
  return wordIn(current, { key: base, values: { n, ...vars } });
}

/**
 * Text the server sent (plans/22 step 3): a keyed message, or a keyed error's text, is worded in the
 * reader's language; a plain string (a row written before keys) is shown as it was stored.
 */
export function say(m: Msg | string | null | undefined, fallback = ""): string {
  if (isMsg(m)) return wordIn(current, m);
  if (typeof m === "string") {
    const k = unkey(m);
    return k.msg ? wordIn(current, k.msg) : k.plain;
  }
  return fallback;
}

/** A tool's running label by its name (`tool.<name>`), else the label the server sent. */
export function toolLabel(name: string, fallback: string): string {
  const key = `tool.${name}`;
  return lookupIn("ar", key) !== key ? lookup(key) : say(fallback);
}

/** Like t(), but a var may be an element (a link, a styled number): returns nodes. */
export function tx(key: Key, vars: Record<string, ReactNode>): ReactNode {
  const parts = lookup(key).split(/\{(\w+)\}/);
  return createElement(
    Fragment,
    null,
    ...parts.map((p, i) => (i % 2 ? createElement(Fragment, { key: i }, typeof vars[p] === "number" ? fmtNum(vars[p] as number) : (vars[p] ?? `{${p}}`)) : p)),
  );
}

/** The locale for numbers and dates. Arabic keeps Latin digits, as the app always has. */
export const locale = (): string => localeOf(current);

export const fmtNum = (n: number): string => n.toLocaleString(locale());

/** A list of names as one line: «أ، ب» / "A, B". */
export const joinList = (xs: string[]): string => xs.join(t("common.sep"));
