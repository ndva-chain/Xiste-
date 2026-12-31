// ERC-8350 (draft) hashing and signatures: the same rules as contracts/ObeliskRegistry.sol, in JavaScript.
// The relay, every reader and the chain all apply them, so none of them has to be trusted.
import { encodeAbiParameters, hashTypedData, keccak256, recoverAddress, toBytes, zeroAddress, zeroHash } from "viem";

const h = (text) => keccak256(toBytes(text));
const abi = (types, values) =>
  keccak256(
    encodeAbiParameters(
      types.map((type) => ({ type })),
      values,
    ),
  );

export const PROFILE_ID = h("obelisk.sealed-entry.v1");
const SPACE_TYPE = h("MemorySpace(address initialController,bytes32 salt)");
const DELTA_TYPE = h(
  "ExperienceDelta(bytes32 spaceId,uint64 sequence,bytes32 prevStateRoot,bytes32 deltaCommitment,bytes32 provenanceCommitment,bytes32 profileId,bytes32 locatorCommitment)",
);
const STATE_TYPE = h("MemoryState(bytes32 prevStateRoot,bytes32 transitionId)");
const DELTA_DOMAIN = h("AgentMemoryState.deltaCommitment.v1");
const HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

const f = (name, type) => ({ name, type });
const TYPES = {
  ExperienceDelta: [
    f("spaceId", "bytes32"),
    f("sequence", "uint64"),
    f("prevStateRoot", "bytes32"),
    f("deltaCommitment", "bytes32"),
    f("provenanceCommitment", "bytes32"),
    f("profileId", "bytes32"),
    f("locatorCommitment", "bytes32"),
  ],
  SpaceRegistration: [f("spaceId", "bytes32"), f("controller", "address"), f("authorizer", "address")],
  // Off-chain messages between a client and a relay.
  Terms: [f("spaceId", "bytes32"), f("ttl", "uint64"), f("price", "string"), f("payTo", "address")],
  Access: [f("spaceId", "bytes32"), f("action", "string"), f("deadline", "uint64")],
};

export const EMPTY_HEAD = Object.freeze({ sequence: 0, stateRoot: zeroHash, transitionId: zeroHash });

export const deriveSpaceId = (controller, salt) => abi(["bytes32", "address", "bytes32"], [SPACE_TYPE, controller, salt]);

export const deltaCommitment = (payload, { profileId = PROFILE_ID, salt = zeroHash } = {}) =>
  abi(["bytes32", "bytes32", "bytes32", "bytes32"], [DELTA_DOMAIN, profileId, salt, keccak256(payload)]);

export const transitionId = (d) =>
  abi(
    ["bytes32", "bytes32", "uint64", "bytes32", "bytes32", "bytes32", "bytes32", "bytes32"],
    [
      DELTA_TYPE,
      d.spaceId,
      BigInt(d.sequence),
      d.prevStateRoot,
      d.deltaCommitment,
      d.provenanceCommitment,
      d.profileId,
      d.locatorCommitment,
    ],
  );

export const nextStateRoot = (prev, id) => abi(["bytes32", "bytes32", "bytes32"], [STATE_TYPE, prev, id]);

/** `on` is { chainId, registry }: where this space can be anchored. */
export function typedData(on, primaryType, message) {
  const chain = primaryType === "ExperienceDelta" || primaryType === "SpaceRegistration";
  return {
    domain: chain
      ? { name: "AgentMemoryState", version: "1", chainId: on.chainId, verifyingContract: on.registry }
      : { name: "Obelisk", version: "1", chainId: on.chainId },
    types: { [primaryType]: TYPES[primaryType] },
    primaryType,
    message: Object.fromEntries(
      TYPES[primaryType].map(({ name, type }) => [name, type === "uint64" ? BigInt(message[name]) : message[name]]),
    ),
  };
}

/** Same signature rules as the contract, so anything accepted here can be anchored later. */
export async function signedBy(account, on, primaryType, message, signature) {
  if (!/^0x[0-9a-f]{128}(1b|1c)$/i.test(signature ?? "")) return false;
  if (BigInt(`0x${signature.slice(66, 130)}`) > HALF_N) return false;
  try {
    const signer = await recoverAddress({ hash: hashTypedData(typedData(on, primaryType, message)), signature });
    return signer.toLowerCase() === account.toLowerCase();
  } catch {
    return false;
  }
}

export async function buildEntry({ account, space, head, payload }) {
  const delta = {
    spaceId: space.id,
    sequence: head.sequence + 1,
    prevStateRoot: head.stateRoot,
    deltaCommitment: deltaCommitment(payload),
    provenanceCommitment: zeroHash,
    profileId: PROFILE_ID,
    locatorCommitment: zeroHash,
  };
  return { delta, signature: await account.signTypedData(typedData(space, "ExperienceDelta", delta)) };
}

/** Checks one entry against the current head and returns the next head. Throws on any mismatch. */
export async function advance(space, head, { delta, signature, payload }) {
  const at = `Entry ${head.sequence + 1}`;
  if (delta.spaceId !== space.id) throw new Error(`${at}: belongs to another space`);
  if (delta.sequence !== head.sequence + 1) throw new Error(`${at}: wrong sequence, an entry is missing or repeated`);
  if (delta.prevStateRoot !== head.stateRoot) throw new Error(`${at}: does not follow the previous state`);
  if (delta.profileId !== PROFILE_ID) throw new Error(`${at}: unknown profile`);
  if (delta.deltaCommitment !== deltaCommitment(payload)) throw new Error(`${at}: content was altered`);
  if (!(await signedBy(space.authorizer, space, "ExperienceDelta", delta, signature)))
    throw new Error(`${at}: not signed by the agent`);
  const id = transitionId(delta);
  return { sequence: delta.sequence, stateRoot: nextStateRoot(delta.prevStateRoot, id), transitionId: id };
}

/** Checks who may write to a space. The id commits to the controller, so a relay cannot change it. */
export async function checkSpace(space) {
  if (deriveSpaceId(space.controller, space.salt) !== space.id) throw new Error("Space id does not match its controller");
  if (space.authorizer.toLowerCase() === zeroAddress) throw new Error("Space has no authorizer");
  if (!(await signedBy(space.controller, space, "SpaceRegistration", { spaceId: space.id, ...space }, space.signature)))
    throw new Error("Space is not signed by its controller");
}
