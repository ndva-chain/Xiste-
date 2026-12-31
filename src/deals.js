// Deals between agents: the payer locks the money, the payee delivers with a receipt from its own memory.
import { readFileSync } from "node:fs";
import {
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  keccak256,
  toBytes,
  zeroAddress,
} from "viem";

export const escrowArtifact = JSON.parse(readFileSync(new URL("../contracts/ObeliskEscrow.json", import.meta.url), "utf8"));
export const STATUS = ["none", "funded", "delivered", "disputed", "released", "refunded"];
const abi = escrowArtifact.abi;
const RECEIPT = keccak256(toBytes("obelisk.delivery.v1"));

/** Names one signed entry of one memory. Anyone who can read that memory can check it. */
export const receiptOf = (spaceId, sequence, stateRoot) =>
  keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }],
      [RECEIPT, spaceId, BigInt(sequence), stateRoot],
    ),
  );

export class Deals {
  constructor({ escrow, publicClient, walletClient }) {
    this.escrow = getAddress(escrow);
    this.publicClient = publicClient;
    this.walletClient = walletClient;
  }

  get #me() {
    if (!this.walletClient) throw new Error("A wallet is needed for this");
    return this.walletClient.account;
  }

  /** The transaction without sending it, for a signer that lives elsewhere. */
  build(functionName, args, value = 0n) {
    return { to: this.escrow, value, data: encodeFunctionData({ abi, functionName, args }) };
  }

  async #send(functionName, args, { address = this.escrow, abi: a = abi, value } = {}) {
    // Simulating first turns a revert into its name, before any gas is spent.
    const { request } = await this.publicClient.simulateContract({
      address,
      abi: a,
      functionName,
      args,
      value,
      account: this.#me,
    });
    const hash = await this.walletClient.writeContract(request);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} failed`);
    return receipt;
  }

  /** Locks `amount` (smallest unit) for `payee`. `terms` is the text both sides agreed to; only its hash goes on chain. */
  async create({ payee, amount, terms, deliverBy, reviewPeriod = 3600, token = zeroAddress, arbiters = [], threshold }) {
    if (typeof terms !== "string" || !terms.trim()) throw new Error("terms are required");
    const native = token === zeroAddress;
    if (!native) {
      const owner = this.#me.address;
      const allowed = await this.publicClient.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [owner, this.escrow],
      });
      if (allowed < amount) await this.#send("approve", [this.escrow, amount], { address: token, abi: erc20Abi });
    }
    const t = {
      payee,
      token,
      amount,
      deliverBy: BigInt(deliverBy),
      reviewPeriod,
      threshold: threshold ?? (arbiters.length ? Math.floor(arbiters.length / 2) + 1 : 0),
      arbiters,
      termsHash: keccak256(toBytes(terms)),
    };
    const receipt = await this.#send("create", [t], { value: native ? amount : 0n });
    for (const log of receipt.logs) {
      if (getAddress(log.address) !== this.escrow) continue;
      const e = decodeEventLog({ abi, data: log.data, topics: log.topics });
      if (e.eventName === "Created") return { id: e.args.id, hash: receipt.transactionHash };
    }
    throw new Error("The deal was created but its id was not found in the logs");
  }

  /** Writes the result into the payee's memory, then hands over a receipt for that exact entry. */
  async deliver(id, memory, result) {
    const deal = await this.get(id);
    if (memory.space.controller !== deal.payee || this.#me.address !== deal.payee)
      throw new Error("Only the payee can deliver, with its own memory");
    if (deal.status !== "funded") throw new Error(`This deal is ${deal.status}`);
    const { sequence, stateRoot } = await memory.remember(result, { type: "result", tags: [`deal-${id}`] });
    const receipt = await this.#send("deliver", [BigInt(id), receiptOf(memory.space.id, sequence, stateRoot)]);
    return { sequence, hash: receipt.transactionHash };
  }

  /** Finds the delivered entry in the payee's memory. Throws if the memory does not contain it. */
  async inspect(id, memory) {
    const deal = await this.get(id);
    if (memory.space.controller !== deal.payee) throw new Error("This memory was not written by the payee");
    const i = memory.raw.findIndex((r, n) => receiptOf(memory.space.id, n + 1, r.stateRoot) === deal.deliveryHash);
    if (i < 0) throw new Error("The delivery is not in this memory");
    const entry = memory.entries[i];
    // Otherwise work done for one deal could be handed in again for another.
    if (!entry.tags?.includes(`deal-${id}`)) throw new Error(`Entry #${i + 1} was not written for deal ${id}`);
    return { deal, entry };
  }

  async get(id) {
    const [a, arbiters] = await Promise.all(
      ["get", "arbitersOf"].map((functionName) =>
        this.publicClient.readContract({ address: this.escrow, abi, functionName, args: [BigInt(id)] }),
      ),
    );
    if (a.status === 0) throw new Error(`There is no deal ${id}`);
    return { id: BigInt(id), ...a, status: STATUS[a.status], arbiters };
  }

  matchesTerms = (deal, terms) => deal.termsHash === keccak256(toBytes(terms));

  release = (id) => this.#send("release", [BigInt(id)]);
  claim = (id) => this.#send("claim", [BigInt(id)]);
  cancel = (id) => this.#send("cancel", [BigInt(id)]);
  reclaim = (id) => this.#send("reclaim", [BigInt(id)]);
  dispute = (id) => this.#send("dispute", [BigInt(id)]);
  vote = (id, pay) => this.#send("vote", [BigInt(id), pay]);
  expire = (id) => this.#send("expireDispute", [BigInt(id)]);
  withdraw = (token = zeroAddress) => this.#send("withdraw", [token]);
}
