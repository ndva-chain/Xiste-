// Compiles the contracts. `npm run compile` writes contracts/*.json; tests check they are current.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import solc from "solc";

const NAMES = ["ObeliskRegistry", "ObeliskEscrow"];
const local = (name) => new URL(`../contracts/${name}`, import.meta.url);
const read = (name) =>
  readFileSync(name.startsWith("@") ? new URL(`../node_modules/${name}`, import.meta.url) : local(name), "utf8");

function run(sources) {
  const input = {
    language: "Solidity",
    sources: Object.fromEntries(Object.entries(sources).map(([f, content]) => [f, { content }])),
    settings: {
      viaIR: true,
      optimizer: { enabled: true, runs: 1000 },
      evmVersion: "cancun",
      metadata: { bytecodeHash: "none" },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: (path) => ({ contents: read(path) }) }));
  const problems = (out.errors ?? []).map((e) => e.formattedMessage);
  if (problems.length) throw new Error(problems.join("\n"));
  return (file, name) => {
    const c = out.contracts[file][name];
    return { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` };
  };
}

export function compile() {
  const get = run(Object.fromEntries(NAMES.map((n) => [`${n}.sol`, read(`${n}.sol`)])));
  return Object.fromEntries(NAMES.map((n) => [n, get(`${n}.sol`, n)]));
}

/** For contracts that exist only in tests. */
export const compileOne = (source, name) => run({ "Test.sol": source })("Test.sol", name);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  for (const [name, artifact] of Object.entries(compile())) {
    writeFileSync(local(`${name}.json`), `${JSON.stringify(artifact, null, 1)}\n`);
    console.log(`contracts/${name}.json written`);
  }
}
