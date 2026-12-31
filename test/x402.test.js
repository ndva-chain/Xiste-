import assert from "node:assert/strict";
import { test } from "node:test";
import { Obelisk } from "../src/index.js";
import { payingFetch } from "../src/pay.js";
import { toAtomic } from "../src/x402.js";
import { agent, startFacilitator, startRelay } from "./helpers.js";

const KEY = `0x${"11".repeat(32)}`; // throwaway test key
const SELLER = "0x000000000000000000000000000000000000dEaD";
const { state, facilitator } = await startFacilitator();
const { url, create } = await startRelay({ facilitator });
const buy = (m, more = {}) =>
  Obelisk.open(m.code, { relay: url, fetch: payingFetch({ privateKey: KEY, maxUsd: "0.10", ...more }) });
const paid = async (price, n = 1) => {
  const m = await create({ price, payTo: SELLER });
  for (let i = 0; i < n; i++) await m.remember(`Finding ${i}`);
  return m;
};

test("prices are exact", () => {
  assert.equal(toAtomic("0.05"), "50000");
  assert.equal(toAtomic("0.000001"), "1");
  assert.equal(toAtomic("19.99"), "19990000");
  assert.throws(() => toAtomic("0.0000001"));
});

test("a buyer pays once and reads every page", async () => {
  const m = await paid("0.05", 105);
  await assert.rejects(Obelisk.open(m.code, { relay: url }), { status: 402 });
  const start = state.settle;
  const r = await buy(m);
  assert.equal(r.entries.length, 105);
  await r.sync();
  assert.equal(state.settle, start + 1);
});

test("the owner reads without paying", async () => {
  const account = agent();
  const m = await create({ account, price: "0.05", payTo: SELLER });
  await m.remember("mine");
  assert.equal((await Obelisk.open(m.code, { relay: url, account })).entries.length, 1);
});

test("a lost answer is not paid twice, and a payment fits one memory only", async () => {
  const [m, other] = [await paid("0.05"), await paid("0.06")];
  let signed;
  const recorder = (i, o) => {
    const q = new Request(i, o);
    signed = q.headers.get("payment-signature") ?? signed;
    return fetch(q);
  };
  await buy(m, { fetch: recorder });
  const start = state.settle;
  const again = (id, s = signed) => fetch(`${url}/v1/spaces/${id}/entries`, { headers: { "payment-signature": s } });
  assert.equal((await again(m.space.id)).status, 200);
  assert.equal((await again(other.space.id)).status, 402);
  const p = JSON.parse(atob(signed));
  p.payload.authorization.nonce = `0x${"00".repeat(32)}`;
  assert.equal((await again(m.space.id, btoa(JSON.stringify(p)))).status, 402);
  assert.equal(state.settle, start);
});

test("no content without a settled payment", async () => {
  const m = await paid("0.05");
  state.refuse = true;
  await assert.rejects(buy(m), { status: 402 });
  state.refuse = false;
  state.down = true;
  await assert.rejects(buy(m), { status: 503 });
  state.down = false;
  assert.equal((await buy(m)).entries.length, 1);
});

test("the buyer's cap blocks a price above it", async () => {
  const m = await paid("5");
  const start = state.verify;
  await assert.rejects(buy(m), /cap/);
  assert.equal(state.verify, start);
});

test("a price needs terms signed by the owner", async () => {
  await assert.rejects(create({ price: "0", payTo: SELLER }), { status: 400 });
  await assert.rejects(create({ price: "1" }), { status: 400 });
  const tamper = (u, i) => {
    const b = JSON.parse(i.body);
    b.terms.payTo = "0x1111111111111111111111111111111111111111";
    return fetch(u, { ...i, body: JSON.stringify(b) });
  };
  await assert.rejects(create({ price: "1", payTo: SELLER, fetch: tamper }), { status: 403 });
});
