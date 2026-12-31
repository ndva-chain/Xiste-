import assert from "node:assert/strict";
import { test } from "node:test";
import { createCode, fromB64, open, redact, seal, toB64 } from "../src/core.js";

const sample = { goal: "Ship the billing page", next: ["Write the tests"], notes: "Réunion lundi ✓" };

test("seals and opens, including accents and emoji", async () => {
  const code = createCode();
  const { data } = await seal(sample, code);
  assert.deepEqual(await open(data, code), sample);
});

test("a wrong code and any altered byte are refused", async () => {
  const code = createCode();
  const { data } = await seal(sample, code);
  await assert.rejects(open(data, createCode()), /wrong code/);
  const bytes = fromB64(data);
  for (const i of [1, 13, 600, bytes.length - 1]) {
    const bad = bytes.slice();
    bad[i] ^= 1;
    await assert.rejects(open(toB64(bad), code), /wrong code/);
  }
});

test("size is hidden inside a bucket", async () => {
  const a = await seal({ goal: "a" }, createCode());
  const b = await seal({ goal: "a much longer goal ".repeat(20) }, createCode());
  assert.equal(a.size, b.size);
});

test("common secrets are removed, ordinary hashes are kept", () => {
  const hash = `0x${"ab".repeat(32)}`;
  const { value, found } = redact({
    notes: `tx ${hash}`,
    facts: [
      `private key: ${hash}`,
      `token sk-ant-${"a1b2".repeat(6)}`,
      `ghp_${"a".repeat(36)}`,
      "password = hunter2hunter2",
      "seed phrase: one two three four five six seven eight nine ten eleven twelve",
    ],
  });
  assert.equal(value.notes, `tx ${hash}`);
  assert.equal(found.length, 5);
  assert.ok(!/abab|hunter2|a1b2|aaaa|eleven/.test(value.facts.join()));
});
