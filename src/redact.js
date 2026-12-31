// Best-effort removal of credentials before anything is sealed.
const SECRETS = [
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ["api key", /\b(?:sk|rk|pk)[-_](?:live|test|ant|proj|or)[-_][A-Za-z0-9_-]{12,}/g],
  ["api key", /\bsk-[A-Za-z0-9]{20,}/g],
  ["github token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g],
  ["aws key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ["obelisk code", /\bobelisk_[A-Za-z0-9_-]{70}/g],
];
// 32-byte hex is only a secret when the words around it say so: transaction hashes look the same.
const NAMED =
  /((?:private[ _-]?key|secret(?:[ _-]?key)?|password|passwd|api[ _-]?key|access[ _-]?token|seed(?:[ _-]?phrase)?|mnemonic)["']?\s*(?:is\s+|[:=]\s*)["']?)((?:0x)?[0-9a-fA-F]{64}|(?:[a-z]{3,8}\s+){11,23}[a-z]{3,8}|[^\s"',]{8,})/gi;

/** Best-effort removal of common credentials. Returns a cleaned copy and what was found. */
export function redact(value) {
  const found = [];
  const clean = (text) => {
    let out = text;
    for (const [label, re] of SECRETS)
      out = out.replace(re, () => {
        found.push(label);
        return `[removed: ${label}]`;
      });
    return out.replace(NAMED, (whole, lead, secret) => {
      if (secret.startsWith("[removed")) return whole;
      found.push("named secret");
      return `${lead}[removed: named secret]`;
    });
  };
  const walk = (v) =>
    typeof v === "string"
      ? clean(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return { value: walk(value), found };
}
