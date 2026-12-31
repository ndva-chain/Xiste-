// Two agents and a dishonest relay, no setup: npm run demo
import { once } from "node:events";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Obelisk } from "../src/index.js";
import { createRelay } from "../src/server.js";

const relay = createRelay().listen(0, "127.0.0.1");
await once(relay, "listening");
const url = `http://127.0.0.1:${relay.address().port}`;

const memory = await Obelisk.create({ relay: url, account: privateKeyToAccount(generatePrivateKey()) });
await memory.remember("Chose Base: customers already hold funds there", { type: "decision" });
await memory.remember("Refunds above $500 need two signatures", { type: "fact" });
await memory.remember("Invoice 1042 was paid twice, refund pending", { type: "task" });
console.log(`Agent one wrote ${memory.head.sequence} entries. State root ${memory.head.stateRoot}\n`);

const reader = await Obelisk.open(memory.code, { relay: url });
console.log(`Agent two asks "what about refunds?"`);
for (const e of reader.recall("what about refunds?")) console.log(`  #${e.sequence} ${e.type}: ${e.text}`);

// A relay that quietly drops the second entry.
const dishonest = async (u, i) => {
  const res = await fetch(u, i);
  if (!String(u).includes("/entries?")) return res;
  const page = await res.json();
  page.entries.splice(1, 1);
  return Response.json(page);
};
await Obelisk.open(memory.code, { relay: url, fetch: dishonest }).catch((e) =>
  console.log(`\nA relay hides one entry: ${e.message}`),
);
relay.close();
