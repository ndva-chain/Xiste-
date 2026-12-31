// Sealing. WebCrypto only: the same code runs in Node and in browsers.
import { bytesToHex, getAddress, hexToBytes } from "viem";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const PREFIX = "obelisk_";
const VERSION = 1;
const MIN_BUCKET = 256;
const MAX_PLAINTEXT = 256 * 1024;

export function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
export function fromB64(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Invalid base64url");
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

/**
 * A code gives read access: 32 secret bytes, then the address of the agent that writes.
 * Because the address travels with the code, a reader knows whose signatures to expect without asking the relay.
 */
export function createCode(controller) {
  const raw = new Uint8Array(52);
  raw.set(random(32));
  raw.set(hexToBytes(controller), 32);
  return PREFIX + toB64(raw);
}

export async function readCode(code) {
  const text = String(code).trim();
  if (!/^obelisk_[A-Za-z0-9_-]{70}$/.test(text)) throw new Error("Not a valid Obelisk code");
  const raw = fromB64(text.slice(PREFIX.length));
  const root = await crypto.subtle.importKey("raw", raw.subarray(0, 32), "HKDF", false, ["deriveBits", "deriveKey"]);
  const p = (info) => ({ name: "HKDF", hash: "SHA-256", salt: enc.encode("obelisk/v1"), info: enc.encode(info) });
  return {
    controller: getAddress(bytesToHex(raw.subarray(32))),
    salt: bytesToHex(new Uint8Array(await crypto.subtle.deriveBits(p("space"), root, 256))),
    key: await crypto.subtle.deriveKey(p("key"), root, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
  };
}

async function pump(bytes, transform, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Entry is too large");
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

const params = (iv, spaceId, sequence) => ({
  name: "AES-GCM",
  iv,
  additionalData: enc.encode(`obelisk/v1|${spaceId}|${sequence}`),
});

/** Compress, pad to a power of two (hides the exact size), encrypt. Bound to its place in the log. */
export async function seal(content, key, spaceId, sequence) {
  const plain = enc.encode(JSON.stringify(content));
  if (plain.length > MAX_PLAINTEXT) throw new Error("Entry is too large");
  const packed = await pump(plain, new CompressionStream("deflate-raw"), Infinity);
  let bucket = MIN_BUCKET;
  while (bucket < packed.length + 4) bucket *= 2;
  const padded = new Uint8Array(bucket);
  new DataView(padded.buffer).setUint32(0, packed.length);
  padded.set(packed, 4);
  const iv = random(12);
  const box = new Uint8Array(await crypto.subtle.encrypt(params(iv, spaceId, sequence), key, padded));
  const out = new Uint8Array(13 + box.length);
  out[0] = VERSION;
  out.set(iv, 1);
  out.set(box, 13);
  return out;
}

export async function unseal(bytes, key, spaceId, sequence) {
  if (bytes[0] !== VERSION) throw new Error("Unsupported entry version");
  let padded;
  try {
    padded = new Uint8Array(
      await crypto.subtle.decrypt(params(bytes.subarray(1, 13), spaceId, sequence), key, bytes.subarray(13)),
    );
  } catch {
    throw new Error(`Entry ${sequence}: cannot be decrypted with this code`);
  }
  const length = new DataView(padded.buffer).getUint32(0);
  if (length > padded.length - 4) throw new Error(`Entry ${sequence}: corrupt`);
  return JSON.parse(
    dec.decode(await pump(padded.subarray(4, 4 + length), new DecompressionStream("deflate-raw"), MAX_PLAINTEXT)),
  );
}
