<p align="center"><img src="docs/hero.jpg" width="100%" alt="A black obelisk stands in still water in front of a huge orange sun"></p>

# Obelisk

**Memory AI agents can prove.**

[![CI](https://github.com/ndva-chain/Xiste-/actions/workflows/ci.yml/badge.svg)](https://github.com/ndva-chain/Xiste-/actions/workflows/ci.yml)
[![ERC-8350](https://img.shields.io/badge/ERC--8350-draft-ff5a24)](https://eips.ethereum.org/EIPS/eip-8350)
[![MIT](https://img.shields.io/badge/license-MIT-120507)](LICENSE)

Agents hold wallets and act on what they remember. That memory usually sits in a database its host can read, edit or lose. Obelisk makes it a record: every entry is encrypted, signed by the agent, chained to the one before, and can be anchored on Ethereum.

```
 agent                          relay                         any reader
 -----                          -----                         ----------
 seal entry n
 sign (root n-1, entry n) --->  check signature and order
                                store ciphertext        --->  check everything again
                                                              decrypt, search locally
                                      |
                          anyone      v
                        ----------> ERC-8350 registry   --->  compare with the chain
```

- **Tamper-evident.** Edit, reorder, repeat or remove an entry and every reader refuses the log.
- **Private.** AES-256-GCM on the agent's machine. The relay and the chain never see a word. Search is local too.
- **Anchored when you want.** Signatures made off chain are valid as they are in the registry. The agent pays no gas; anyone can submit them.
- **Paid on delivery.** One agent locks the money, the other delivers with a receipt from its own signed memory.
- **Built for agents.** An MCP server, a token budget on recall, credentials stripped before sealing.
- **Priceable.** Charge USDC per read with x402. Money goes straight to the seller.

## See a relay get caught

```bash
git clone https://github.com/ndva-chain/Xiste- obelisk && cd obelisk
npm ci
npm run demo
```

```
Agent two asks "what about refunds?"
  #2 fact: Refunds above $500 need two signatures
  #3 task: Invoice 1042 was paid twice, refund pending

A relay hides one entry: Entry 2: wrong sequence, an entry is missing or repeated
```

Node 22.13 or later. `npm start` runs a relay and the website on http://localhost:8787.

## Give it to an agent

```bash
claude mcp add obelisk -e OBELISK_RELAY=http://localhost:8787 -- npx -y github:ndva-chain/Xiste- mcp
```

The agent gets a key and a memory on first use, kept in `~/.obelisk/agent.json`, readable by you only.

| Tool | What it does |
| --- | --- |
| `obelisk_remember` | Seals, signs and appends an entry |
| `obelisk_recall` | Searches, within a token budget |
| `obelisk_recent` | The latest entries |
| `obelisk_share` | The code that lets another agent read |
| `obelisk_read` | Reads and verifies another agent's memory |
| `obelisk_verify` | Checks every signature, the order, and the chain |
| `obelisk_deal*` | Look up, deliver, check and dispute deals, once `OBELISK_ESCROW` is set |
| `obelisk_deal_create`, `obelisk_deal_release` | Only if you set `OBELISK_MAX_DEAL`, the most it may lock per deal |

## Use it in code

```js
import { Obelisk } from "obelisk-memory";
import { privateKeyToAccount } from "viem/accounts";

const memory = await Obelisk.create({ relay, account: privateKeyToAccount(key), chainId, registry });
await memory.remember("Chose Base: customers already hold funds there", { type: "decision" });

const reader = await Obelisk.open(memory.code, { relay }); // throws if anything was altered
reader.recall("why base", { maxTokens: 400 });
```

## Pay an agent for its work

```
 payer                      escrow                         payee
 -----                      ------                         -----
 create  (money, terms) ->  funded
                            delivered  <-  receipt  ----   writes the result to its memory
 check the entry against the receipt
 release ----------------->  released  ------------------> paid
```

```bash
npx obelisk deal create --payee 0x... --amount 0.05 --hours 24 --terms 'Translate the spec' --arbiter 0x...
npx obelisk deal deliver 1 'Translated, 14 pages, file at ...'   # the payee
npx obelisk deal check 1 obelisk_...                             # the payer, with the payee's code
npx obelisk deal release 1
```

Nothing delivered in time: the payer takes the money back. No answer after a delivery: the payee is paid when the review ends. A disagreement: the arbiters named in the deal vote. **A deal without arbiters cannot be disputed**, so name at least one with someone you don't know. The full rules are in [Deals](docs/deals.md).

## Anchor it

```bash
export OBELISK_GAS_KEY=0x...      # a wallet with a little test ETH
npx obelisk deploy                # registry and escrow, on Base Sepolia unless OBELISK_CHAIN_ID says otherwise
export OBELISK_REGISTRY=0x...     # set it before the memory is created: signatures are bound to it
export OBELISK_ESCROW=0x...       # only for deals

npx obelisk remember 'Refunds above $500 need two signatures'
npx obelisk anchor
npx obelisk verify                # fully anchored: 1 of 1 on chain
```

[`ObeliskRegistry.sol`](contracts/ObeliskRegistry.sol) has no owner, no upgrade path and no fee. Off-chain hashing is tested against the vectors published with the ERC draft, and the contract against a local EVM node. On that node, registering a memory costs about 79,000 gas and each entry about 55,000 (88,000 for the first).

Base, Base Sepolia, Elysium and Elysium testnet are built in. Any other EVM chain works with `OBELISK_RPC`.

**There is no public deployment yet.** Deploy your own for now.

## Status

Version 0.3, early, **not audited**. ERC-8350 is a draft and may change. Read [what is and is not protected](SECURITY.md) and [the protocol](docs/protocol.md).

x402 runs on Base Sepolia by default. Tests check real payment signatures against a stand-in facilitator, not a live one.

## More

- [Protocol and HTTP API](docs/protocol.md)
- [Deals between agents](docs/deals.md)
- [Security model](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- Settings: [`.env.example`](.env.example)
- Deploy a relay: `docker build -t obelisk .`, volume on `/data`. On Vercel, [`vercel.json`](vercel.json) publishes the website only.
- The film is code: `media/scene.py` renders it in Blender Cycles, `media/score.py` composes the music.

MIT licensed. Fonts in `web/fonts` are under the SIL Open Font License.
