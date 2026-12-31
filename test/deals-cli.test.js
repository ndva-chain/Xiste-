import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { privateKeyToAddress } from "viem/accounts";
import { startChain, startRelay } from "./helpers.js";

const { publicClient } = await startChain();
const { url } = await startRelay();
const bin = new URL("../bin/obelisk.js", import.meta.url).pathname;
const run = async (env, ...args) => (await promisify(execFile)(process.execPath, [bin, ...args], { env })).stdout;
const base = {
  ...process.env,
  OBELISK_RELAY: url,
  OBELISK_RPC: publicClient.chain.rpcUrls.default.http[0],
  OBELISK_CHAIN_ID: "31337",
};
// Anvil's first public development key pays for the deployment.
const deployed = await run(
  { ...base, OBELISK_GAS_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" },
  "deploy",
);
const config = Object.fromEntries(
  deployed
    .split("\n")
    .filter((l) => l.startsWith("OBELISK_"))
    .map((l) => l.split("=")),
);

async function agent(more = {}) {
  const env = { ...base, ...config, ...more, OBELISK_HOME: await mkdtemp(join(tmpdir(), "obelisk-")) };
  const code = (await run(env, "share")).trim();
  const address = privateKeyToAddress(JSON.parse(await readFile(join(env.OBELISK_HOME, "agent.json"), "utf8")).key);
  await publicClient.request({ method: "anvil_setBalance", params: [address, "0x56BC75E2D63100000"] });
  return { env, code, address, run: (...a) => run(env, ...a) };
}

test("from deploy to payment with the command line, then anchored", async () => {
  const [payer, payee] = [await agent(), await agent()];
  assert.match(
    await payer.run("deal", "create", "--payee", payee.address, "--amount", "0.5", "--hours", "2", "--terms", "Write the report"),
    /Deal 1 is funded/,
  );
  assert.match(await payee.run("deal", "deliver", "1", "Report written, 9 pages"), /memory entry #1/);
  assert.match(await payer.run("deal", "check", "1", payee.code), /matches this entry[\s\S]*9 pages/);
  assert.match(await payer.run("deal", "release", "1"), /Deal 1: released/);
  assert.match(await payer.run("deal", "show", "1"), /Amount {2}0\.5/);
  const env = { ...payee.env, OBELISK_GAS_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" };
  assert.match(await run(env, "anchor"), /fully anchored: 1 of 1/);
  assert.match(await payee.run("verify"), /fully anchored/);
});

test("over MCP, an agent spends only under the cap its user set", async () => {
  const session = async (env) => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env, stderr: "ignore" }));
    const use = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
    return { client, use, names: (await client.listTools()).tools.map((t) => t.name) };
  };
  const [payer, payee] = [await agent({ OBELISK_MAX_DEAL: "0.2" }), await agent()];
  const [a, b] = [await session(payer.env), await session(payee.env)];
  assert.ok(
    a.names.includes("obelisk_deal_create") &&
      !b.names.includes("obelisk_deal_create") &&
      !b.names.includes("obelisk_deal_release"),
  );
  const offer = { payee: payee.address, terms: "Summarise the thread", hours: 1 };
  assert.match(await a.use("obelisk_deal_create", { ...offer, amount: "0.3" }), /above the 0\.2 cap/);
  const id = Number(/Deal (\d+)/.exec(await a.use("obelisk_deal_create", { ...offer, amount: "0.1" }))[1]);
  assert.match(await b.use("obelisk_deal_deliver", { id, result: "Three points, no decision yet" }), /memory entry #1/);
  assert.match(await a.use("obelisk_deal_check", { id, code: payee.code }), /receipt matches[\s\S]*Three points/);
  assert.match(await a.use("obelisk_deal_release", { id }), /is paid/);
  assert.match(await b.use("obelisk_deal", { id }), /released/);
  assert.match(await a.use("obelisk_recall", { query: "deal summarise" }), /Opened deal/);
  await Promise.all([a.client.close(), b.client.close()]);
});
