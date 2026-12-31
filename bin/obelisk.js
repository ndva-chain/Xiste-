#!/usr/bin/env node
import { parseArgs } from "node:util";

const HELP = `Obelisk: memory AI agents can prove

  obelisk remember <text> [--type decision] [--tag billing]
  obelisk recall <query>
  obelisk log                         every entry, oldest first
  obelisk share                       the code that gives read access
  obelisk read <code> [query]         read another agent's memory
  obelisk verify                      check signatures, order, and the chain
  obelisk anchor                      put the history on chain
  obelisk forget                      delete the content from the relay

  obelisk mcp                         MCP server (stdio)
  obelisk serve                       run a relay and the website
  obelisk deploy                      deploy the ERC-8350 registry

Settings are environment variables, listed in .env.example.`;

const env = process.env;
const CHAINS = { 84532: "https://sepolia.base.org", 8453: "https://mainnet.base.org" };

async function chain({ wallet = false } = {}) {
  const [{ createPublicClient, createWalletClient, defineChain, http }, { privateKeyToAccount }] = await Promise.all([
    import("viem"),
    import("viem/accounts"),
  ]);
  const id = Number(env.OBELISK_CHAIN_ID ?? 84532);
  const url = env.OBELISK_RPC ?? CHAINS[id];
  if (!url) throw new Error("Set OBELISK_RPC for this chain");
  const c = defineChain({
    id,
    name: `Chain ${id}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  const out = { publicClient: createPublicClient({ chain: c, transport: http() }) };
  if (wallet) {
    if (!env.OBELISK_GAS_KEY)
      throw new Error("Set OBELISK_GAS_KEY: the key that pays for gas. Use a wallet that holds only that.");
    out.walletClient = createWalletClient({ chain: c, transport: http(), account: privateKeyToAccount(env.OBELISK_GAS_KEY) });
  }
  return out;
}

async function buyer() {
  if (!env.OBELISK_PAYER_KEY) return {};
  if (!env.OBELISK_MAX_USD) throw new Error("Set OBELISK_MAX_USD: the most a single read may cost");
  const { payingFetch } = await import("../src/pay.js");
  return { fetch: payingFetch({ privateKey: env.OBELISK_PAYER_KEY, maxUsd: env.OBELISK_MAX_USD, network: env.OBELISK_NETWORK }) };
}

const settings = () => ({
  relay: env.OBELISK_RELAY,
  chainId: Number(env.OBELISK_CHAIN_ID ?? 84532),
  registry: env.OBELISK_REGISTRY || undefined,
});
const mine = async () => (await import("../src/agent.js")).loadAgent(settings());
const show = (entries) =>
  console.log(
    entries
      .map(
        (e) =>
          `#${e.sequence}  ${e.at.slice(0, 16).replace("T", " ")}  ${e.type}${e.tags?.length ? `  [${e.tags.join(", ")}]` : ""}\n${e.text}`,
      )
      .join("\n\n") || "Nothing found.",
  );

async function serve() {
  const [{ createRelay }, { Store }] = await Promise.all([import("../src/server.js"), import("../src/store.js")]);
  const store = new Store(env.OBELISK_DB ?? "obelisk.db");
  const server = createRelay({
    store,
    network: env.OBELISK_NETWORK,
    facilitator: env.OBELISK_FACILITATOR?.replace(/\/+$/, ""),
    publicUrl: env.PUBLIC_URL?.replace(/\/+$/, ""),
    trustProxy: env.TRUST_PROXY === "1",
  });
  const port = Number(env.PORT ?? 8787);
  server.listen(port, () => console.log(`Obelisk relay on http://localhost:${port}`));
  const stop = () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

async function mcp() {
  const [{ createMcp }, { StdioServerTransport }, { verifyOnChain }] = await Promise.all([
    import("../src/mcp.js"),
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("../src/anchor.js"),
  ]);
  const verify = env.OBELISK_REGISTRY && (async (m) => verifyOnChain(m, (await chain()).publicClient));
  await createMcp({ load: mine, relay: env.OBELISK_RELAY ?? "http://localhost:8787", ...(await buyer()), verify }).connect(
    new StdioServerTransport(),
  );
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { type: { type: "string" }, tag: { type: "string", multiple: true }, help: { type: "boolean", short: "h" } },
  });
  const [cmd, ...rest] = positionals;
  const text = rest.join(" ");
  if (!cmd || values.help) return console.log(HELP);
  if (cmd === "serve") return serve();
  if (cmd === "mcp") return mcp();
  if (cmd === "deploy") {
    const { artifact } = await import("../src/anchor.js");
    const { publicClient, walletClient } = await chain({ wallet: true });
    const hash = await walletClient.deployContract(artifact);
    const { contractAddress, gasUsed } = await publicClient.waitForTransactionReceipt({ hash });
    return console.log(
      `Registry deployed at ${contractAddress} (${gasUsed} gas)\nSet OBELISK_REGISTRY=${contractAddress} before creating a memory.`,
    );
  }
  if (cmd === "read" && rest[0]) {
    const { Obelisk } = await import("../src/memory.js");
    const m = await Obelisk.open(rest[0], { relay: env.OBELISK_RELAY ?? "http://localhost:8787", ...(await buyer()) });
    console.error(`Signed by ${m.space.controller}`);
    return show(rest[1] ? m.recall(rest.slice(1).join(" ")) : m.entries);
  }
  if (cmd === "remember" && text) {
    const r = await (await mine()).remember(text, { type: values.type, tags: values.tag });
    return console.log(
      `#${r.sequence} saved, state root ${r.stateRoot}${r.removed.length ? `\nRemoved first: ${r.removed.join(", ")}` : ""}`,
    );
  }
  if (cmd === "recall" && text) return show((await mine()).recall(text));
  if (cmd === "log") return show((await mine()).entries);
  if (cmd === "share") return console.log((await mine()).code);
  if (cmd === "forget") {
    await (await mine()).forget();
    return console.log("Deleted from the relay.");
  }
  if (cmd === "verify") {
    const m = await mine();
    console.log(`${m.head.sequence} entries, all signed by ${m.space.controller} and in order\nState root ${m.head.stateRoot}`);
    if (!/^0x0+$/.test(m.space.registry)) {
      const { verifyOnChain } = await import("../src/anchor.js");
      const r = await verifyOnChain(m, (await chain()).publicClient);
      console.log(`${r.status}: ${r.anchored} of ${r.total} on chain`);
    }
    return;
  }
  if (cmd === "anchor") {
    const { anchor } = await import("../src/anchor.js");
    const r = await anchor(await mine(), {
      ...(await chain({ wallet: true })),
      onStep: (s) => console.log(`${s.functionName}  ${s.hash}  ${s.gas} gas`),
    });
    return console.log(`${r.status}: ${r.anchored} of ${r.total} on chain`);
  }
  throw new Error(`Unknown or incomplete command\n\n${HELP}`);
}

main().catch((e) => {
  console.error(`Error: ${e.shortMessage ?? e.message}`);
  process.exit(1);
});
