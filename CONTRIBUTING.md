# Contributing

```bash
npm ci
npm test           # protocol, relay, x402, MCP, and the contracts on a local EVM node
npm run lint
npm start          # relay and website on http://localhost:8787
npm run compile    # after changing a contract
```

- One change per pull request, with a test that fails without it.
- A rule changed in `src/protocol.js` must change in `ObeliskRegistry.sol` too, and the other way round.
- `src/crypto.js`, `src/protocol.js` and `src/memory.js` must keep running in browsers.
- Anything that changes the stored format needs a new version byte and an update to `docs/protocol.md`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org).
