/**
 * The computer player. It finds every move it could make (the classic anchor-and-extend search
 * over a DAWG), scores each one the same way the rules do, then picks one to suit its level.
 */
import { BINGO, CENTER, PREMIUMS, RACK, SIZE, VALUES, type Board, type Place, type Tile } from "./rules.ts";
import { edge, ends, lastEdge, letterOf, next, ROOT, type Dawg } from "./dawg.ts";

export type Level = "easy" | "medium" | "hard";
export type Candidate = { places: Place[]; score: number; leave: string[] };
export type Choice = { type: "play"; places: Place[] } | { type: "swap"; letters: string[] } | { type: "pass" };

/** Each level is a tea, from gentle to sharp. */
export const BOTS: Record<Level, { name: string; blurb: string }> = {
  easy: { name: "Chamomile", blurb: "Gentle. Plays short, everyday words." },
  medium: { name: "Rooibos", blurb: "Steady. Everyday words, scored with some care." },
  hard: { name: "Earl Grey", blurb: "Sharp. Knows every word and hunts for points." },
};

const ALL = (1 << 26) - 1;
const BLANK = 26;
const code = (t: Tile) => t.l.charCodeAt(0) - 65;
const valueOf = (t: Tile) => (t.b ? 0 : VALUES[t.l]);

export function findMoves(board: Board, rack: string[], d: Dawg): Candidate[] {
  const found = new Map<string, Candidate>();
  const counts = new Int8Array(27);
  for (const l of rack) counts[l === "?" ? BLANK : l.charCodeAt(0) - 65]++;
  const first = board.every((t) => !t);

  for (const across of [true, false]) {
    // In line coordinates, r is the line and c the position along it.
    const at = (r: number, c: number) => (across ? r * SIZE + c : c * SIZE + r);
    const tile = (r: number, c: number) => (r < 0 || c < 0 || r >= SIZE || c >= SIZE ? null : board[at(r, c)]);

    // Which letters fit in each empty square, given the tiles above and below it.
    const allowed = new Int32Array(SIZE * SIZE).fill(ALL);
    const crossSum = new Int32Array(SIZE * SIZE).fill(-1);
    const anchor = new Uint8Array(SIZE * SIZE);
    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++) {
        if (tile(r, c)) continue;
        const i = at(r, c);
        if (first) anchor[i] = i === CENTER ? 1 : 0;
        else anchor[i] = tile(r - 1, c) || tile(r + 1, c) || tile(r, c - 1) || tile(r, c + 1) ? 1 : 0;
        if (!tile(r - 1, c) && !tile(r + 1, c)) continue;
        let top = r;
        while (tile(top - 1, c)) top--;
        let bottom = r;
        while (tile(bottom + 1, c)) bottom++;
        let sum = 0;
        // Walk the letters above once, then try each letter in the gap and the letters below.
        let node = ROOT;
        for (let k = top; k < r && node; k++) {
          const e = edge(d, node, code(tile(k, c)!));
          sum += valueOf(tile(k, c)!);
          node = e ? next(d, e) : 0;
        }
        for (let k = r + 1; k <= bottom; k++) sum += valueOf(tile(k, c)!);
        let mask = 0;
        for (let e = node; node && e; e = lastEdge(d, e) ? 0 : e + 1) {
          let ok = ends(d, e), n = next(d, e);
          for (let k = r + 1; k <= bottom; k++) {
            const e2 = edge(d, n, code(tile(k, c)!));
            if (!e2) {
              ok = false;
              break;
            }
            ok = ends(d, e2);
            n = next(d, e2);
          }
          if (ok) mask |= 1 << letterOf(d, e);
        }
        allowed[i] = mask;
        crossSum[i] = sum;
      }

    const left: Place[] = [];
    const right: Place[] = [];

    const record = (r: number, anchorC: number) => {
      const places = [
        ...left.map((p, j) => ({ ...p, i: at(r, anchorC - left.length + j) })),
        ...right,
      ];
      const key = places.map((p) => `${p.i}${p.l}${p.b ? "*" : ""}`).sort().join();
      if (found.has(key)) return;
      const placed = new Map(places.map((p) => [p.i, p]));
      let c0 = anchorC - left.length;
      while (tile(r, c0 - 1)) c0--;
      let sum = 0, times = 1, extra = 0;
      for (let c = c0; c < SIZE; c++) {
        const i = at(r, c), p = placed.get(i), t = board[i];
        if (!p && !t) break;
        if (t) {
          sum += valueOf(t);
          continue;
        }
        let v = p!.b ? 0 : VALUES[p!.l], wm = 1;
        const prem = PREMIUMS[i];
        if (prem === "dl") v *= 2;
        else if (prem === "tl") v *= 3;
        else if (prem === "dw") wm = 2;
        else if (prem === "tw") wm = 3;
        sum += v;
        times *= wm;
        if (crossSum[i] >= 0) extra += (crossSum[i] + v) * wm;
      }
      const leave: string[] = [];
      for (let k = 0; k < 27; k++) for (let n = 0; n < counts[k]; n++) leave.push(k === BLANK ? "?" : String.fromCharCode(65 + k));
      found.set(key, { places, score: sum * times + extra + (places.length === RACK ? BINGO : 0), leave });
    };

    const extend = (r: number, c: number, node: number, prev: number, anchorC: number) => {
      const t = tile(r, c);
      if (t) {
        const e = edge(d, node, code(t));
        if (e) extend(r, c + 1, next(d, e), e, anchorC);
        return;
      }
      // The word can stop here if it ends on a real word and covers the anchor.
      if (c > anchorC && prev && ends(d, prev) && right.length) record(r, anchorC);
      if (c >= SIZE || !node) return;
      const i = at(r, c), mask = allowed[i];
      for (let e = node; e; e = lastEdge(d, e) ? 0 : e + 1) {
        const k = letterOf(d, e);
        if (!(mask & (1 << k))) continue;
        const l = String.fromCharCode(65 + k);
        if (counts[k]) {
          counts[k]--;
          right.push({ i, l });
          extend(r, c + 1, next(d, e), e, anchorC);
          right.pop();
          counts[k]++;
        }
        if (counts[BLANK]) {
          counts[BLANK]--;
          right.push({ i, l, b: 1 });
          extend(r, c + 1, next(d, e), e, anchorC);
          right.pop();
          counts[BLANK]++;
        }
      }
    };

    // Tiles before the anchor, made from the rack, on empty squares that touch nothing.
    const leftPart = (r: number, node: number, limit: number, anchorC: number) => {
      extend(r, anchorC, node, 0, anchorC);
      if (!limit || !node) return;
      for (let e = node; e; e = lastEdge(d, e) ? 0 : e + 1) {
        const k = letterOf(d, e), l = String.fromCharCode(65 + k);
        for (const blank of [false, true]) {
          const from = blank ? BLANK : k;
          if (!counts[from]) continue;
          counts[from]--;
          left.push(blank ? { i: -1, l, b: 1 } : { i: -1, l });
          leftPart(r, next(d, e), limit - 1, anchorC);
          left.pop();
          counts[from]++;
        }
      }
    };

    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++) {
        if (!anchor[at(r, c)]) continue;
        if (tile(r, c - 1)) {
          // Tiles already before the anchor: follow them, then extend.
          let c0 = c - 1;
          while (tile(r, c0 - 1)) c0--;
          let node = ROOT;
          for (let k = c0; k < c && node; k++) {
            const e = edge(d, node, code(tile(r, k)!));
            node = e ? next(d, e) : -1;
            if (node === -1) break;
          }
          if (node > 0) extend(r, c, node, 0, c);
        } else {
          let limit = 0;
          while (limit < RACK - 1 && c - limit - 1 >= 0 && !anchor[at(r, c - limit - 1)] && !tile(r, c - limit - 1)) limit++;
          leftPart(r, ROOT, limit, c);
        }
      }
  }
  return [...found.values()];
}

/** How much the tiles kept back are worth for next turn, roughly. */
function leaveValue(leave: string[]) {
  let v = 0;
  const vowels = leave.filter((l) => "AEIOU".includes(l)).length;
  v -= Math.max(0, Math.abs(vowels * 2 - leave.length) - 1) * 1.5;
  for (const l of leave) v += l === "?" ? 9 : l === "S" ? 4 : l === "Q" && !leave.includes("U") ? -7 : "JXZ".includes(l) ? -1 : 0;
  for (const l of new Set(leave)) v -= (leave.filter((x) => x === l).length - 1) * 2.5;
  return v;
}

/** Picks a move for the level. random(n) gives a whole number below n. */
export function choose(candidates: Candidate[], rack: string[], bag: number, level: Level, random: (n: number) => number): Choice {
  if (!candidates.length) {
    if (bag < RACK) return { type: "pass" };
    // Keep one good tile if there is one; swap the rest.
    const keep = rack.find((l) => l === "?" || l === "S");
    const letters = [...rack];
    if (keep) letters.splice(letters.indexOf(keep), 1);
    return { type: "swap", letters };
  }
  const byScore = [...candidates].sort((a, b) => b.score - a.score);
  let pick: Candidate;
  if (level === "hard") {
    pick = [...candidates].sort((a, b) => b.score + leaveValue(b.leave) - (a.score + leaveValue(a.leave)))[0];
  } else if (level === "medium") {
    const from = Math.floor(byScore.length * 0.03), to = Math.max(from + 1, Math.floor(byScore.length * 0.15));
    pick = byScore[from + random(to - from)];
  } else {
    // Short words, never its best, and it doesn't spend blanks.
    const gentle = byScore.filter((m) => m.places.length <= 4 && !m.places.some((p) => p.b));
    const pool = (gentle.length ? gentle : byScore).slice(Math.floor((gentle.length || byScore.length) * 0.3));
    pick = pool.length ? pool[random(pool.length)] : byScore[byScore.length - 1];
  }
  return { type: "play", places: pick.places.map(({ i, l, b }) => (b ? { i, l, b } : { i, l })) };
}
