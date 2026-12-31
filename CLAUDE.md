# Obelisk

Provable memory for AI agents (encrypted, signed, chained, ERC-8350) and escrowed deals between them. Plain JavaScript, ES modules, Node 22.13+.

## Commands

```bash
npm ci
npm test            # starts its own local EVM node, no key or network needed
npm run lint
npm start           # relay and website, http://localhost:8787
npm run demo
npm run check:site  # plays the website demo in Chromium, desktop and mobile
npm run compile     # after touching contracts/*.sol, then commit the JSON
```

## Where things are

| Path | Role |
| --- | --- |
| `src/protocol.js`, `crypto.js`, `memory.js`, `recall.js` | Memory. Must keep running in browsers |
| `src/server.js`, `store.js`, `x402.js` | Relay, HTTP API, paid reads |
| `src/anchor.js`, `deals.js`, `chains.js` | On-chain side |
| `src/mcp.js`, `bin/obelisk.js` | What agents and people use |
| `contracts/` | Registry and escrow, with compiled JSON |
| `web/` | The website, and the only place with a visual style |
| `media/` | Blender film and its music |

## Changing the style or the name

The website is independent from the rest: rewrite `web/index.html`, `web/glyphs.js`, `web/fonts` and `web/media` freely. Keep `web/demo.js`, which runs the real protocol, and the element ids it uses. `docs/hero.jpg` is the README image.

To reuse the project under another name, change `package.json`, the README, `web/`, the MCP tool prefix in `src/mcp.js` and the `OBELISK_*` variables. Do **not** change these once a memory or a deal exists, or old data stops opening: the EIP-712 domain and hash rules in `protocol.js`, the `obelisk_` code prefix and key labels in `crypto.js`, `obelisk.delivery.v1` in `deals.js`.

Repository links are in `package.json`, `README.md` and `web/index.html`. Search for `ndva-chain/`.

## Rules

- Never ask for, print or commit a private key. Keys live in `.env` or `~/.obelisk/`.
- No invented numbers, users or partners. No contract address before it is deployed and checked.
- A change to `protocol.js` must be made in `ObeliskRegistry.sol` too.
- Short, plain commits in the Conventional Commits style. One idea each. Real dates.
- Run `npm test` and `npm run lint` before pushing.

## Not done yet

- No deployment on a public chain, testnet included
- x402 has only been tested against a stand-in facilitator
- The Docker image has not been built, and the site is not deployed
- No audit

## Traps

- Set `OBELISK_REGISTRY` before a memory is created. Signatures are bound to it.
- `elysiumTestnet` in `viem/chains` is another network. Use `src/chains.js`.
- Vercel publishes the website only. The relay needs a disk: Docker with a volume on `/data`.
