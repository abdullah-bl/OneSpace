// Text that looks like a credential, hidden before it is shown again (an answer, a citation
// quote). The assistant may say a file holds a key; it never repeats the key itself.
//
// "Looks like" = a known key prefix (sk-, ghp_, AKIA…), or an opaque run of 12+ letters/digits that
// mixes upper case, lower case and digits. Record ids (lower case + digits) and ordinary words
// don't match.

const PREFIXED = /\b(?:sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{10,}\b/g;
const OPAQUE = /(?<![A-Za-z0-9_\-/.])[A-Za-z0-9_\-]{12,}(?![A-Za-z0-9_\-])/g;
const LABELLED = /((?:password|passwd|secret|token|api[_ -]?key|كلمة\s*(?:ال)?(?:مرور|سر)|الرقم\s*السري)\s*[:=：]\s*)(\S{4,})/gi;

const looksOpaque = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s) && !/^[A-Za-z]+[-_][A-Za-z]+$/.test(s);
const hide = (s: string) => `${s.slice(0, 2)}••••••`;

export function maskSecrets(text: string): string {
  return text
    .replace(LABELLED, (_, label: string, value: string) => label + hide(value))
    .replace(PREFIXED, hide)
    .replace(OPAQUE, (m) => (looksOpaque(m) ? hide(m) : m));
}

// ---------------------------------------------------------------- secrets at rest
//
// Values the server keeps for later calls (a person's sign-in tokens for a connector, a connector's
// OAuth client secret; plans/21 §5) are sealed with $ONEBASE_SECRET_KEY, the key OneBase seals its
// stored environment variables and backups with: AES-256-GCM, the same key derivation and the same
// "enc:v1:" format (onebase/src/engine/secrets.ts), with a label bound in so a sealed value can't be
// moved to another row. Without the key, values are kept as they are, as OneBase does for its own.

const SEALED = "enc:v1:";
const aesKeys = new Map<string, Promise<CryptoKey>>();

function sealKey(): string | null {
  const k = process.env.ONEBASE_SECRET_KEY?.trim();
  return k && k.length >= 32 ? k : null;
}

function aesKey(secret: string): Promise<CryptoKey> {
  let key = aesKeys.get(secret);
  if (!key) {
    key = crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(`onebase-secret-v1|${secret}`))
      .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
    aesKeys.set(secret, key);
  }
  return key;
}

/** A secret as it is stored: sealed under $ONEBASE_SECRET_KEY when the server has one. */
export async function sealSecret(label: string, plain: string): Promise<string> {
  const secret = sealKey();
  if (!secret) return plain;
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode(label) }, await aesKey(secret), new TextEncoder().encode(plain));
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(nonce);
  out.set(new Uint8Array(sealed), 12);
  return SEALED + Buffer.from(out).toString("base64");
}

/** The stored secret as text. Throws when it was sealed under another key, or the key is gone. */
export async function openSecret(label: string, stored: string): Promise<string> {
  if (!stored.startsWith(SEALED)) return stored;
  const secret = sealKey();
  if (!secret) throw new Error("sealed, and the server has no ONEBASE_SECRET_KEY");
  const bytes = Buffer.from(stored.slice(SEALED.length), "base64");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: new TextEncoder().encode(label) }, await aesKey(secret), bytes.subarray(12));
  return new TextDecoder().decode(plain);
}
