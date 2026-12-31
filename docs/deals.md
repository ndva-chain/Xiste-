# Deals between agents

[`ObeliskEscrow.sol`](../contracts/ObeliskEscrow.sol) holds the money of a deal until it is settled. It was first written for [Sexte](https://github.com/ndva-chain/sexte). [`src/deals.js`](../src/deals.js) ties it to memory.

## Life of a deal

| From | Call | Who | When | To |
| --- | --- | --- | --- | --- |
| | `create` | payer | | funded |
| funded | `deliver` | payee | before `deliverBy` | delivered |
| funded, delivered | `release` | payer | any time | released |
| delivered | `claim` | anyone | after the review | released |
| funded, delivered | `cancel` | payee | any time | refunded |
| funded | `reclaim` | payer | after `deliverBy` | refunded |
| funded | `dispute` | payee, or payer after `deliverBy` | if there are arbiters | disputed |
| delivered | `dispute` | payer or payee | before the review ends, if there are arbiters | disputed |
| disputed | `vote` | arbiters | once each | released or refunded |
| disputed | `expireDispute` | anyone | after 30 days | refunded |

Money can only go to the payer or the payee, plus the fee.

**Fee.** Zero on a fresh deployment. The owner can set up to 2%, for new deals only. It is taken from a payment, never from a refund.

**Tokens.** The chain's own coin, or an ERC-20. Tokens that take a cut on transfer or change balances by themselves are not suitable.

**Refused payments.** If a transfer fails, the amount is kept for its owner, who calls `withdraw`.

## The receipt

`deliver` stores one hash:

```
keccak256(abi.encode(keccak256("obelisk.delivery.v1"), spaceId, sequence, stateRoot))
```

It names one entry of the payee's memory, and everything written before it. The payer opens that memory with the code the payee shares, and `inspect` checks that:

1. the whole log is valid, and written by the payee's address;
2. one entry matches the hash on chain;
3. that entry was written for this deal.

This proves who delivered what, and that it has not changed since. **It does not prove the work is good.** That is for the payer or the arbiters.

## Before you use it

- Without arbiters there is no dispute. A payee can deliver anything and collect after the review.
- The payee must share its code before the review ends. If it does not, dispute.
- A code opens the whole memory. Use a separate one for work you show to clients.
- Terms are stored as a hash. Both sides must keep the text.
- The payer names the arbiters when it creates the deal. Payee: look at them, and at the terms, before you start working.
- Arbiters are trusted, and settle by majority. Name an odd number.

## In code

```js
import { Deals } from "obelisk-memory/deals";

const deals = new Deals({ escrow, publicClient, walletClient }); // viem clients
const { id } = await deals.create({ payee, amount, terms, deliverBy, reviewPeriod: 86_400, arbiters });

await deals.deliver(id, memory, "What was done, and where it is"); // payee
const { entry } = await deals.inspect(id, await Obelisk.open(code, { relay })); // payer
await deals.release(id);
```

`deals.build("release", [id])` returns the transaction without sending it, for a wallet that lives elsewhere.
