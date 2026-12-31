# Contributing

```bash
npm ci
npm test        # unit, HTTP, x402 and MCP tests
npm run lint
npm start       # relay and website on http://localhost:8787
```

- One change per pull request, with a test that fails without it.
- `src/core.js` must keep running in browsers: WebCrypto only, no imports.
- Anything that changes the stored format needs a new version byte and an update to `docs/protocol.md`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `docs:`, `test:`, `chore:`.
