// Buyer side: a fetch that pays x402 requests, up to a hard cap per request.
import { ExactEvmScheme } from "@x402/evm";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { NETWORKS, toAtomic } from "./x402.js";

export function payingFetch({ privateKey, maxUsd, network = "eip155:84532", fetch: f = globalThis.fetch }) {
  const net = NETWORKS[network];
  if (!net) throw new Error(`Unknown network ${network}`);
  const cap = BigInt(toAtomic(maxUsd));
  const client = new x402Client().register(network, new ExactEvmScheme(privateKeyToAccount(privateKey)));
  client.registerPolicy((_version, options) => {
    const ok = options.filter(
      (o) =>
        o.scheme === "exact" &&
        o.network === network &&
        o.asset.toLowerCase() === net.asset.toLowerCase() &&
        BigInt(o.amount) <= cap,
    );
    if (!ok.length) throw new Error(`Payment refused: above the $${maxUsd} cap, or not USDC on ${network}`);
    return ok;
  });
  return wrapFetchWithPayment(f, client);
}
