import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { after } from "node:test";
import { createPublicClient, createWalletClient, defineChain, http, verifyTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { artifact } from "../src/anchor.js";
import { Obelisk } from "../src/memory.js";
import { createRelay } from "../src/server.js";
import { Store } from "../src/store.js";

export const agent = () => privateKeyToAccount(generatePrivateKey());

export async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

export async function startRelay(options) {
  const store = new Store();
  const url = await listen(createRelay({ store, rateLimit: 100_000, ...options }));
  const create = (more) => Obelisk.create({ relay: url, account: agent(), ...more });
  return { store, url, create };
}

/** A real EVM node, with the registry deployed on it. */
export async function startChain() {
  const bin = new URL("../node_modules/.bin/anvil", import.meta.url).pathname;
  const node = spawn(
    process.execPath,
    [new URL("../node_modules/@foundry-rs/anvil/bin.mjs", import.meta.url).pathname, "--port", "0"],
    { env: { ...process.env, ANVIL: bin } },
  );
  after(() => node.kill());
  let log = "";
  const url = await new Promise((resolve, reject) => {
    const read = (d) => {
      log += d;
      const m = /Listening on ([\d.:]+)/.exec(log);
      if (m) resolve(`http://${m[1]}`);
    };
    node.stdout.on("data", read);
    node.stderr.on("data", read);
    node.on("exit", () => reject(new Error(`anvil stopped: ${log.slice(-400)}`)));
  });
  const chain = defineChain({
    id: 31337,
    name: "anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(), pollingInterval: 20 });
  // Anvil's first public development account.
  const payer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  const walletClient = createWalletClient({ chain, transport: http(), account: payer, pollingInterval: 20 });
  const deploy = async () =>
    (await publicClient.waitForTransactionReceipt({ hash: await walletClient.deployContract(artifact) })).contractAddress;
  return { publicClient, walletClient, registry: await deploy(), deploy };
}

/** Stand-in facilitator: really checks the EIP-3009 signature, then pretends to submit it on chain. */
export async function startFacilitator() {
  const state = { verify: 0, settle: 0, down: false, refuse: false };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (state.down) return req.socket.destroy();
    const { paymentPayload: p, paymentRequirements: r } = JSON.parse(raw);
    const { signature, authorization: a } = p.payload;
    const names = [
      ["from", "address"],
      ["to", "address"],
      ["value", "uint256"],
      ["validAfter", "uint256"],
      ["validBefore", "uint256"],
      ["nonce", "bytes32"],
    ];
    const signed = await verifyTypedData({
      address: a.from,
      signature,
      domain: { name: r.extra.name, version: r.extra.version, chainId: 84532, verifyingContract: r.asset },
      primaryType: "TransferWithAuthorization",
      types: { TransferWithAuthorization: names.map(([name, type]) => ({ name, type })) },
      message: a,
    });
    const ok = signed && a.value === r.amount && a.to.toLowerCase() === r.payTo.toLowerCase();
    state[req.url.slice(1)]++;
    const settled = state.refuse
      ? { success: false, errorReason: "insufficient_funds", transaction: "", network: r.network }
      : { success: ok, transaction: `0x${"ab".repeat(32)}`, network: r.network, payer: a.from };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/verify" ? { isValid: ok, payer: a.from } : settled));
  });
  return { state, facilitator: await listen(server) };
}
