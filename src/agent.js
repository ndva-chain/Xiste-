// The local identity of an agent: one key, one memory, in a file only its user can read.
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Obelisk } from "./memory.js";

export const home = (env = process.env) => env.OBELISK_HOME ?? join(homedir(), ".obelisk");

export async function loadAgent({ dir = home(), relay, fetch, chainId, registry } = {}) {
  const file = join(dir, "agent.json");
  let saved;
  try {
    saved = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`Cannot read ${file}: ${e.message}`);
  }
  if (saved) return Obelisk.open(saved.code, { relay: relay ?? saved.relay, fetch, account: privateKeyToAccount(saved.key) });

  const key = generatePrivateKey();
  const url = relay ?? "http://localhost:8787";
  const memory = await Obelisk.create({ relay: url, fetch, account: privateKeyToAccount(key), chainId, registry });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(`${file}.tmp`, JSON.stringify({ key, code: memory.code, relay: url }, null, 2), { mode: 0o600 });
  await chmod(`${file}.tmp`, 0o600);
  await rename(`${file}.tmp`, file);
  return memory;
}

/** The key that signs this agent's memory and its deals. */
export async function agentKey(dir = home()) {
  return JSON.parse(await readFile(join(dir, "agent.json"), "utf8")).key;
}
