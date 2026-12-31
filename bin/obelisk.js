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

  obelisk deal create --payee <0x...> --amount <n> --hours <n> --terms <text>
                      [--review <hours>] [--token <0x...>] [--arbiter <0x...>]
  obelisk deal show|release|claim|cancel|reclaim|dispute|expire <id>
  obelisk deal deliver <id> <result>  write the result to memory, hand over its receipt
  obelisk deal check <id> <code>      read what was delivered, and check the receipt
  obelisk deal vote <id> pay|refund   for arbiters

  obelisk mcp                         MCP server (stdio)
  obelisk serve                       run a relay and the website
  obelisk deploy                      deploy the registry and the escrow

Settings are environment variables, listed in .env.example.`;

const env = process.env;
const chainId = () => Number(env.OBELISK_CHAIN_ID ?? 84532);

async function clients(key) {
  const [{ createPublicClient, createWalletClient, http }, { privateKeyToAccount }, { chainFor }] = await Promise.all([
    import("viem"),
    import("viem/accounts"),
    import("../src/chains.js"),
  ]);
  const chain = chainFor(chainId(), env.OBELISK_RPC);
  const publicClient = createPublicClient({ chain, transport: http() });
  return {
    publicClient,
    walletClient: key && createWalletClient({ chain, transport: http(), account: privateKeyToAccount(key) }),
  };
}
async function chain({ wallet = false } = {}) {
  if (wallet && !env.OBELISK_GAS_KEY)
    throw new Error("Set OBELISK_GAS_KEY: the key that pays for gas. Use a wallet that holds only that.");
  return clients(wallet && env.OBELISK_GAS_KEY);
}
/** Deals are made by the agent itself, with the same key that signs its memory. */
async function myDeals() {
  if (!env.OBELISK_ESCROW) throw new Error("Set OBELISK_ESCROW: the address of the escrow contract");
  const [{ Deals }, { agentKey }] = await Promise.all([import("../src/deals.js"), import("../src/agent.js")]);
  await mine();
  return new Deals({ escrow: env.OBELISK_ESCROW, ...(await clients(await agentKey())) });
}

async function buyer() {
  if (!env.OBELISK_PAYER_KEY) return {};
  if (!env.OBELISK_MAX_USD) throw new Error("Set OBELISK_MAX_USD: the most a single read may cost");
  const { payingFetch } = await import("../src/pay.js");
  return { fetch: payingFetch({ privateKey: env.OBELISK_PAYER_KEY, maxUsd: env.OBELISK_MAX_USD, network: env.OBELISK_NETWORK }) };
}

const settings = () => ({
  relay: env.OBELISK_RELAY,
  chainId: chainId(),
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
  await createMcp({
    load: mine,
    relay: env.OBELISK_RELAY ?? "http://localhost:8787",
    ...(await buyer()),
    verify,
    deals: env.OBELISK_ESCROW && myDeals,
    maxDeal: env.OBELISK_MAX_DEAL,
  }).connect(new StdioServerTransport());
}

async function deal([action, id, ...rest], o) {
  const { formatUnits, parseEther, parseUnits, erc20Abi, zeroAddress } = await import("viem");
  const deals = await myDeals();
  const decimals = (token) =>
    token === zeroAddress ? 18 : deals.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
  const number = (v, name) => (Number(v) > 0 ? Number(v) : usage(`--${name} must be a number above zero`));
  if (action === "create") {
    if (!o.payee || !o.amount || !o.terms) usage("--payee, --amount and --terms are required");
    const r = await deals.create({
      payee: o.payee,
      token: o.token,
      amount: o.token ? parseUnits(o.amount, await decimals(o.token)) : parseEther(o.amount),
      terms: o.terms,
      deliverBy: Math.floor(Date.now() / 1000 + number(o.hours, "hours") * 3600),
      reviewPeriod: Math.round(number(o.review ?? 24, "review") * 3600),
      arbiters: o.arbiter,
    });
    if (!o.arbiter)
      console.error("No arbiter: this deal cannot be disputed. Once something is delivered, the money goes to the payee.");
    return console.log(`Deal ${r.id} is funded\n${r.hash}`);
  }
  if (!/^\d+$/.test(id ?? "")) usage("a deal number is required");
  if (action === "show") {
    const d = await deals.get(id);
    return console.log(
      `Deal ${id}: ${d.status}\nPayer   ${d.payer}\nPayee   ${d.payee}\nAmount  ${formatUnits(d.amount, await decimals(d.token))}\nDeliver by ${new Date(Number(d.deliverBy) * 1000).toISOString()}`,
    );
  }
  if (action === "deliver" && rest.length) {
    const r = await deals.deliver(id, await mine(), rest.join(" "));
    return console.log(`Delivered as memory entry #${r.sequence}\n${r.hash}`);
  }
  if (action === "check" && rest[0]) {
    const { Obelisk } = await import("../src/memory.js");
    const { entry } = await deals.inspect(
      id,
      await Obelisk.open(rest[0], { relay: env.OBELISK_RELAY ?? "http://localhost:8787", ...(await buyer()) }),
    );
    console.log("The receipt on chain matches this entry:\n");
    return show([entry]);
  }
  if (action === "vote" && ["pay", "refund"].includes(rest[0])) await deals.vote(id, rest[0] === "pay");
  else if (["release", "claim", "cancel", "reclaim", "dispute", "expire"].includes(action)) await deals[action](id);
  else usage("unknown deal command");
  console.log(`Deal ${id}: ${(await deals.get(id)).status}`);
}

const usage = (problem) => {
  throw new Error(`${problem}\n\n${HELP}`);
};

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      type: { type: "string" },
      tag: { type: "string", multiple: true },
      arbiter: { type: "string", multiple: true },
      ...Object.fromEntries(["payee", "amount", "token", "hours", "review", "terms"].map((n) => [n, { type: "string" }])),
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, ...rest] = positionals;
  const text = rest.join(" ");
  if (!cmd || values.help) return console.log(HELP);
  if (cmd === "serve") return serve();
  if (cmd === "mcp") return mcp();
  if (cmd === "deal") return deal(rest, values);
  if (cmd === "deploy") {
    const [{ artifact }, { escrowArtifact }] = await Promise.all([import("../src/anchor.js"), import("../src/deals.js")]);
    const { publicClient, walletClient } = await chain({ wallet: true });
    const put = async (contract) => {
      const hash = await walletClient.deployContract(contract);
      return (await publicClient.waitForTransactionReceipt({ hash })).contractAddress;
    };
    const owner = walletClient.account.address;
    const registry = await put(artifact);
    // No fee to start with: the owner can set one later, 2% at most, for new deals only.
    const escrow = await put({ ...escrowArtifact, args: [owner, owner, 0n] });
    return console.log(
      `# ${walletClient.chain.name}. Add to .env, before creating a memory:\nOBELISK_CHAIN_ID=${chainId()}\nOBELISK_REGISTRY=${registry}\nOBELISK_ESCROW=${escrow}`,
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
  usage("Unknown or incomplete command");
}

main().catch((e) => {
  console.error(`Error: ${e.shortMessage ?? e.message}`);
  process.exit(1);
});
