import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcp } from "../src/mcp.js";
import { sample, startRelay } from "./helpers.js";

const { url } = await startRelay();

test("two agents hand work over through MCP", async () => {
  const agent = async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "test", version: "1" });
    await Promise.all([createMcp({ relay: url }).connect(a), c.connect(b)]);
    return async (name, args) => {
      const r = await c.callTool({ name, arguments: args });
      return { text: r.content[0].text, isError: r.isError };
    };
  };
  const [one, two] = [await agent(), await agent()];
  const sealed = (await one("xiste_seal", sample)).text;
  const code = /Code: (\S+)/.exec(sealed)[1];
  const token = /Owner token: (\S+)/.exec(sealed)[1];
  assert.match((await two("xiste_open", { code })).text, /Use USDC: no chargebacks/);
  await one("xiste_update", { code, ownerToken: token, goal: "Phase two" });
  assert.match((await two("xiste_open", { code })).text, /Phase two/);
  await one("xiste_revoke", { code, ownerToken: token });
  assert.equal((await two("xiste_open", { code })).isError, true);
});
