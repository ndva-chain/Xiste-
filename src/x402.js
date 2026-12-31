// Seller side of x402 v2 ("exact" scheme, USDC on EVM). Funds go straight from buyer to seller:
// the relay never holds them. A facilitator checks the signature and submits the transfer.
export const NETWORKS = {
  "eip155:84532": {
    name: "Base Sepolia",
    asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    extra: { name: "USDC", version: "2" },
  },
  "eip155:8453": { name: "Base", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", extra: { name: "USD Coin", version: "2" } },
};

const encode = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const decode = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));

/** "0.05" -> "50000" (USDC has 6 decimals). Text in, text out: no floating point. */
export function toAtomic(usd) {
  const m = /^(\d{1,6})(?:\.(\d{1,6}))?$/.exec(String(usd));
  if (!m) throw new Error("Price must look like 0.05");
  return (BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"))).toString();
}

export function requirements({ network, amount, payTo }) {
  const net = NETWORKS[network];
  return { scheme: "exact", network, asset: net.asset, amount, payTo, maxTimeoutSeconds: 120, extra: net.extra };
}

export function challenge({ reqs, url, error }) {
  const body = {
    x402Version: 2,
    error,
    resource: { url, description: "Verified agent memory", mimeType: "application/json" },
    accepts: [reqs],
  };
  return { header: encode(body), body };
}

const same = (a, b) =>
  a &&
  ["scheme", "network", "amount"].every((k) => a[k] === b[k]) &&
  ["asset", "payTo"].every((k) => String(a[k]).toLowerCase() === b[k].toLowerCase());

/** Verifies then settles a payment. Returns { ok, ... } and never throws on a bad payment. */
export async function collect({ header, reqs, facilitator, fetch: f = globalThis.fetch }) {
  let payload;
  try {
    payload = decode(header);
  } catch {
    return { ok: false, error: "Unreadable payment" };
  }
  if (payload?.x402Version !== 2 || !same(payload.accepted, reqs))
    return { ok: false, error: "Payment does not match the price" };
  const body = JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: reqs });
  const post = async (path, ms) => {
    const res = await f(`${facilitator}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(ms),
    });
    return res.json();
  };
  try {
    const check = await post("/verify", 15_000);
    if (check.isValid !== true) return { ok: false, error: check.invalidReason ?? "Payment not valid" };
    const done = await post("/settle", 60_000);
    if (done.success !== true) return { ok: false, error: done.errorReason ?? "Payment not settled" };
    return { ok: true, receipt: done, header: encode(done) };
  } catch {
    return { ok: false, unavailable: true, error: "Payment service unavailable, retry with the same payment" };
  }
}
