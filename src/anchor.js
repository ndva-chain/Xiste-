// Puts a memory's history on chain, and checks a memory against the chain.
import { readFileSync } from "node:fs";
import { ContractFunctionRevertedError, zeroAddress } from "viem";
import { EMPTY_HEAD } from "./protocol.js";

export const artifact = JSON.parse(readFileSync(new URL("../contracts/ObeliskRegistry.json", import.meta.url), "utf8"));

export async function chainHead(publicClient, space) {
  if (space.registry === zeroAddress) return null;
  try {
    const [transitionId, stateRoot, sequence] = await publicClient.readContract({
      address: space.registry,
      abi: artifact.abi,
      functionName: "head",
      args: [space.id],
    });
    return { transitionId, stateRoot, sequence: Number(sequence) };
  } catch (e) {
    const revert = e.walk?.((x) => x instanceof ContractFunctionRevertedError);
    if (revert?.data?.errorName === "UnknownSpace") return null;
    throw e;
  }
}

/** Compares a synced memory with the registry. A relay that hides anchored entries is caught here. */
export async function verifyOnChain(memory, publicClient) {
  if ((await publicClient.getChainId()) !== memory.space.chainId) throw new Error(`RPC is not chain ${memory.space.chainId}`);
  const head = await chainHead(publicClient, memory.space);
  if (!head) return { status: "not anchored", anchored: 0, total: memory.head.sequence };
  if (head.sequence > memory.head.sequence)
    throw new Error(`The chain has ${head.sequence} entries, the relay shows ${memory.head.sequence}: entries are being hidden`);
  const local = head.sequence ? memory.raw[head.sequence - 1].stateRoot : EMPTY_HEAD.stateRoot;
  if (local !== head.stateRoot) throw new Error("History differs from the one on chain");
  return {
    status: head.sequence === memory.head.sequence ? "fully anchored" : "partly anchored",
    anchored: head.sequence,
    total: memory.head.sequence,
  };
}

/** Anyone can pay for this: the agent's signatures are what authorizes each step. */
export async function anchor(memory, { publicClient, walletClient, onStep = () => {} }) {
  const { space } = memory;
  if (space.registry === zeroAddress) throw new Error("This memory was created without a registry, so it cannot be anchored");
  if ((await publicClient.getChainId()) !== space.chainId) throw new Error(`RPC is not chain ${space.chainId}`);
  const send = async (functionName, args) => {
    const { request } = await publicClient.simulateContract({
      address: space.registry,
      abi: artifact.abi,
      functionName,
      args,
      account: walletClient.account,
    });
    const hash = await walletClient.writeContract(request);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} failed`);
    onStep({ functionName, hash, gas: receipt.gasUsed });
  };
  let head = await chainHead(publicClient, space);
  if (!head) {
    await send("registerSpace", [space.id, space.controller, space.authorizer, space.salt, space.signature]);
    head = EMPTY_HEAD;
  }
  for (const { delta, signature } of memory.raw.slice(head.sequence))
    await send("commitTransition", [{ ...delta, sequence: BigInt(delta.sequence) }, signature]);
  return verifyOnChain(memory, publicClient);
}
