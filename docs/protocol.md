# Protocol

An Obelisk memory is an append-only log. The rules that decide whether an entry is valid live in two places that must agree: [`src/protocol.js`](../src/protocol.js) and [`contracts/ObeliskRegistry.sol`](../contracts/ObeliskRegistry.sol). The relay, every reader and the chain apply the same ones.

They follow the [ERC-8350 draft](https://eips.ethereum.org/EIPS/eip-8350), *Agent Memory State Registry*.

## Code

`obelisk_` then 52 bytes in base64url: 32 secret bytes, then the 20-byte address of the agent that writes.

HKDF-SHA-256 over the secret, with salt `obelisk/v1`, gives:

| info | Result |
| --- | --- |
| `space` | the 32-byte ERC-8350 salt |
| `key` | the AES-256 key |

`spaceId = deriveSpaceId(address, salt)`, so a reader computes the space from the code alone. Another writer means another space: a relay cannot answer with someone else's log.

## Entry

1. JSON `{ type, text, tags, at }`, at most 256 KiB
2. raw DEFLATE, 4-byte length in front, zeros up to a power of two (256 bytes minimum)
3. AES-256-GCM, random 96-bit IV, additional data `obelisk/v1|<spaceId>|<sequence>`

Stored bytes: `version (1) | iv (12) | ciphertext | tag (16)`.

These bytes are the ERC-8350 payload:

| Field | Value |
| --- | --- |
| `sequence` | previous + 1, starting at 1 |
| `prevStateRoot` | state root after the previous entry, zero for the first |
| `deltaCommitment` | the ERC's baseline formula over the sealed bytes, salt zero |
| `profileId` | `keccak256("obelisk.sealed-entry.v1")` |
| `provenanceCommitment`, `locatorCommitment` | zero (absent) |

The payload is ciphertext, so its hash gives nothing to guess and needs no secret salt. It also means anyone can check a log without being able to read it.

The agent signs the `ExperienceDelta` with EIP-712, in the domain of the registry chosen when the memory was created. Signatures must be 65 bytes, low-s, with v 27 or 28.

## What a reader checks

1. The space id matches the address in the code, and its registration is signed by that address
2. For each entry: sequence, previous root, commitment to the bytes received, signature
3. Decryption, bound to the space and the sequence
4. The relay never announces fewer entries than were already seen
5. With an RPC: the registry's head is part of this log, at the same sequence and root

Step 5 is what catches a relay hiding recent entries from someone who has never read the log before. Entries added after the last anchor do not have that protection.

## HTTP API

| Request | Auth | Result |
| --- | --- | --- |
| `POST /v1/spaces` `{ space, terms }` | registration and terms signatures | `201 { space, head, price, expiresAt }` |
| `GET /v1/spaces/:id` | none | the same |
| `GET /v1/spaces/:id/entries?after=n` | none, payment, pass or owner | `200 { head, entries, pass? }`, 100 per page |
| `POST /v1/spaces/:id/entries` `{ delta, signature, data }` | the entry's signature | `201 { head }` |
| `DELETE /v1/spaces/:id` | owner | `200 { deleted }` |
| `GET /health` | none | `200 { ok, network }` |

- **409**: the log moved on. Sync, sign again on top of it.
- **Owner**: header `x-obelisk-access: <deadline>.<signature>`, an EIP-712 `Access` message valid for two minutes and one action.
- **Expiry**: `ttl` seconds after the last entry.

## Payment

[x402](https://github.com/x402-foundation/x402) version 2, `exact` scheme, USDC. A settled payment returns the entries and a one-hour pass (`x-obelisk-pass`) for the following pages. Repeating the same signed payment within that hour returns the same thing without a second charge.
