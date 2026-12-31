import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Store } from "./store.js";
import { challenge, collect, NETWORKS, requirements, toAtomic } from "./x402.js";

const DAY = 86_400;
const MAX_DATA = 512 * 1024;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const file = (p) => new URL(p, import.meta.url);
const js = "text/javascript; charset=utf-8";
const STATIC = {
  "/": [file("../web/index.html"), "text/html; charset=utf-8"],
  "/core.js": [file("./core.js"), js],
  "/form.js": [file("../web/form.js"), js],
  "/fonts/funnel.woff2": [file("../web/fonts/funnel.woff2"), "font/woff2"],
  "/fonts/mono.woff2": [file("../web/fonts/mono.woff2"), "font/woff2"],
};
const CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_DATA * 1.4 + 2048) fail(413, "Too large");
    chunks.push(c);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    fail(400, "Body must be JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Body must be a JSON object");
  return body;
}

function ciphertext(data) {
  if (typeof data !== "string" || !/^[A-Za-z0-9_-]+$/.test(data)) fail(400, "data must be base64url");
  const bytes = Buffer.from(data, "base64url");
  if (bytes.length > MAX_DATA) fail(413, "Too large");
  // version (1) + iv (12) + padded bucket (power of two, 1 KiB or more) + tag (16)
  const bucket = bytes.length - 29;
  if (bytes[0] !== 1 || bucket < 1024 || (bucket & (bucket - 1)) !== 0) fail(400, "data is not a sealed letter");
  return bytes;
}

const int = (v, name, min, max, fallback) => {
  if (v === undefined || v === null) return fallback;
  if (!Number.isInteger(v) || v < min || v > max) fail(400, `${name} must be a whole number from ${min} to ${max}`);
  return v;
};

export function createRelay({
  store = new Store(),
  network = "eip155:84532",
  facilitator = "https://x402.org/facilitator",
  publicUrl,
  trustProxy = false,
  rateLimit = 120,
  maxBytes = 1024 ** 3,
  fetch: f = globalThis.fetch,
} = {}) {
  if (!NETWORKS[network]) throw new Error(`Unknown network ${network}`);
  const hits = new Map();
  const settling = new Map();
  const timer = setInterval(() => {
    hits.clear();
    store.sweep();
  }, 60_000);
  timer.unref();

  const bearer = (req) =>
    /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization ?? "")?.[1] ?? fail(401, "Owner token required");
  const find = (id) => store.get(id) ?? fail(404, "No such letter: it may have expired, been revoked or been read");
  const own = (req, row) => {
    if (!timingSafeEqual(Buffer.from(sha(bearer(req))), Buffer.from(row.owner))) fail(403, "Wrong owner token");
  };

  async function create(req) {
    const token = bearer(req);
    const b = await readJson(req);
    if (typeof b.id !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(b.id)) fail(400, "id is not valid");
    const data = ciphertext(b.data);
    const ttl = int(b.ttl, "ttl", 60, 365 * DAY, 30 * DAY);
    const readsLeft = int(b.maxReads, "maxReads", 1, 1000, null);
    let amount = null;
    let payTo = null;
    if (b.price !== undefined && b.price !== null) {
      try {
        amount = toAtomic(b.price);
      } catch (e) {
        fail(400, e.message);
      }
      if (amount === "0") fail(400, "price must be above zero");
      if (typeof b.payTo !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(b.payTo)) fail(400, "payTo must be an EVM address");
      if (readsLeft !== null) fail(400, "price and maxReads cannot be combined");
      payTo = b.payTo;
    }
    if (store.stats().bytes + data.length > maxBytes) fail(507, "Relay is full");
    const now = Date.now();
    const expires = now + ttl * 1000;
    if (!store.insert({ id: b.id, data, owner: sha(token), now, expires, readsLeft, amount, payTo }))
      fail(409, "id already used");
    return [201, { id: b.id, expiresAt: new Date(expires).toISOString() }];
  }

  const view = (row) => ({
    size: row.data.length,
    updatedAt: new Date(row.updated).toISOString(),
    expiresAt: new Date(row.expires).toISOString(),
    readsLeft: row.reads_left,
    price: row.amount ? { ...requirements({ network, amount: row.amount, payTo: row.pay_to }) } : null,
  });

  async function read(req, row) {
    const headers = {};
    if (row.amount) {
      const reqs = requirements({ network, amount: row.amount, payTo: row.pay_to });
      const url = `${publicUrl ?? `http://${req.headers.host}`}/v1/letters/${row.id}`;
      const ask = (error, status = 402) => {
        const c = challenge({ reqs, url, error });
        return [status, { ...c.body, error }, status === 402 ? { "payment-required": c.header } : {}];
      };
      const header = req.headers["payment-signature"];
      if (!header) return ask("Payment required");
      // The same signed payment always gives the same answer, so a lost response can be retried for free.
      const hash = sha(`${row.id}|${header}`);
      let receipt = store.paid(hash, row.id);
      if (!receipt) {
        if (!settling.has(hash))
          settling.set(
            hash,
            collect({ header, reqs, facilitator, fetch: f }).finally(() => settling.delete(hash)),
          );
        const result = await settling.get(hash);
        if (!result.ok) return ask(result.error, result.unavailable ? 503 : 402);
        receipt = result.header;
        store.pay(hash, row.id, receipt);
      }
      headers["payment-response"] = receipt;
    }
    const left = store.use(row);
    return [200, { ...view(row), readsLeft: left, data: Buffer.from(row.data).toString("base64url") }, headers];
  }

  async function route(req) {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/health" && req.method === "GET") {
      store.stats();
      return [200, { ok: true, network, networkName: NETWORKS[network].name }];
    }
    if (path === "/v1/letters" && req.method === "POST") return create(req);
    const m = /^\/v1\/letters\/([A-Za-z0-9_-]{22})(\/info)?$/.exec(path);
    if (!m) fail(404, "Not found");
    const row = find(m[1]);
    if (m[2]) return req.method === "GET" ? [200, view(row)] : fail(405, "Method not allowed");
    if (req.method === "GET") return read(req, row);
    if (req.method === "DELETE") {
      own(req, row);
      store.remove(row.id);
      return [200, { revoked: true }];
    }
    if (req.method === "PUT") {
      own(req, row);
      const data = ciphertext((await readJson(req)).data);
      if (store.stats().bytes + data.length - row.data.length > maxBytes) fail(507, "Relay is full");
      find(row.id);
      store.update(row.id, data);
      return [200, { updated: true, expiresAt: new Date(row.expires).toISOString() }];
    }
    return fail(405, "Method not allowed");
  }

  const server = createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "authorization, content-type, payment-signature, access-control-expose-headers",
        "access-control-allow-methods": "GET, POST, PUT, DELETE",
        "access-control-expose-headers": "payment-required, payment-response",
        ...headers,
      });
      res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      if (req.method === "OPTIONS") return send(204, "");
      const page = (req.method === "GET" || req.method === "HEAD") && STATIC[req.url.split("?")[0]];
      if (page)
        return send(200, await readFile(page[0]), {
          "content-type": page[1],
          "cache-control": "no-cache",
          "content-security-policy": CSP,
          "referrer-policy": "no-referrer",
        });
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
      send(...(await route(req)));
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (!(e instanceof HttpError)) console.error("Unexpected error:", e.message);
      send(e.status ?? 500, { error: e instanceof HttpError ? e.message : "Internal error" });
    }
  });
  server.on("close", () => clearInterval(timer));
  return server;
}
