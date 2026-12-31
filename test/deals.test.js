import assert from "node:assert/strict";
import { test } from "node:test";
import { createWalletClient, erc20Abi, http, parseEther, zeroAddress } from "viem";
import { compileOne } from "../scripts/compile.js";
import { Deals, escrowArtifact, receiptOf } from "../src/deals.js";
import { Obelisk } from "../src/index.js";
import { agent, startChain, startRelay } from "./helpers.js";

const { publicClient, walletClient } = await startChain();
const { url, create } = await startRelay();
const rpc = (method, params) => publicClient.request({ method, params });
const deploy = async (args) =>
  (await publicClient.waitForTransactionReceipt({ hash: await walletClient.deployContract({ ...escrowArtifact, args }) }))
    .contractAddress;
const vault = agent().address;
const escrow = await deploy([walletClient.account.address, vault, 100n]); // 1% fee
const balance = (address) => publicClient.getBalance({ address });
const wallet = async () => {
  const account = agent();
  await rpc("anvil_setBalance", [account.address, "0x56BC75E2D63100000"]);
  return {
    account,
    deals: new Deals({
      escrow,
      publicClient,
      walletClient: createWalletClient({ account, chain: publicClient.chain, transport: http(), pollingInterval: 20 }),
    }),
  };
};
const later = async (seconds) => {
  await rpc("evm_increaseTime", [seconds]);
  await rpc("evm_mine", []);
};
const now = async () => Number((await publicClient.getBlock()).timestamp);
const open = async (more = {}) => {
  const [payer, payee] = [await wallet(), await wallet()];
  const { id } = await payer.deals.create({
    payee: payee.account.address,
    amount: parseEther("1"),
    terms: "Translate the spec",
    deliverBy: (await now()) + 3600,
    reviewPeriod: 600,
    ...more,
  });
  return { payer, payee, id };
};
const says = (name) => (e) => e.message.includes(name) || assert.fail(`expected ${name}, got ${e.shortMessage ?? e.message}`);

test("work is delivered with a receipt from memory, checked, then paid", async () => {
  const { payer, payee, id } = await open();
  const memory = await create({ account: payee.account });
  await memory.remember("Notes taken before the work");
  await payee.deals.deliver(id, memory, "Spec translated, 14 pages, file at ipfs://example");
  await memory.remember("Something unrelated afterwards");

  const seen = await Obelisk.open(memory.code, { relay: url });
  const { entry, deal } = await payer.deals.inspect(id, seen);
  assert.equal(entry.text, "Spec translated, 14 pages, file at ipfs://example");
  assert.equal(deal.status, "delivered");
  assert.ok(payer.deals.matchesTerms(deal, "Translate the spec"));
  assert.ok(!payer.deals.matchesTerms(deal, "Translate the spec for free"));

  const before = await balance(payee.account.address);
  await payer.deals.release(id);
  assert.equal((await balance(payee.account.address)) - before, parseEther("0.99"));
  assert.equal(await balance(vault), parseEther("0.01"));
  assert.equal((await payer.deals.get(id)).status, "released");
});

test("a receipt cannot be passed off with another memory", async () => {
  const { payer, payee, id } = await open();
  const memory = await create({ account: payee.account });
  const stranger = await create();
  await assert.rejects(payee.deals.deliver(id, stranger, "x"), /Only the payee/);
  await payee.deals.deliver(id, memory, "done");
  await stranger.remember("done");
  await assert.rejects(payer.deals.inspect(id, stranger), /not written by the payee/);
  const second = await create({ account: payee.account });
  await second.remember("done");
  await assert.rejects(payer.deals.inspect(id, second), /not in this memory/);
  assert.notEqual(receiptOf(memory.space.id, 1, memory.head.stateRoot), receiptOf(memory.space.id, 2, memory.head.stateRoot));
});

test("work done for one deal cannot be handed in for another", async () => {
  const { payer, payee, id } = await open();
  const memory = await create({ account: payee.account });
  await payee.deals.deliver(id, memory, "done");
  const next = await payer.deals.create({
    payee: payee.account.address,
    amount: 1n,
    terms: "More",
    deliverBy: (await now()) + 60,
  });
  const { request } = await publicClient.simulateContract({
    address: escrow,
    abi: escrowArtifact.abi,
    functionName: "deliver",
    args: [next.id, receiptOf(memory.space.id, 1, memory.head.stateRoot)],
    account: payee.account,
  });
  await publicClient.waitForTransactionReceipt({ hash: await payee.deals.walletClient.writeContract(request) });
  await assert.rejects(payer.deals.inspect(next.id, memory), /not written for deal/);
});

test("silence pays the payee, and only after the review", async () => {
  const { payer, payee, id } = await open();
  await payee.deals.deliver(id, await create({ account: payee.account }), "done");
  await assert.rejects(payer.deals.claim(id), says("TooEarly"));
  await assert.rejects(payer.deals.reclaim(id), says("WrongStatus"));
  await later(601);
  await payee.deals.claim(id);
  assert.equal((await payee.deals.get(id)).status, "released");
  await assert.rejects(payer.deals.release(id), says("WrongStatus"));
});

test("nothing delivered: the payer takes the money back, without a fee", async () => {
  const { payer, payee, id } = await open();
  await assert.rejects(payer.deals.reclaim(id), says("TooEarly"));
  await assert.rejects(payee.deals.release(id), says("NotAllowed"));
  await assert.rejects(payee.deals.dispute(id), says("NotAllowed")); // no arbiter, no dispute
  await later(3601);
  await assert.rejects(payee.deals.deliver(id, await create({ account: payee.account }), "late"), says("TooLate"));
  const [mine, fees] = [await balance(payer.account.address), await balance(vault)];
  await payer.deals.reclaim(id);
  assert.ok((await balance(payer.account.address)) - mine > parseEther("0.999"));
  assert.equal(await balance(vault), fees);
});

test("arbiters settle a dispute by majority", async () => {
  const judges = [await wallet(), await wallet(), await wallet()];
  const { payer, payee, id } = await open({ arbiters: judges.map((j) => j.account.address) });
  await payee.deals.deliver(id, await create({ account: payee.account }), "done");
  await payer.deals.dispute(id);
  await assert.rejects(payee.deals.claim(id), says("WrongStatus"));
  await assert.rejects(payer.deals.vote(id, false), says("NotAllowed"));
  await judges[0].deals.vote(id, false);
  await assert.rejects(judges[0].deals.vote(id, false), says("AlreadyVoted"));
  assert.equal((await payer.deals.get(id)).status, "disputed");
  await judges[1].deals.vote(id, false);
  assert.equal((await payer.deals.get(id)).status, "refunded");
  await assert.rejects(judges[2].deals.vote(id, true), says("WrongStatus"));
});

test("a dispute nobody judges is refunded after 30 days", async () => {
  const { payer, payee, id } = await open({ arbiters: [agent().address] });
  await payee.deals.dispute(id);
  await assert.rejects(payer.deals.expire(id), says("TooEarly"));
  await later(30 * 86_400 + 1);
  await payer.deals.expire(id);
  assert.equal((await payer.deals.get(id)).status, "refunded");
});

test("bad terms are refused, and a payee that rejects money does not block the deal", async () => {
  const { payer, payee, id } = await open();
  const base = { payee: payee.account.address, amount: 1n, terms: "t", deliverBy: (await now()) + 60 };
  for (const bad of [
    { payee: payer.account.address },
    { payee: zeroAddress },
    { amount: 0n },
    { deliverBy: 1 },
    { arbiters: [payee.account.address] },
    { arbiters: [vault, vault] },
  ])
    await assert.rejects(payer.deals.create({ ...base, ...bad }), says("InvalidTerms"));
  await assert.rejects(payer.deals.create({ ...base, terms: " " }), /terms are required/);
  await rpc("anvil_setCode", [payee.account.address, "0x5f5ffd"]);
  await payer.deals.release(id);
  const owed = await publicClient.readContract({
    address: escrow,
    abi: escrowArtifact.abi,
    functionName: "owed",
    args: [payee.account.address, zeroAddress],
  });
  assert.equal(owed, parseEther("0.99"));
  await rpc("anvil_setCode", [payee.account.address, "0x"]);
  await payee.deals.withdraw();
  await assert.rejects(payee.deals.withdraw(), says("NothingOwed"));
});

test("tokens work like the native coin, approval included", async () => {
  const source = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
contract Token is ERC20("T", "T") { constructor(address to) { _mint(to, 1000); } }`;
  const { payer, payee } = await open();
  const token = (
    await publicClient.waitForTransactionReceipt({
      hash: await walletClient.deployContract({ ...compileOne(source, "Token"), args: [payer.account.address] }),
    })
  ).contractAddress;
  const { id } = await payer.deals.create({
    payee: payee.account.address,
    token,
    amount: 1000n,
    terms: "t",
    deliverBy: (await now()) + 60,
  });
  await payer.deals.release(id);
  const held = (who) => publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
  assert.deepEqual([await held(payee.account.address), await held(vault), await held(escrow)], [990n, 10n, 0n]);
});
