// Search runs on the reader's machine, over decrypted entries: the relay never learns what was looked up.
const words = (text) =>
  (
    text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).map((w) => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, "") : w));
export const tokens = (text) => Math.ceil(text.length / 4);

/** BM25 with a slight preference for recent entries, cut to a token budget. */
export function search(entries, query, { limit = 8, maxTokens = 800 } = {}) {
  const terms = [...new Set(words(query))];
  const docs = entries.map((e) => words(`${e.type} ${(e.tags ?? []).join(" ")} ${e.text}`));
  const mean = docs.reduce((n, d) => n + d.length, 0) / (docs.length || 1);
  const idf = new Map(
    terms.map((t) => {
      const n = docs.filter((d) => d.includes(t)).length;
      return [t, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))];
    }),
  );
  const ranked = docs
    .map((d, i) => {
      let score = 0;
      for (const t of terms) {
        const tf = d.filter((w) => w === t).length;
        if (tf) score += (idf.get(t) * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.length) / mean));
      }
      return { entry: entries[i], score: score * (1 + (0.15 * (i + 1)) / docs.length) };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const out = [];
  let used = 0;
  for (const { entry, score } of ranked) {
    const cost = tokens(entry.text) + 8;
    if (out.length === limit) break;
    if (used + cost > maxTokens) continue;
    used += cost;
    out.push({ ...entry, score });
  }
  return out;
}
