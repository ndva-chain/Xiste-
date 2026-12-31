import { defineChain } from "viem";

const make = (id, name, symbol, url, explorer) =>
  defineChain({
    id,
    name,
    nativeCurrency: { name: symbol, symbol, decimals: 18 },
    rpcUrls: { default: { http: [url] } },
    blockExplorers: { default: { name: "Explorer", url: explorer } },
  });

// Not `elysiumTestnet` from viem/chains: that one is another network.
export const CHAINS = {
  84532: make(84532, "Base Sepolia", "ETH", "https://sepolia.base.org", "https://sepolia.basescan.org"),
  8453: make(8453, "Base", "ETH", "https://mainnet.base.org", "https://basescan.org"),
  99801: make(
    99801,
    "Elysium Testnet",
    "HYPE",
    "https://testnet-rpc.elysium.kinetiq.xyz",
    "https://elysium.kinetiq.xyz/testnet-explorer",
  ),
  99901: make(99901, "Elysium", "HYPE", "https://rpc.elysium.kinetiq.xyz", "https://elysium.kinetiq.xyz/explorer"),
};

export function chainFor(id, rpc) {
  const known = CHAINS[id];
  if (!known && !rpc) throw new Error(`Chain ${id} is not built in: set OBELISK_RPC`);
  return rpc
    ? defineChain({ ...(known ?? make(id, `Chain ${id}`, "ETH", rpc, rpc)), rpcUrls: { default: { http: [rpc] } } })
    : known;
}
