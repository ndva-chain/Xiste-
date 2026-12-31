import assert from "node:assert/strict";
import { test } from "node:test";
import { Xiste } from "../src/client.js";
import { payingFetch } from "../src/pay.js";
import { toAtomic } from "../src/x402.js";
import { SELLER, sample, startFacilitator, startRelay } from "./helpers.js";

const KEY = `0x${"11".repeat(32)}`; // throwaway test key
const { fac, facilitator } = await startFacilitator();
const { url, xiste } = await startRelay({ facilitator });

test("prices are exact", () => {
  assert.equal(toAtomic("0.05"), "50000");
  assert.equal(toAtomic("0.000001"), "1");
  assert.equal(toAtomic("19.99"), "19990000");
  assert.throws(() => toAtomic("0.0000001"));
});

test("a paid letter: 402, signed payment, then content", async () => {
  const r = await xiste.seal(sample, { price: "0.05", payTo: SELLER });
  assert.equal((await xiste.info(r.code)).price.amount, "50000");
  await assert.rejects(xiste.open(r.code), { status: 402 });

  let signed;
  const recorder = (i, o) => {
    const q = new Request(i, o);
    signed = q.headers.get("payment-signature") ?? signed;
    return fetch(q);
  };
  const start = fac.settle;
  const buyer = new Xiste({ relay: url, fetch: payingFetch({ privateKey: KEY, maxUsd: "0.10", fetch: recorder }) });
  assert.deepEqual((await buyer.open(r.code)).content, sample);
  assert.equal(fac.settle, start + 1);

  // Lost response: the same payment works again and is not charged twice.
  const again = await fetch(`${url}/v1/letters/${r.id}`, { headers: { "payment-signature": signed } });
  assert.equal(again.status, 200);
  assert.equal(fac.settle, start + 1);

  // The same payment does not open another letter once refused on chain, nor one with another price.
  const other = await xiste.seal(sample, { price: "0.06", payTo: SELLER });
  assert.equal((await fetch(`${url}/v1/letters/${other.id}`, { headers: { "payment-signature": signed } })).status, 402);

  // A changed signature is refused.
  const p = JSON.parse(atob(signed));
  p.payload.authorization.nonce = `0x${"00".repeat(32)}`;
  assert.equal(
    (await fetch(`${url}/v1/letters/${r.id}`, { headers: { "payment-signature": btoa(JSON.stringify(p)) } })).status,
    402,
  );
});

test("no content without a settled payment", async () => {
  const r = await xiste.seal(sample, { price: "0.05", payTo: SELLER });
  const buyer = new Xiste({ relay: url, fetch: payingFetch({ privateKey: KEY, maxUsd: "0.10" }) });
  fac.refuse = true;
  await assert.rejects(buyer.open(r.code), { status: 402 });
  fac.refuse = false;
  fac.down = true;
  await assert.rejects(buyer.open(r.code), { status: 503 });
  fac.down = false;
  assert.ok((await buyer.open(r.code)).content);
});

test("the buyer cap blocks a price above it", async () => {
  const r = await xiste.seal(sample, { price: "5", payTo: SELLER });
  const before = fac.verify;
  const buyer = new Xiste({ relay: url, fetch: payingFetch({ privateKey: KEY, maxUsd: "0.10" }) });
  await assert.rejects(buyer.open(r.code), /cap/);
  assert.equal(fac.verify, before);
});
