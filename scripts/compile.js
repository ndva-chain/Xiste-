// Compiles the registry. `npm run compile` writes contracts/ObeliskRegistry.json; tests check it is current.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import solc from "solc";

const read = (name) => readFileSync(new URL(`../contracts/${name}`, import.meta.url), "utf8");

export function compile() {
  const sources = Object.fromEntries(["ObeliskRegistry.sol", "IAgentMemoryState.sol"].map((f) => [f, { content: read(f) }]));
  const out = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources,
        settings: {
          optimizer: { enabled: true, runs: 1000 },
          evmVersion: "cancun",
          metadata: { bytecodeHash: "none" },
          outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
        },
      }),
    ),
  );
  const problems = (out.errors ?? []).map((e) => e.formattedMessage);
  if (problems.length) throw new Error(problems.join("\n"));
  const c = out.contracts["ObeliskRegistry.sol"].ObeliskRegistry;
  return { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  writeFileSync(new URL("../contracts/ObeliskRegistry.json", import.meta.url), `${JSON.stringify(compile(), null, 1)}\n`);
  console.log("contracts/ObeliskRegistry.json written");
}
