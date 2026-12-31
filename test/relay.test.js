import assert from "node:assert/strict";
import { test } from "node:test";
import { derive, Xiste } from "../src/client.js";
import { createRelay } from "../src/server.js";
import { listen, SELLER, sample, startRelay } from "./helpers.js";

const { store, url, xiste } = await startRelay();

test("the relay never receives the code, the key or the text", async () => {
  const sent = [];
  const spy = new Xiste({
    relay: url,
    fetch: (u, i) => {
      sent.push(u + JSON.stringify(i));
      return fetch(u, i);
    },
  });
  const r = await spy.seal({ goal: "UNIQUE-MARKER-42" });
  await spy.open(r.code);
  await spy.revoke(r.code, r.ownerToken);
  const all = sent.join();
  assert.equal(sent.length, 3);
  assert.ok(!all.includes("UNIQUE-MARKER-42"));
  assert.ok(!all.includes(r.code.slice(6)));
  assert.ok(all.includes((await derive(r.code)).id));
});

test("stores, updates in place, then revokes", async () => {
  const r = await xiste.seal(sample);
  await xiste.update(r.code, r.ownerToken, { goal: "New goal" });
  assert.equal((await xiste.open(r.code)).content.goal, "New goal");
  await assert.rejects(xiste.revoke(r.code, "x".repeat(43)), { status: 403 });
  await assert.rejects(xiste.update(r.code, "x".repeat(43), sample), { status: 403 });
  await xiste.revoke(r.code, r.ownerToken);
  await assert.rejects(xiste.open(r.code), { status: 404 });
});

test("maxReads holds when many readers arrive at once", async () => {
  const r = await xiste.seal(sample, { maxReads: 2 });
  await xiste.info(r.code); // does not use a read
  const got = await Promise.allSettled(Array.from({ length: 12 }, () => xiste.open(r.code)));
  assert.equal(got.filter((x) => x.status === "fulfilled").length, 2);
});

test("expired letters are gone", async () => {
  const r = await xiste.seal(sample, { ttl: 60 });
  assert.ok(store.get(r.id));
  assert.equal(store.get(r.id, Date.now() + 61_000), undefined);
  store.sweep(Date.now() + 61_000);
  await assert.rejects(xiste.open(r.code), { status: 404 });
});

test("bad input is refused", async () => {
  await assert.rejects(xiste.seal({ notes: "no goal" }), /goal/);
  for (const o of [
    { ttl: 1 },
    { ttl: 1.5 },
    { maxReads: 0 },
    { price: "0" },
    { price: "1e3", payTo: SELLER },
    { price: "1" },
    { price: "1", payTo: SELLER, maxReads: 1 },
  ])
    await assert.rejects(xiste.seal(sample, o), { status: 400 }, JSON.stringify(o));
  const post = (body) =>
    fetch(`${url}/v1/letters`, { method: "POST", headers: { authorization: `Bearer ${"t".repeat(43)}` }, body });
  assert.equal((await post("nope")).status, 400);
  assert.equal((await post(JSON.stringify({ id: "a".repeat(22), data: "aGVsbG8" }))).status, 400);
  assert.equal((await fetch(`${url}/../package.json`)).status, 404);
});

test("rate limit", async () => {
  const s = createRelay({ rateLimit: 3 });
  const u = await listen(s);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(`${u}/health`)).status);
  s.close();
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
});
