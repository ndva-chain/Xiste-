// Xiste core: sealing and opening. Runs unchanged in Node and in browsers (WebCrypto only).
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const PREFIX = "xiste_";
const VERSION = 1;
const MIN_BUCKET = 1024;
const MAX_PLAINTEXT = 1024 * 1024;

export const FIELDS = ["goal", "facts", "decisions", "constraints", "blockers", "next", "notes"];

export function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromB64(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Invalid base64url");
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}

export const random = (n) => crypto.getRandomValues(new Uint8Array(n));

/** A code is the only secret. It never leaves the client. */
export const createCode = () => PREFIX + toB64(random(32));

/** Derives the public id and the encryption key from a code. The id does not reveal the key. */
export async function derive(code) {
  const text = String(code).trim();
  if (!/^xiste_[A-Za-z0-9_-]{43}$/.test(text)) throw new Error("Not a valid Xiste code");
  const root = await crypto.subtle.importKey("raw", fromB64(text.slice(PREFIX.length)), "HKDF", false, [
    "deriveBits",
    "deriveKey",
  ]);
  const params = (info) => ({ name: "HKDF", hash: "SHA-256", salt: enc.encode("xiste/v1"), info: enc.encode(info) });
  const id = toB64(new Uint8Array(await crypto.subtle.deriveBits(params("id"), root, 128)));
  const key = await crypto.subtle.deriveKey(params("key"), root, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return { id, key };
}

async function pump(bytes, transform, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Content is too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Compresses, pads to a power-of-two bucket (hides the exact size), then encrypts. */
export async function seal(content, code) {
  const { id, key } = await derive(code);
  const plain = enc.encode(JSON.stringify(content));
  if (plain.length > MAX_PLAINTEXT) throw new Error("Content is too large");
  const packed = await pump(plain, new CompressionStream("deflate-raw"));
  let bucket = MIN_BUCKET;
  while (bucket < packed.length + 4) bucket *= 2;
  const padded = new Uint8Array(bucket);
  new DataView(padded.buffer).setUint32(0, packed.length);
  padded.set(packed, 4);
  const iv = random(12);
  const box = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(`xiste/v1|${id}`) }, key, padded),
  );
  const out = new Uint8Array(13 + box.length);
  out[0] = VERSION;
  out.set(iv, 1);
  out.set(box, 13);
  return { id, data: toB64(out), size: out.length };
}

export async function open(data, code) {
  const { id, key } = await derive(code);
  const bytes = fromB64(data);
  if (bytes[0] !== VERSION) throw new Error("Unsupported Xiste version");
  let padded;
  try {
    padded = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.subarray(1, 13), additionalData: enc.encode(`xiste/v1|${id}`) },
        key,
        bytes.subarray(13),
      ),
    );
  } catch {
    throw new Error("Cannot open: wrong code, or the content was altered");
  }
  const length = new DataView(padded.buffer).getUint32(0);
  if (length > padded.length - 4) throw new Error("Corrupt content");
  const plain = await pump(padded.subarray(4, 4 + length), new DecompressionStream("deflate-raw"), MAX_PLAINTEXT);
  return JSON.parse(dec.decode(plain));
}

const SECRETS = [
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ["api key", /\b(?:sk|rk|pk)[-_](?:live|test|ant|proj|or)[-_][A-Za-z0-9_-]{12,}/g],
  ["api key", /\bsk-[A-Za-z0-9]{20,}/g],
  ["github token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g],
  ["aws key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ["xiste code", /\bxiste_[A-Za-z0-9_-]{43}/g],
];
// 32-byte hex is only a secret when the words around it say so: transaction hashes look the same.
const NAMED =
  /((?:private[ _-]?key|secret(?:[ _-]?key)?|password|passwd|api[ _-]?key|access[ _-]?token|seed(?:[ _-]?phrase)?|mnemonic)["']?\s*(?:is\s+|[:=]\s*)["']?)((?:0x)?[0-9a-fA-F]{64}|(?:[a-z]{3,8}\s+){11,23}[a-z]{3,8}|[^\s"',]{8,})/gi;

/** Best-effort removal of common credentials. Returns a cleaned copy and what was found. */
export function redact(value) {
  const found = [];
  const clean = (text) => {
    let out = text;
    for (const [label, re] of SECRETS)
      out = out.replace(re, () => {
        found.push(label);
        return `[removed: ${label}]`;
      });
    return out.replace(NAMED, (whole, lead, secret) => {
      if (secret.startsWith("[removed")) return whole;
      found.push("named secret");
      return `${lead}[removed: named secret]`;
    });
  };
  const walk = (v) =>
    typeof v === "string"
      ? clean(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return { value: walk(value), found };
}

/** Checks a handoff: `goal` and `notes` are text, the other fields are lists of text. */
export function handoff(input) {
  const out = {};
  for (const f of FIELDS) {
    const v = input?.[f];
    if (v === undefined || v === null || v === "") continue;
    if (f === "goal" || f === "notes") {
      if (typeof v !== "string") throw new Error(`"${f}" must be text`);
      out[f] = v.trim();
    } else {
      const list = typeof v === "string" ? [v] : v;
      if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) throw new Error(`"${f}" must be a list of text`);
      const kept = list.map((x) => x.trim()).filter(Boolean);
      if (kept.length) out[f] = kept;
    }
  }
  if (!out.goal) throw new Error('"goal" is required');
  return out;
}

export function toMarkdown(h) {
  const names = {
    goal: "Goal",
    facts: "Facts",
    decisions: "Decisions",
    constraints: "Constraints",
    blockers: "Blockers",
    next: "Next actions",
    notes: "Notes",
  };
  return FIELDS.filter((f) => h[f]?.length)
    .map((f) => `## ${names[f]}\n${Array.isArray(h[f]) ? h[f].map((x) => `- ${x}`).join("\n") : h[f]}`)
    .join("\n\n");
}
