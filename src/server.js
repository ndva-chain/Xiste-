import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";
import { getAddress, isAddress } from "viem";
import { advance, checkSpace, EMPTY_HEAD, signedBy } from "./protocol.js";
import { Store } from "./store.js";
import { challenge, collect, NETWORKS, requirements, toAtomic } from "./x402.js";

const DAY = 86_400;
const MAX_ENTRY = 128 * 1024;
const MAX_ENTRIES = 20_000;
const PAGE = 100;
const PASS_SECONDS = 3600;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
const CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};
const sha = (s) => createHash("sha256").update(s).digest("hex");
const isHex = (v, bytes) => typeof v === "string" && new RegExp(`^0x[0-9a-f]{${bytes * 2}}$`).test(v);

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_ENTRY * 1.4 + 4096) fail(413, "Too large");
    chunks.push(c);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {}
  return fail(400, "Body must be a JSON object");
}

function parseEntry(b) {
  const d = b.delta;
  if (!d || typeof d !== "object") fail(400, "delta is missing");
  const roots = ["spaceId", "prevStateRoot", "deltaCommitment", "provenanceCommitment", "profileId", "locatorCommitment"];
  if (roots.some((k) => !isHex(d[k], 32)) || !Number.isSafeInteger(d.sequence)) fail(400, "delta is not valid");
  if (!isHex(b.signature, 65)) fail(400, "signature is not valid");
  if (typeof b.data !== "string" || !/^[A-Za-z0-9_-]+$/.test(b.data)) fail(400, "data must be base64url");
  const payload = new Uint8Array(Buffer.from(b.data, "base64url"));
  if (payload.length > MAX_ENTRY) fail(413, "Entry is too large");
  // version (1) + iv (12) + a power-of-two bucket + tag (16)
  const bucket = payload.length - 29;
  if (payload[0] !== 1 || bucket < 256 || (bucket & (bucket - 1)) !== 0) fail(400, "data is not a sealed entry");
  const delta = Object.fromEntries([["spaceId", d.spaceId], ["sequence", d.sequence], ...roots.slice(1).map((k) => [k, d[k]])]);
  return { delta, signature: b.signature, payload };
}

export function createRelay({
  store = new Store(),
  network = "eip155:84532",
  facilitator = "https://x402.org/facilitator",
  publicUrl,
  trustProxy = false,
  rateLimit = 240,
  maxBytes = 2 * 1024 ** 3,
  site = new URL("../dist/", import.meta.url),
  fetch: f = globalThis.fetch,
} = {}) {
  if (!NETWORKS[network]) throw new Error(`Unknown network ${network}`);
  const secret = randomBytes(32);
  const hits = new Map();
  const settling = new Map();
  const timer = setInterval(() => {
    hits.clear();
    store.sweep();
  }, 60_000);
  timer.unref();

  const find = (id) => store.get(id) ?? fail(404, "No such memory: it expired, was deleted, or never existed");
  const terms = (row) => (row.amount ? requirements({ network, amount: row.amount, payTo: row.pay_to }) : null);
  const view = (row) => ({ space: row.space, head: row.head, price: terms(row), expiresAt: new Date(row.expires).toISOString() });

  const mac = (id, until) => createHmac("sha256", secret).update(`${id}|${until}`).digest("hex");
  const makePass = (id) => {
    const until = Date.now() + PASS_SECONDS * 1000;
    return `${until}.${mac(id, until)}`;
  };
  const hasPass = (req, id) => {
    const [until, tag = ""] = String(req.headers["x-obelisk-pass"] ?? "").split(".");
    const good = Buffer.from(mac(id, until));
    return tag.length === good.length && timingSafeEqual(Buffer.from(tag), good) && Number(until) > Date.now();
  };
  /** The owner proves control with a signature that is valid for two minutes, for one action. */
  async function isOwner(req, row, action) {
    const m = /^(\d{1,12})\.(0x[0-9a-f]{130})$/.exec(req.headers["x-obelisk-access"] ?? "");
    if (!m) return false;
    const deadline = Number(m[1]);
    const now = Date.now() / 1000;
    if (deadline < now || deadline > now + 300) return false;
    return signedBy(row.space.controller, row.space, "Access", { spaceId: row.id, action, deadline }, m[2]);
  }

  async function create(req) {
    const { space: s, terms: t } = await readJson(req);
    if (!s || !t) fail(400, "space and terms are required");
    if (!isHex(s.id, 32) || !isHex(s.salt, 32) || !isHex(s.signature, 65)) fail(400, "space is not valid");
    if ([s.controller, s.authorizer, s.registry].some((a) => typeof a !== "string" || !isAddress(a)))
      fail(400, "space is not valid");
    if (!Number.isSafeInteger(s.chainId) || s.chainId < 1) fail(400, "chainId is not valid");
    if (!Number.isInteger(t.ttl) || t.ttl < 60 || t.ttl > 3650 * DAY) fail(400, "ttl must be from 60 seconds to 10 years");
    if (typeof t.price !== "string" || typeof t.payTo !== "string" || !isAddress(t.payTo)) fail(400, "terms are not valid");
    const space = {
      id: s.id,
      controller: getAddress(s.controller),
      authorizer: getAddress(s.authorizer),
      salt: s.salt,
      chainId: s.chainId,
      registry: getAddress(s.registry),
      signature: s.signature,
    };
    if (space.controller !== space.authorizer) fail(400, "This relay needs the controller to be the authorizer");
    try {
      await checkSpace(space);
    } catch (e) {
      fail(403, e.message);
    }
    if (!(await signedBy(space.controller, space, "Terms", { spaceId: space.id, ...t }, t.signature)))
      fail(403, "Terms are not signed by the owner");
    let amount = null;
    if (t.price) {
      try {
        amount = toAtomic(t.price);
      } catch (e) {
        fail(400, e.message);
      }
      if (amount === "0" || /^0x0{40}$/.test(t.payTo)) fail(400, "A price needs an amount above zero and a payTo address");
    }
    if (store.bytes() > maxBytes) fail(507, "Relay is full");
    if (!store.create({ space, ttl: t.ttl, amount, payTo: amount && getAddress(t.payTo), head: EMPTY_HEAD }))
      fail(409, "Already exists");
    return [201, view(find(space.id))];
  }

  async function append(req, id) {
    const entry = parseEntry(await readJson(req));
    const row = find(id);
    if (row.sequence >= MAX_ENTRIES) fail(507, "This memory is full");
    if (store.bytes() > maxBytes) fail(507, "Relay is full");
    if (entry.delta.sequence <= row.sequence || entry.delta.prevStateRoot !== row.head.stateRoot)
      fail(409, "The memory has moved on: sync, then sign again");
    let head;
    try {
      head = await advance(row.space, row.head, entry);
    } catch (e) {
      fail(422, e.message);
    }
    if (!store.append(row, head, entry)) fail(409, "The memory has moved on: sync, then sign again");
    return [201, { head }];
  }

  async function read(req, row, after) {
    const page = () => ({ head: row.head, entries: store.entries(row.id, after, PAGE) });
    if (!row.amount || hasPass(req, row.id)) return [200, page()];
    if (await isOwner(req, row, "read")) return [200, { ...page(), pass: makePass(row.id) }];

    const reqs = terms(row);
    const url = `${publicUrl ?? `http://${req.headers.host}`}/v1/spaces/${row.id}/entries`;
    const ask = (error, status = 402) => {
      const c = challenge({ reqs, url, error });
      return [status, { ...c.body, error }, status === 402 ? { "payment-required": c.header } : {}];
    };
    const header = req.headers["payment-signature"];
    if (!header) return ask("Payment required");
    // The same signed payment gives the same answer for an hour, so a lost response is never paid twice.
    const hash = sha(`${row.id}|${header}`);
    let receipt = store.paid(hash, row.id, Date.now() - PASS_SECONDS * 1000);
    if (!receipt) {
      if (!settling.has(hash))
        settling.set(
          hash,
          collect({ header, reqs, facilitator, fetch: f }).finally(() => settling.delete(hash)),
        );
      const r = await settling.get(hash);
      if (!r.ok) return ask(r.error, r.unavailable ? 503 : 402);
      receipt = r.header;
      store.pay(hash, row.id, receipt);
    }
    return [200, { ...page(), pass: makePass(row.id) }, { "payment-response": receipt }];
  }

  async function route(req, url) {
    if (url.pathname === "/health" && req.method === "GET") {
      store.bytes();
      return [200, { ok: true, network, networkName: NETWORKS[network].name }];
    }
    if (url.pathname === "/v1/spaces" && req.method === "POST") return create(req);
    const m = /^\/v1\/spaces\/(0x[0-9a-f]{64})(\/entries)?$/.exec(url.pathname);
    if (!m) fail(404, "Not found");
    const [, id, entries] = m;
    if (entries && req.method === "POST") return append(req, id);
    const row = find(id);
    if (entries && req.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) fail(400, "after must be a sequence number");
      return read(req, row, after);
    }
    if (!entries && req.method === "GET") return [200, view(row)];
    if (!entries && req.method === "DELETE") {
      if (!(await isOwner(req, row, "delete"))) fail(403, "Only the owner can delete a memory");
      store.remove(id);
      return [200, { deleted: true }];
    }
    return fail(405, "Method not allowed");
  }

  async function page(req, res, path) {
    const name = path === "/" ? "index.html" : path.slice(1);
    if (!/^[a-z0-9/-]+\.[a-z0-9]+$/.test(name) || !MIME[extname(name)]) return false;
    let body;
    try {
      body = await readFile(new URL(name, site));
    } catch {
      return false;
    }
    const headers = {
      "content-type": MIME[extname(name)],
      "cache-control": extname(name) === ".html" ? "no-cache" : "public, max-age=3600",
      "content-security-policy": CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "accept-ranges": "bytes",
    };
    // Safari only plays video that answers range requests.
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    if (range && Number(range[1]) < body.length) {
      const from = Number(range[1]);
      const to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
      if (to >= from) {
        res.writeHead(206, {
          ...headers,
          "content-range": `bytes ${from}-${to}/${body.length}`,
          "content-length": to - from + 1,
        });
        res.end(body.subarray(from, to + 1));
        return true;
      }
    }
    res.writeHead(200, { ...headers, "content-length": body.length });
    res.end(body);
    return true;
  }

  const server = createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "access-control-allow-origin": "*",
        "access-control-allow-headers":
          "content-type, payment-signature, x-obelisk-access, x-obelisk-pass, access-control-expose-headers",
        "access-control-allow-methods": "GET, POST, DELETE",
        "access-control-expose-headers": "payment-required, payment-response",
        ...headers,
      });
      res.end(body === null ? undefined : JSON.stringify(body));
    };
    try {
      if (req.method === "OPTIONS") return send(204, null);
      const url = new URL(req.url, "http://relay");
      if (
        (req.method === "GET" || req.method === "HEAD") &&
        !url.pathname.startsWith("/v1/") &&
        (await page(req, res, url.pathname))
      )
        return;
      const forwarded =
        trustProxy &&
        String(req.headers["x-forwarded-for"] ?? "")
          .split(",")
          .at(-1)
          .trim();
      const ip = forwarded || req.socket.remoteAddress;
      const n = (hits.get(ip) ?? 0) + 1;
      hits.set(ip, n);
      if (n > rateLimit) fail(429, "Too many requests, wait a minute");
      send(...(await route(req, url)));
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (!(e instanceof HttpError)) console.error("Unexpected error:", e.message);
      send(e.status ?? 500, { error: e instanceof HttpError ? e.message : "Internal error" });
    }
  });
  server.on("close", () => clearInterval(timer));
  return server;
}
