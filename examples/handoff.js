// Two agents, one relay, no setup: node examples/handoff.js
import { once } from "node:events";
import { toMarkdown, Xiste } from "../src/client.js";
import { createRelay } from "../src/server.js";

const relay = createRelay().listen(0, "127.0.0.1");
await once(relay, "listening");
const xiste = new Xiste({ relay: `http://127.0.0.1:${relay.address().port}` });

// Agent one stops here, and leaves its state behind.
const { code } = await xiste.seal(
  {
    goal: "Move billing from invoices to USDC",
    decisions: ["Base first: customers already hold funds there"],
    blockers: ["Refund path is not written"],
    next: ["Write the refund path", "Test with ten invoices"],
  },
  { maxReads: 1 },
);
console.log(`Agent one sealed its work: ${code.slice(0, 14)}...\n`);

// Agent two starts from the code alone.
const { content } = await xiste.open(code);
console.log(`Agent two reads:\n\n${toMarkdown(content)}\n`);

// It allowed one read, so it is gone now.
await xiste.open(code).catch((e) => console.log(`Second read: ${e.message}`));
relay.close();
