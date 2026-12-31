import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createRelay } from "../src/server.js";
import { listen, startRelay } from "./helpers.js";

const { url } = await startRelay();
const bin = new URL("../bin/obelisk.js", import.meta.url).pathname;
const env = async () => ({ ...process.env, OBELISK_RELAY: url, OBELISK_HOME: await mkdtemp(join(tmpdir(), "obelisk-")) });
const cli = (e, ...args) => promisify(execFile)(process.execPath, [bin, ...args], { env: e });

async function session(e) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env: e, stderr: "ignore" }));
  const use = async (name, args = {}) => {
    const r = await client.callTool({ name: `obelisk_${name}`, arguments: args });
    return { text: r.content[0].text, isError: r.isError };
  };
  return { use, close: () => client.close() };
}

test("an agent remembers across sessions, and shares with another agent", async () => {
  const e = await env();
  const one = await session(e);
  await one.use("remember", { text: "We chose Base: customers already hold funds there", type: "decision" });
  await one.close();

  const two = await session(e);
  assert.match((await two.use("recall", { query: "why base" })).text, /customers already hold funds/);
  assert.match((await two.use("verify")).text, /1 entries, all signed by 0x/);
  const code = (await two.use("share")).text;
  await two.close();

  const other = await session(await env());
  assert.match((await other.use("recall", { query: "base" })).text, /Nothing about that/);
  assert.match((await other.use("read", { code })).text, /signed by 0x[\s\S]*Base/);
  assert.equal((await other.use("read", { code: "obelisk_bad" })).isError, true);
  await other.close();
});

test("the command line shares the same memory, in a private file", async () => {
  const e = await env();
  await cli(e, "remember", "Refunds need two signatures", "--type", "fact", "--tag", "billing");
  assert.match((await cli(e, "recall", "refund")).stdout, /two signatures/);
  const code = (await cli(e, "share")).stdout.trim();
  assert.match((await cli(await env(), "read", code)).stdout, /\[billing\]/);
  assert.equal((await stat(join(e.OBELISK_HOME, "agent.json"))).mode & 0o777, 0o600);
  await assert.rejects(cli(e, "nonsense"));
});

test("rate limit and static files", async () => {
  const u = await listen(createRelay({ rateLimit: 3 }));
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(`${u}/health`)).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  const v = await listen(createRelay());
  for (const p of ["/../package.json", "/..%2fpackage.json", "/.env", "/nope.html"])
    assert.equal((await fetch(v + p)).status, 404);
});
