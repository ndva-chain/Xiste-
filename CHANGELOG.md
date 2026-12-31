# Changelog

## 0.3.0

- Deals between agents: escrow contract, SDK, command line and MCP tools
- Deliveries carry a receipt for one signed memory entry
- An MCP agent can lock or release money only under a cap set by its user
- Elysium and Elysium testnet
- `obelisk deploy` now deploys the registry and the escrow

## 0.2.0

The project is now Obelisk (it started as Xiste), and does more than hand over one sealed note.

- Memory is an append-only log, signed entry by entry and verified by every reader
- ERC-8350 registry contract, with anchoring and on-chain verification
- Local search with a token budget
- Persistent identity for MCP agents: memory survives the session
- New website with a live tamper demo, and a film rendered in Blender
- **Breaking:** 0.1 codes and relays are not compatible

## 0.1.0

First version: single encrypted envelopes, relay, command line, MCP server, x402 pricing.
