import { createCode, derive, handoff, open, random, redact, seal, toB64 } from "./core.js";

export * from "./core.js";

export class XisteError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "XisteError";
    this.status = status;
    this.body = body;
  }
}

/** Client for a Xiste relay. Pass an x402-enabled `fetch` to open paid letters. */
export class Xiste {
  constructor({ relay = "http://localhost:8787", fetch: f = globalThis.fetch } = {}) {
    this.relay = relay.replace(/\/+$/, "");
    this.fetch = f;
  }

  async #call(method, path, { token, body, fetch: f = this.fetch } = {}) {
    const res = await f(`${this.relay}${path}`, {
      method,
      headers: { ...(body && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new XisteError(json.error ?? `Relay answered ${res.status}`, res.status, json);
    return json;
  }

  /**
   * Seals a handoff and stores the ciphertext.
   * @param input  { goal, facts?, decisions?, constraints?, blockers?, next?, notes? }
   * @param options { ttl?: seconds, maxReads?: number, price?: "0.05", payTo?: "0x...", keepSecrets?: boolean }
   * @returns { code, ownerToken, ... } Share `code` to give read access. Keep `ownerToken` to update or revoke.
   */
  async seal(input, { ttl, maxReads, price, payTo, keepSecrets = false } = {}) {
    const checked = handoff(input);
    const { value, found } = keepSecrets ? { value: checked, found: [] } : redact(checked);
    const code = createCode();
    const ownerToken = toB64(random(32));
    const { id, data, size } = await seal(value, code);
    const stored = await this.#call("POST", "/v1/letters", {
      token: ownerToken,
      body: { id, data, ttl, maxReads, price, payTo },
    });
    return { code, ownerToken, id, size, removed: found, expiresAt: stored.expiresAt };
  }

  async open(code) {
    const { id } = await derive(code);
    const { data, ...meta } = await this.#call("GET", `/v1/letters/${id}`);
    return { content: await open(data, code), ...meta };
  }

  /** Price, size and expiry, without using a read and without paying. */
  async info(code) {
    const { id } = await derive(code);
    return this.#call("GET", `/v1/letters/${id}/info`, { fetch: globalThis.fetch });
  }

  /** Replaces the content. The code stays the same. */
  async update(code, ownerToken, input, { keepSecrets = false } = {}) {
    const checked = handoff(input);
    const { value, found } = keepSecrets ? { value: checked, found: [] } : redact(checked);
    const { id, data } = await seal(value, code);
    return { ...(await this.#call("PUT", `/v1/letters/${id}`, { token: ownerToken, body: { data } })), removed: found };
  }

  async revoke(code, ownerToken) {
    const { id } = await derive(code);
    return this.#call("DELETE", `/v1/letters/${id}`, { token: ownerToken });
  }
}
