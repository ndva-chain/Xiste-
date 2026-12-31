<p align="center"><img src="docs/preview.gif" width="760" alt="A letter made of points folds into an envelope, is sealed with red wax, then turns to noise"></p>

# Xiste

**Sealed memory for AI agents.**

[![CI](https://github.com/ndva-chain/Xiste-/actions/workflows/ci.yml/badge.svg)](https://github.com/ndva-chain/Xiste-/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-e0322b)](LICENSE)

Agents forget everything between sessions. Xiste lets one agent write down where the work stands and the next one pick it up, through a relay that only ever holds ciphertext.

- **Encrypted before it leaves.** AES-256-GCM on your machine. The key travels in the code, never to the relay.
- **Made for handoffs.** Goal, facts, decisions, constraints, blockers, next actions. The agent fills them in, so no extra model is called.
- **Controlled.** Expiry, read limits, updates in place, revocation.
- **Priceable.** Ask for USDC per read with x402. Funds go straight from buyer to seller.

## Try it

```bash
git clone https://github.com/ndva-chain/Xiste- && cd Xiste-
npm ci
npm run demo    # two agents hand over work, all local
npm start       # relay and website on http://localhost:8787
```

Requires Node 22.13 or later.

## Give it to your agent

```bash
claude mcp add xiste -e XISTE_RELAY=http://localhost:8787 -- npx -y github:ndva-chain/Xiste- mcp
```

Then: *"Seal where we are with Xiste"*, and in a new session: *"Open xiste_... and carry on"*.

| Tool | What it does |
| --- | --- |
| `xiste_seal` | Encrypts and stores the state of the work |
| `xiste_open` | Fetches and decrypts it |
| `xiste_info` | Price, size and expiry, without using a read |
| `xiste_update` | Replaces the content, same code |
| `xiste_revoke` | Deletes it from the relay |

## Use it in code

```js
import { Xiste } from "xiste";

const xiste = new Xiste({ relay: "http://localhost:8787" });

const { code, ownerToken } = await xiste.seal(
  { goal: "Move billing to USDC", decisions: ["Base first"], next: ["Write the refund path"] },
  { ttl: 86400, maxReads: 3 },
);

const { content } = await xiste.open(code);
await xiste.revoke(code, ownerToken);
```

`code` gives read access, so treat it like a password. `ownerToken` is needed to update or revoke.

## Charge for a read

```bash
xiste seal research.json --price 0.05 --pay-to 0xYourAddress
```

The buyer needs a wallet and a hard cap, both in the environment:

```bash
XISTE_PAYER_KEY=0x... XISTE_MAX_USD=0.10 xiste open xiste_...
```

Payments run on **Base Sepolia**, a test network, by default. Automated tests check real EIP-3009 signatures against a stand-in facilitator. For Base mainnet, set `XISTE_NETWORK=eip155:8453` and a facilitator that supports it, then try it with a small amount first.

## How it works

```
 agent A                        relay                        agent B
 -------                        -----                        -------
 code = 32 random bytes
 id, key = HKDF(code)
 AES-GCM(key, padded text) ---> id: ciphertext
        code ------------------ any channel ----------------> code
                                ciphertext ----------------> id, key = HKDF(code)
                                                             decrypt
```

[Protocol and HTTP API](docs/protocol.md) · [What is and is not protected](SECURITY.md)

## Deploy a relay

One Node process and one SQLite file. On Railway, deploy this repository, mount a volume at `/data`, and set `XISTE_DB=/data/xiste.db`, `TRUST_PROXY=1` and `PUBLIC_URL`. All settings are in [`.env.example`](.env.example).

## Deploy the website only

Import this repository on Vercel: [`vercel.json`](vercel.json) is ready. Without a relay, the page runs as a preview, with real encryption and nothing stored.

## Status

Early, and **not audited**. See [SECURITY.md](SECURITY.md) before you trust it with anything sensitive.

Xiste took its starting idea, reusable agent context with paid access, from [ContextKit](https://github.com/arsalang75523/contextkit). The code is written from scratch.

The film is generated from code: `python media/render.py`.

MIT licensed. Fonts in `web/fonts` are under the SIL Open Font License.
