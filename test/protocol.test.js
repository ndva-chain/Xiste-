import assert from "node:assert/strict";
import { test } from "node:test";
import { hashDomain, hashTypedData, toBytes } from "viem";
import { deltaCommitment, deriveSpaceId, nextStateRoot, signedBy, transitionId, typedData } from "../src/protocol.js";
import { agent } from "./helpers.js";

// Values published with the ERC-8350 draft: https://eips.ethereum.org/assets/eip-8350/test-vectors-v1.json
const V = {
  controller: "0x2222222222222222222222222222222222222222",
  spaceSalt: `0x${"dd".repeat(32)}`,
  payload: '{"op":"upsert","resourceId":"memory-42","value":"prefers dark mode"}',
  deltaSalt: `0x${"aa".repeat(32)}`,
  delta: {
    spaceId: "0xef5037465ae0323637cb58434eb554ae4a1fe1131bcc10888900f2d4cbe349d8",
    sequence: 1,
    prevStateRoot: `0x${"00".repeat(32)}`,
    deltaCommitment: "0x2cf1dc108cc32cfe1617db756a7c793f383b67165ea1bb542f456dc6100f967d",
    provenanceCommitment: "0x4791ee5d37e8fc775d00f82c3d451e6d313aa5fe16dd94de5efdbbb39dc0f05c",
    profileId: "0x2f53a8c7cdfafe7559a285db700638113866e8605b81c9454f0936d67ddbd759",
    locatorCommitment: "0xc5ff571b8429eecd969f718fc45e45017c0d3a217dff401ad1cc752686bac812",
  },
  transitionId: "0xdd00dd6eb3aec704b5455502647a0caacf23be6c724eda4a60d9645291e7f4e5",
  nextStateRoot: "0x9684a8d3571c5cd9c1e3abb1b0c0797b9fef6965e9002aeefba91e8cb1163754",
  domainSeparator: "0xc8e1b4a128b4de377427c24ccea92cac6d7c77f8fe55f4b2984432bbc3b3d5b9",
  digest: "0xaa76377b6dc395d65e2c346a4ff3176bcbe3d27223e01b68be450f81f0f5f494",
  on: { chainId: 1, registry: "0x4444444444444444444444444444444444444444" },
};

test("matches the published ERC-8350 vectors", () => {
  assert.equal(deriveSpaceId(V.controller, V.spaceSalt), V.delta.spaceId);
  assert.equal(deltaCommitment(toBytes(V.payload), { profileId: V.delta.profileId, salt: V.deltaSalt }), V.delta.deltaCommitment);
  assert.equal(transitionId(V.delta), V.transitionId);
  assert.equal(nextStateRoot(V.delta.prevStateRoot, V.transitionId), V.nextStateRoot);
  const data = typedData(V.on, "ExperienceDelta", V.delta);
  const EIP712Domain = [
    ["name", "string"],
    ["version", "string"],
    ["chainId", "uint256"],
    ["verifyingContract", "address"],
  ].map(([name, type]) => ({ name, type }));
  assert.equal(hashDomain({ domain: data.domain, types: { EIP712Domain } }), V.domainSeparator);
  assert.equal(hashTypedData(data), V.digest);
});

test("signatures are bound to the signer, the message, the chain and the registry", async () => {
  const [a, b] = [agent(), agent()];
  const s = await a.signTypedData(typedData(V.on, "ExperienceDelta", V.delta));
  const ok = (who, on, d, sig) => signedBy(who.address, on, "ExperienceDelta", d, sig);
  assert.equal(await ok(a, V.on, V.delta, s), true);
  assert.equal(await ok(b, V.on, V.delta, s), false);
  assert.equal(await ok(a, V.on, { ...V.delta, sequence: 2 }, s), false);
  assert.equal(await ok(a, { ...V.on, chainId: 8453 }, V.delta, s), false);
  assert.equal(await ok(a, { ...V.on, registry: V.controller }, V.delta, s), false);
});

test("the malleable twin of a signature is refused", async () => {
  const a = agent();
  const s = await a.signTypedData(typedData(V.on, "ExperienceDelta", V.delta));
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const twin = `${s.slice(0, 66)}${(N - BigInt(`0x${s.slice(66, 130)}`)).toString(16).padStart(64, "0")}${s.endsWith("1b") ? "1c" : "1b"}`;
  assert.equal(await signedBy(a.address, V.on, "ExperienceDelta", V.delta, twin), false);
});
