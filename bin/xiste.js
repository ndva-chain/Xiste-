#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const HELP = `Xiste: sealed memory for AI agents

  xiste serve                          run a relay and the website
  xiste mcp                            run the MCP server (stdio)
  xiste seal handoff.json [options]    encrypt and store ("-" reads stdin)
      --ttl <seconds>  --reads <n>  --price <usdc> --pay-to <0x...>
  xiste open <code> [--json]           fetch and decrypt
  xiste info <code>                    price, size and expiry
  xiste revoke <code> <owner-token>    delete it

Environment: XISTE_RELAY (default http://localhost:8787). See .env.example.`;

const env = process.env;
const relay = env.XISTE_RELAY ?? "http://localhost:8787";

async function wallet() {
  if (!env.XISTE_PAYER_KEY) return {};
  if (!env.XISTE_MAX_USD) throw new Error("Set XISTE_MAX_USD: the most a single read may cost");
  const { payingFetch } = await import("../src/pay.js");
  return {
    canPay: true,
    fetch: payingFetch({ privateKey: env.XISTE_PAYER_KEY, maxUsd: env.XISTE_MAX_USD, network: env.XISTE_NETWORK }),
  };
}

async function main() {
  const {
    positionals: [cmd, a, b],
    values: o,
  } = parseArgs({
    allowPositionals: true,
    options: {
      ttl: { type: "string" },
      reads: { type: "string" },
      price: { type: "string" },
      "pay-to": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (!cmd || o.help) return console.log(HELP);

  if (cmd === "serve") {
    const [{ createRelay }, { Store }] = await Promise.all([import("../src/server.js"), import("../src/store.js")]);
    const store = new Store(env.XISTE_DB ?? "xiste.db");
    const server = createRelay({
      store,
      network: env.XISTE_NETWORK,
      facilitator: env.XISTE_FACILITATOR?.replace(/\/+$/, ""),
      publicUrl: env.PUBLIC_URL?.replace(/\/+$/, ""),
      trustProxy: env.TRUST_PROXY === "1",
    });
    const port = Number(env.PORT ?? 8787);
    server.listen(port, () => console.log(`Xiste relay on http://localhost:${port}`));
    const stop = () => {
      server.close(() => {
        store.close();
        process.exit(0);
      });
      server.closeIdleConnections();
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    return;
  }
  if (cmd === "mcp") {
    const [{ createMcp }, { StdioServerTransport }] = await Promise.all([
      import("../src/mcp.js"),
      import("@modelcontextprotocol/sdk/server/stdio.js"),
    ]);
    return createMcp({ relay, ...(await wallet()) }).connect(new StdioServerTransport());
  }

  const { Xiste, toMarkdown } = await import("../src/client.js");
  if (cmd === "seal" && a) {
    const input = JSON.parse(await readFile(a === "-" ? "/dev/stdin" : a, "utf8"));
    const r = await new Xiste({ relay }).seal(input, {
      ttl: o.ttl && Number(o.ttl),
      maxReads: o.reads && Number(o.reads),
      price: o.price,
      payTo: o["pay-to"],
    });
    return console.log(JSON.stringify(r, null, 2));
  }
  if (cmd === "open" && a) {
    const r = await new Xiste({ relay, ...(await wallet()) }).open(a);
    return console.log(o.json ? JSON.stringify(r, null, 2) : toMarkdown(r.content));
  }
  if (cmd === "info" && a) return console.log(JSON.stringify(await new Xiste({ relay }).info(a), null, 2));
  if (cmd === "revoke" && a && b) return console.log(JSON.stringify(await new Xiste({ relay }).revoke(a, b)));
  throw new Error(`Unknown or incomplete command\n\n${HELP}`);
}

main().catch((e) => {
  console.error(`Error: ${e.message}`);
  process.exit(1);
});
