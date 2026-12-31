import { getAddress, isAddress, zeroAddress } from "viem";
import { createCode, fromB64, readCode, seal, toB64, unseal } from "./crypto.js";
import { advance, buildEntry, checkSpace, deriveSpaceId, EMPTY_HEAD, typedData } from "./protocol.js";
import { search } from "./recall.js";
import { redact } from "./redact.js";

export const TYPES = ["fact", "decision", "task", "result", "note"];
const DAY = 86_400;

export class ObeliskError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ObeliskError";
    this.status = status;
  }
}

/** A verified, encrypted, append-only memory. Every entry is signed by the agent and chained to the one before. */
export class Obelisk {
  #key;
  #account;
  #fetch;
  #queue = Promise.resolve();
  #pass;

  constructor({ relay, fetch: f = globalThis.fetch, account, code, key, space }) {
    this.relay = relay.replace(/\/+$/, "");
    this.#fetch = f;
    this.#account = account;
    this.#key = key;
    this.code = code;
    this.space = space;
    this.head = EMPTY_HEAD;
    this.entries = [];
    this.raw = [];
  }

  /**
   * Starts a memory owned by `account` (a viem local account).
   * `chainId` and `registry` say where it can be anchored; they are part of every signature.
   */
  static async create({
    relay,
    account,
    fetch,
    chainId = 84532,
    registry = zeroAddress,
    ttl = 90 * DAY,
    price = "",
    payTo = zeroAddress,
  }) {
    const code = createCode(account.address);
    const { salt, key, controller } = await readCode(code);
    const id = deriveSpaceId(controller, salt);
    const space = { id, controller, authorizer: controller, salt, chainId, registry: getAddress(registry) };
    space.signature = await account.signTypedData(typedData(space, "SpaceRegistration", { spaceId: id, ...space }));
    const terms = { ttl, price, payTo };
    const signature = await account.signTypedData(typedData(space, "Terms", { spaceId: id, ...terms }));
    const memory = new Obelisk({ relay, fetch, account, code, key, space });
    await memory.#call("POST", "/v1/spaces", { body: { space, terms: { ...terms, signature } } });
    return memory;
  }

  /** Opens a memory from its code and verifies all of it. Pass the owner's `account` to write. */
  static async open(code, { relay, fetch, account } = {}) {
    const { salt, key, controller } = await readCode(code);
    const id = deriveSpaceId(controller, salt);
    if (account && getAddress(account.address) !== controller) throw new ObeliskError("This account does not own that memory");
    const memory = new Obelisk({ relay, fetch, account, code, key });
    const { space } = await memory.#call("GET", `/v1/spaces/${id}`, { free: true });
    if (space?.id !== id || !isAddress(space.controller) || getAddress(space.controller) !== controller || space.salt !== salt)
      throw new ObeliskError("The relay returned another space");
    await checkSpace(space);
    memory.space = space;
    await memory.sync();
    return memory;
  }

  async #call(method, path, { body, headers, free } = {}) {
    const res = await (free ? globalThis.fetch : this.#fetch)(`${this.relay}${path}`, {
      method,
      headers: { ...(body && { "content-type": "application/json" }), ...headers },
      body: body && JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new ObeliskError(json.error ?? `Relay answered ${res.status}`, res.status);
    return json;
  }

  async #access(action) {
    const deadline = Math.floor(Date.now() / 1000) + 120;
    const message = { spaceId: this.space.id, action, deadline };
    return { "x-obelisk-access": `${deadline}.${await this.#account.signTypedData(typedData(this.space, "Access", message))}` };
  }

  // One operation at a time: entries must be signed in order.
  #run(fn) {
    const p = this.#queue.then(fn);
    this.#queue = p.catch(() => {});
    return p;
  }

  async #accept(entry) {
    const payload = fromB64(entry.data);
    const head = await advance(this.space, this.head, { ...entry, payload });
    const content = await unseal(payload, this.#key, this.space.id, head.sequence);
    this.head = head;
    this.raw.push({ delta: entry.delta, signature: entry.signature, stateRoot: head.stateRoot });
    this.entries.push({ ...content, sequence: head.sequence });
  }

  async #sync() {
    for (;;) {
      const headers = this.#pass ? { "x-obelisk-pass": this.#pass } : this.#account ? await this.#access("read") : {};
      const page = await this.#call("GET", `/v1/spaces/${this.space.id}/entries?after=${this.head.sequence}`, { headers });
      this.#pass = page.pass ?? this.#pass;
      if (page.head.sequence < this.head.sequence) throw new ObeliskError("Rollback: the relay is hiding entries already seen");
      for (const e of page.entries) await this.#accept(e);
      if (this.head.sequence >= page.head.sequence) return this;
      if (!page.entries.length) throw new ObeliskError("The relay announced entries it did not send");
    }
  }

  /** Fetches and verifies what is new. Throws if anything was altered, reordered, forged or withdrawn. */
  sync() {
    return this.#run(() => this.#sync());
  }

  /** Adds an entry. Common credentials are removed first unless `keepSecrets` is set. */
  remember(text, { type = "note", tags = [], keepSecrets = false } = {}) {
    if (!this.#account) throw new ObeliskError("Read-only: the owner's account is needed to write");
    if (typeof text !== "string" || !text.trim()) throw new ObeliskError("Nothing to remember");
    if (!TYPES.includes(type)) throw new ObeliskError(`type must be one of ${TYPES.join(", ")}`);
    const { value, found } = keepSecrets ? { value: { text, tags }, found: [] } : redact({ text: text.trim(), tags });
    return this.#run(async () => {
      for (let attempt = 0; ; attempt++) {
        const sequence = this.head.sequence + 1;
        const payload = await seal({ type, ...value, at: new Date().toISOString() }, this.#key, this.space.id, sequence);
        const entry = {
          ...(await buildEntry({ account: this.#account, space: this.space, head: this.head, payload })),
          data: toB64(payload),
        };
        try {
          await this.#call("POST", `/v1/spaces/${this.space.id}/entries`, { body: entry });
        } catch (e) {
          // Another session of the same agent wrote first: catch up, then sign on top of it.
          if (e.status !== 409 || attempt === 4) throw e;
          await this.#sync();
          continue;
        }
        await this.#accept(entry);
        return { sequence, stateRoot: this.head.stateRoot, removed: found };
      }
    });
  }

  recall(query, options) {
    return search(this.entries, query, options);
  }

  /** Deletes the ciphertext from the relay. Anchored commitments stay on chain, and reveal nothing. */
  async forget() {
    if (!this.#account) throw new ObeliskError("The owner's account is needed");
    return this.#call("DELETE", `/v1/spaces/${this.space.id}`, { headers: await this.#access("delete") });
  }
}
