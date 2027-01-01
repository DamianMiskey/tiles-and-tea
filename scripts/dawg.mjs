/**
 * Packs a word list into a DAWG (a trie with shared endings), the format shared/dawg.ts reads.
 * Each 32-bit edge is: letter 0–25 (bits 0–4), word ends here (bit 5), last edge of its node
 * (bit 6), and where the next node's edges start (bits 7–31; 0 = no more letters). The root's
 * edges start at index 1.
 */
export function buildDawg(words) {
  const root = { end: false, next: new Map() };
  for (const word of words) {
    let node = root;
    for (const ch of word) {
      const k = ch.charCodeAt(0) - 97;
      if (k < 0 || k > 25) throw new Error(`Bad word: ${word}`);
      if (!node.next.has(k)) node.next.set(k, { end: false, next: new Map() });
      node = node.next.get(k);
    }
    node.end = true;
  }

  // Merge nodes that have the same ending, bottom up.
  const unique = new Map();
  const canonical = (node) => {
    for (const [k, child] of node.next) node.next.set(k, canonical(child));
    const key = `${node.end ? 1 : 0}${[...node.next].sort((a, b) => a[0] - b[0]).map(([k, c]) => `${k}:${c.id}`).join(",")}`;
    let found = unique.get(key);
    if (!found) {
      found = node;
      node.id = unique.size;
      unique.set(key, node);
    }
    return found;
  };
  canonical(root);

  // Lay out every node's edges, root first, then write them with their pointers.
  const start = new Map();
  let size = 1;
  const order = [root, ...[...unique.values()].filter((n) => n !== root)];
  for (const node of order) {
    if (!node.next.size) continue;
    start.set(node, size);
    size += node.next.size;
  }
  const out = new Uint32Array(size);
  for (const node of order) {
    if (!node.next.size) continue;
    const edges = [...node.next].sort((a, b) => a[0] - b[0]);
    edges.forEach(([k, child], j) => {
      const ptr = start.get(child) ?? 0;
      out[start.get(node) + j] = ((ptr << 7) | (j === edges.length - 1 ? 64 : 0) | (child.end ? 32 : 0) | k) >>> 0;
    });
  }
  return out;
}
