/**
 * Reads a word list packed by scripts/dawg.mjs. Letters are 0–25. A "node" is the index where its
 * edges start (0 means no more letters), and each edge says whether a word ends on it.
 */
export type Dawg = Uint32Array;
export const ROOT = 1;

/** The edge for letter k out of node, or 0. */
export function edge(d: Dawg, node: number, k: number): number {
  if (!node) return 0;
  for (let i = node; ; i++) {
    const e = d[i];
    if ((e & 31) === k) return i;
    if (e & 64) return 0;
  }
}

export const next = (d: Dawg, e: number) => d[e] >>> 7;
export const ends = (d: Dawg, e: number) => (d[e] & 32) !== 0;
export const letterOf = (d: Dawg, e: number) => d[e] & 31;
export const lastEdge = (d: Dawg, e: number) => (d[e] & 64) !== 0;

/** Is this lower-case word in the list? */
export function has(d: Dawg, word: string): boolean {
  let node = ROOT, e = 0;
  for (let i = 0; i < word.length; i++) {
    e = edge(d, node, word.charCodeAt(i) - 97);
    if (!e) return false;
    node = next(d, e);
  }
  return e > 0 && ends(d, e);
}
