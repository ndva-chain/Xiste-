import assert from "node:assert/strict";
import { test } from "node:test";
import { Obelisk, readCode, redact, search } from "../src/index.js";
import { agent, startRelay } from "./helpers.js";

const { store, url, create } = await startRelay();
const read = (m, more) => Obelisk.open(m.code, { relay: url, ...more });
// A relay that changes what it returns.
const lying = (change) => async (u, i) => {
  const res = await fetch(u, i);
  if (!String(u).includes("/entries?")) return res;
  return new Response(JSON.stringify(change(await res.json())), { status: res.status });
};
const filled = async (n = 3) => {
  const m = await create();
  for (let i = 1; i <= n; i++) await m.remember(`Entry number ${i}`, { type: "fact", tags: ["count"] });
  return m;
};

test("one agent writes, another reads and verifies", async () => {
  const m = await create();
  await m.remember("Billing moves to USDC. Réunion lundi ✓", { type: "decision", tags: ["billing"] });
  const { sequence, stateRoot } = await m.remember("Refund path is not written yet", { type: "task" });
  assert.equal(sequence, 2);
  const r = await read(m);
  assert.deepEqual(
    r.entries.map((e) => [e.sequence, e.type]),
    [
      [1, "decision"],
      [2, "task"],
    ],
  );
  assert.equal(r.entries[0].text, "Billing moves to USDC. Réunion lundi ✓");
  assert.equal(r.head.stateRoot, stateRoot);
  assert.throws(() => r.remember("x"), /Read-only/);
  await assert.rejects(read(m, { account: agent() }), /does not own/);
});

test("the relay never receives the code, the key or the text", async () => {
  const sent = [];
  const spy = (u, i) => {
    sent.push(`${u} ${JSON.stringify(i)}`);
    return fetch(u, i);
  };
  const m = await create({ fetch: spy });
  await m.remember("UNIQUE-MARKER-42 is the plan");
  await m.forget();
  const all = sent.join();
  assert.equal(sent.length, 3);
  assert.ok(!all.includes("MARKER") && !all.includes(m.code.slice(8)) && !all.includes(m.code.slice(8, 48)));
});

test("a reader catches every way a relay can lie", async () => {
  const m = await filled(3);
  const other = await filled(3);
  const theirs = store.entries(other.space.id, 0, 10);
  const lies = {
    "altered content": [(p) => (p.entries[1].data = `${p.entries[1].data.slice(0, -4)}AAAA`), /altered/],
    "missing entry": [(p) => p.entries.splice(1, 1), /missing/],
    "swapped entries": [(p) => p.entries.reverse(), /missing|repeated/],
    "repeated entry": [(p) => p.entries.splice(1, 0, p.entries[0]), /repeated/],
    "entry from another agent": [(p) => (p.entries[0] = theirs[0]), /another space/],
    "forged signature": [(p) => (p.entries[2].signature = theirs[2].signature), /not signed/],
    "announced but withheld": [(p) => (p.entries = []), /did not send/],
  };
  for (const [name, [change, expected]] of Object.entries(lies)) {
    const f = lying((p) => {
      change(p);
      return p;
    });
    await assert.rejects(read(m, { fetch: f }), expected, name);
  }
  assert.equal((await read(m)).entries.length, 3);
});

test("a relay cannot take back entries a reader has seen", async () => {
  const m = await filled(3);
  let hide = false;
  const f = lying((p) => (hide ? { entries: [], head: { ...p.head, sequence: 2 } } : p));
  const r = await read(m, { fetch: f });
  hide = true;
  await assert.rejects(r.sync(), /Rollback/);
});

test("the relay refuses what is not signed by the agent", async () => {
  const [m, other] = [await filled(1), await filled(1)];
  const post = async (space, body) =>
    (await fetch(`${url}/v1/spaces/${space}/entries`, { method: "POST", body: JSON.stringify(body) })).status;
  const [mine] = store.entries(m.space.id, 0, 1);
  const next = { ...mine, delta: { ...mine.delta, sequence: 2, prevStateRoot: m.head.stateRoot } };
  assert.equal(await post(m.space.id, next), 422);
  assert.equal(await post(m.space.id, mine), 409);
  assert.equal(await post(other.space.id, { ...next, delta: { ...next.delta, prevStateRoot: other.head.stateRoot } }), 422);
  assert.equal(await post(m.space.id, { ...next, data: "aGVsbG8" }), 400);
  assert.equal(await post(m.space.id, { nonsense: true }), 400);
  assert.equal(await post(`0x${"0".repeat(64)}`, next), 404);
});

test("two sessions of one agent write at once without losing anything", async () => {
  const account = agent();
  const a = await Obelisk.create({ relay: url, account });
  const b = await Obelisk.open(a.code, { relay: url, account });
  await Promise.all([1, 2, 3, 4].flatMap((n) => [a.remember(`a${n}`), b.remember(`b${n}`)]));
  const r = await read(a);
  assert.equal(r.entries.length, 8);
  assert.deepEqual(r.entries.map((e) => e.text).sort(), ["a1", "a2", "a3", "a4", "b1", "b2", "b3", "b4"]);
});

test("long memories load page by page", async () => {
  const m = await filled(105);
  assert.equal((await read(m)).entries.length, 105);
});

test("only the owner can delete, and nothing is left", async () => {
  const m = await filled(2);
  assert.equal((await fetch(`${url}/v1/spaces/${m.space.id}`, { method: "DELETE" })).status, 403);
  await m.forget();
  await assert.rejects(read(m), { status: 404 });
  assert.equal(store.entries(m.space.id, 0, 10).length, 0);
});

test("a memory expires when it is no longer used", async () => {
  const m = await create({ ttl: 60 });
  await m.remember("short lived");
  store.sweep(Date.now() + 61_000);
  await assert.rejects(read(m), { status: 404 });
});

test("a code carries the writer's address, and bad codes are refused", async () => {
  const m = await filled(1);
  assert.equal((await readCode(m.code)).controller, m.space.controller);
  await assert.rejects(readCode("obelisk_nope"), /Not a valid/);
  // Same secret, another writer: a different space, so the forger's entries are never even looked up.
  const forged = m.code.slice(0, -6) + (m.code.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA");
  await assert.rejects(read({ code: forged }), { status: 404 });
});

test("common secrets are removed, ordinary hashes are kept", async () => {
  const hash = `0x${"ab".repeat(32)}`;
  const m = await create();
  const { removed } = await m.remember(`tx ${hash}, private key: ${hash}, ghp_${"a".repeat(36)}, password = hunter2hunter2`);
  assert.equal(removed.length, 3);
  assert.equal(m.entries[0].text.split(hash).length, 2);
  assert.ok(!/hunter2|aaaa/.test(m.entries[0].text));
  assert.equal(redact({ text: "nothing here" }).found.length, 0);
});

test("recall ranks by meaning of the words and respects the budget", () => {
  const e = (sequence, text, type = "note") => ({ sequence, text, type, tags: [], at: "" });
  const entries = [
    e(1, "We chose Base because customers already hold funds there", "decision"),
    e(2, "The logo is black"),
    e(3, "Refunds need a second signature"),
    e(4, "Customers asked for monthly invoices"),
  ];
  assert.equal(search(entries, "why did we choose base")[0].sequence, 1);
  assert.equal(search(entries, "refund signatures")[0].sequence, 3);
  assert.equal(search(entries, "zebra").length, 0);
  assert.equal(search(entries, "customers", { limit: 1 }).length, 1);
  const long = Array.from({ length: 50 }, (_, i) => e(i + 1, `customer ${"detail ".repeat(40)}`));
  const got = search(long, "customer", { maxTokens: 300, limit: 50 });
  assert.ok(got.length >= 1 && got.reduce((n, x) => n + x.text.length / 4, 0) <= 300);
});
