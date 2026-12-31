import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../scripts/compile.js";
import { anchor, artifact, verifyOnChain } from "../src/anchor.js";
import { escrowArtifact } from "../src/deals.js";
import { EMPTY_HEAD, typedData } from "../src/protocol.js";
import { agent, startChain, startRelay } from "./helpers.js";

const chain = await startChain();
const { publicClient, walletClient, registry } = chain;
const { create } = await startRelay();
const on = { chainId: 31337, registry };
const call = (functionName, args, account = walletClient.account) =>
  publicClient.simulateContract({ address: registry, abi: artifact.abi, functionName, args, account });
const register = (s) => [s.id, s.controller, s.authorizer, s.salt, s.signature];
const step = ({ delta, signature }) => [{ ...delta, sequence: BigInt(delta.sequence) }, signature];
const reverts = (p, name) =>
  assert.rejects(p, (e) => e.message.includes(name) || assert.fail(`expected ${name}, got ${e.shortMessage}`));

test("the committed bytecode comes from the committed source", () => {
  const fresh = compile();
  assert.deepEqual(fresh.ObeliskRegistry, artifact);
  assert.deepEqual(fresh.ObeliskEscrow, escrowArtifact);
});

test("a memory is anchored by someone else, bit for bit", async () => {
  const m = await create(on);
  for (const t of ["one", "two", "three"]) await m.remember(t);
  assert.equal((await verifyOnChain(m, publicClient)).status, "not anchored");
  const gas = [];
  const r = await anchor(m, { ...chain, onStep: (s) => gas.push(Number(s.gas)) });
  assert.deepEqual(r, { status: "fully anchored", anchored: 3, total: 3 });
  const [id, root, sequence] = await publicClient.readContract({
    address: registry,
    abi: artifact.abi,
    functionName: "head",
    args: [m.space.id],
  });
  assert.deepEqual({ transitionId: id, stateRoot: root, sequence: Number(sequence) }, m.head);
  assert.ok(
    gas.slice(2).every((g) => g < 75_000),
    `gas per entry: ${gas}`,
  );

  await m.remember("four");
  assert.equal((await verifyOnChain(m, publicClient)).status, "partly anchored");
  assert.equal((await anchor(m, chain)).anchored, 4);
});

test("entries hidden from a brand new reader are caught by the chain", async () => {
  const m = await create(on);
  for (const t of ["one", "two", "three"]) await m.remember(t);
  await anchor(m, chain);
  const shown = { space: m.space, raw: m.raw.slice(0, 2), head: { ...m.head, sequence: 2, stateRoot: m.raw[1].stateRoot } };
  await assert.rejects(verifyOnChain(shown, publicClient), /being hidden/);
  const forked = { ...m, space: m.space, head: m.head, raw: [...m.raw.slice(0, 2), { stateRoot: EMPTY_HEAD.stateRoot }] };
  await assert.rejects(verifyOnChain(forked, publicClient), /differs/);
});

test("the contract refuses what it should", async () => {
  const m = await create(on);
  await m.remember("one");
  await m.remember("two");
  const [first, second] = m.raw;
  await reverts(call("head", [m.space.id]), "UnknownSpace");
  await reverts(call("commitTransition", step(first)), "UnknownSpace");
  await reverts(call("registerSpace", [`0x${"11".repeat(32)}`, ...register(m.space).slice(1)]), "BadSpaceId");
  await reverts(call("registerSpace", register({ ...m.space, authorizer: agent().address })), "BadSignature");
  const send = async (f, a) =>
    publicClient.waitForTransactionReceipt({ hash: await walletClient.writeContract((await call(f, a)).request) });
  await send("registerSpace", register(m.space));
  await reverts(call("registerSpace", register(m.space)), "AlreadyRegistered");
  await reverts(call("commitTransition", step(second)), "WrongSequence");
  await reverts(call("commitTransition", step({ ...first, signature: second.signature })), "BadSignature");
  await reverts(call("commitTransition", step({ ...first, signature: "0x" })), "BadSignature");
  await reverts(call("commitTransition", step({ ...first, signature: `${first.signature}00` })), "BadSignature");
  await reverts(
    call("commitTransition", step({ ...first, delta: { ...first.delta, deltaCommitment: `0x${"00".repeat(32)}` } })),
    "EmptyCommitment",
  );
  await reverts(
    call("commitTransition", step({ ...first, delta: { ...first.delta, prevStateRoot: `0x${"01".repeat(32)}` } })),
    "WrongRoot",
  );
  await send("commitTransition", step(first));
  await reverts(call("commitTransition", step(first)), "WrongSequence");
});

test("a signature for one registry is worthless on another", async () => {
  const m = await create({ chainId: 31337, registry: await chain.deploy() });
  await reverts(call("registerSpace", register(m.space)), "BadSignature");
});

test("the controller can hand over writing, once per signature", async () => {
  const account = agent();
  const next = agent();
  const m = await create({ ...on, account });
  await m.remember("one");
  await anchor(m, chain);
  const domain = typedData(m.space, "ExperienceDelta", m.raw[0].delta).domain;
  const types = {
    SpaceAuthorization: [
      ["spaceId", "bytes32"],
      ["newController", "address"],
      ["newAuthorizer", "address"],
      ["nonce", "uint64"],
    ].map(([name, type]) => ({ name, type })),
  };
  const message = { spaceId: m.space.id, newController: account.address, newAuthorizer: next.address, nonce: 1n };
  const signature = await account.signTypedData({ domain, types, primaryType: "SpaceAuthorization", message });
  const args = [m.space.id, account.address, next.address, signature];
  await publicClient.waitForTransactionReceipt({
    hash: await walletClient.writeContract((await call("updateSpaceAuthorization", args)).request),
  });
  await reverts(call("updateSpaceAuthorization", args), "BadSignature");
  await m.remember("two");
  await reverts(call("commitTransition", step(m.raw[1])), "BadSignature");
  // The new authorizer may also call directly, with no signature.
  await call("commitTransition", step({ ...m.raw[1], signature: "0x" }), next.address);
});

test("smart accounts sign with ERC-1271, and a refusing one falls back to its key", async () => {
  const setCode = (address, code) => publicClient.request({ method: "anvil_setCode", params: [address, code] });
  // Runtime code that answers every call with one word: the ERC-1271 magic value, or a dirty copy of it.
  const answers = {
    accepts: "0x631626ba7e60e01b5f5260205ff3",
    dirty: "0x631626ba7e60e01b6001175f5260205ff3",
    empty: "0x00",
    reverts: "0x5f5ffd",
  };
  const m = await create(on);
  const junk = `0x${"22".repeat(80)}`;
  const args = (signature) => register({ ...m.space, signature });
  await setCode(m.space.controller, answers.accepts);
  await call("registerSpace", args(junk));
  for (const code of [answers.dirty, answers.empty, answers.reverts]) {
    await setCode(m.space.controller, code);
    await reverts(call("registerSpace", args(junk)), "BadSignature");
    await call("registerSpace", args(m.space.signature));
  }
});
