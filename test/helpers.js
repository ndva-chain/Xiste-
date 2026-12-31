import { once } from "node:events";
import { createServer } from "node:http";
import { after } from "node:test";
import { verifyTypedData } from "viem";
import { Xiste } from "../src/client.js";
import { createRelay } from "../src/server.js";
import { Store } from "../src/store.js";

export const sample = {
  goal: "Ship the billing page",
  decisions: ["Use USDC: no chargebacks"],
  next: ["Write the tests"],
  notes: "Réunion lundi ✓",
};
export const SELLER = "0x000000000000000000000000000000000000dEaD";

export async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

export async function startRelay(options) {
  const store = new Store();
  const url = await listen(createRelay({ store, rateLimit: 10_000, ...options }));
  return { store, url, xiste: new Xiste({ relay: url }) };
}

/** Stand-in facilitator: really checks the EIP-3009 signature, then pretends to submit it on chain. */
export async function startFacilitator() {
  const fac = { verify: 0, settle: 0, down: false, refuse: false };
  const facilitator = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (fac.down) return req.socket.destroy();
    const { paymentPayload: p, paymentRequirements: r } = JSON.parse(raw);
    const { signature, authorization: a } = p.payload;
    const valid = await verifyTypedData({
      address: a.from,
      signature,
      domain: { name: r.extra.name, version: r.extra.version, chainId: 84532, verifyingContract: r.asset },
      primaryType: "TransferWithAuthorization",
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      message: a,
    });
    const ok = valid && a.value === r.amount && a.to.toLowerCase() === r.payTo.toLowerCase();
    res.setHeader("content-type", "application/json");
    if (req.url === "/verify") {
      fac.verify++;
      return res.end(JSON.stringify({ isValid: ok, payer: a.from }));
    }
    fac.settle++;
    res.end(
      JSON.stringify(
        fac.refuse
          ? { success: false, errorReason: "insufficient_funds", transaction: "", network: r.network }
          : { success: ok, transaction: `0x${"ab".repeat(32)}`, network: r.network, payer: a.from },
      ),
    );
  });
  return { fac, facilitator: await listen(facilitator) };
}
