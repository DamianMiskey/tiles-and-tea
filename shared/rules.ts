/**
 * The rules of the board, shared by the server (which enforces them) and the page (which previews
 * a move before it's sent). Squares are numbered 0–224, row by row.
 */
export const SIZE = 15;
export const CENTER = 7 * SIZE + 7;
export const RACK = 7;
export const BINGO = 50;

export const VALUES: Record<string, number> = {
  A: 1, B: 3, C: 3, D: 2, E: 1, F: 4, G: 2, H: 4, I: 1, J: 8, K: 5, L: 1, M: 3,
  N: 1, O: 1, P: 3, Q: 10, R: 1, S: 1, T: 1, U: 1, V: 4, W: 4, X: 8, Y: 4, Z: 10, "?": 0,
};

/** How many of each tile are in a new bag. "?" is a blank. 100 in all. */
export const COUNTS: Record<string, number> = {
  A: 9, B: 2, C: 2, D: 4, E: 12, F: 2, G: 3, H: 2, I: 9, J: 1, K: 1, L: 4, M: 2,
  N: 6, O: 8, P: 2, Q: 1, R: 6, S: 4, T: 6, U: 4, V: 2, W: 2, X: 1, Y: 2, Z: 1, "?": 2,
};

export type Premium = "" | "dl" | "tl" | "dw" | "tw";
/** A tile on the board. b is set when it was played with a blank, so it scores nothing. */
export type Tile = { l: string; b?: 1 };
export type Board = (Tile | null)[];
/** A tile being played: square, letter, and whether it's a blank standing in for that letter. */
export type Place = { i: number; l: string; b?: 1 };
export type Word = { word: string; score: number; cells: number[] };
export type Result = { ok: true; words: Word[]; score: number; bingo: boolean } | { ok: false; error: string; words?: Word[] };

/** Our own layout, drawn for one eighth of the board and mirrored into the rest. */
export const PREMIUMS: Premium[] = (() => {
  const grid: Premium[] = Array(SIZE * SIZE).fill("");
  const eighth: [Premium, number, number][] = [
    ["tw", 0, 4],
    ["dw", 1, 1], ["dw", 3, 3], ["dw", 1, 7],
    ["tl", 2, 5], ["tl", 6, 6],
    ["dl", 0, 0], ["dl", 2, 2], ["dl", 3, 7], ["dl", 4, 5], ["dl", 5, 5],
  ];
  for (const [p, r, c] of eighth)
    for (const [a, b] of [[r, c], [c, r]])
      for (const row of [a, SIZE - 1 - a]) for (const col of [b, SIZE - 1 - b]) grid[row * SIZE + col] = p;
  grid[CENTER] = "dw";
  return grid;
})();

export const fullBag = () => Object.entries(COUNTS).flatMap(([l, n]) => Array<string>(n).fill(l));
export const rackValue = (rack: string[]) => rack.reduce((sum, l) => sum + VALUES[l], 0);

const fail = (error: string, words?: Word[]): Result => ({ ok: false, error, words });

/**
 * Checks a move and scores it. Without isWord it checks only the placement, which lets the page
 * preview a score before the word list has loaded.
 */
export function evaluate(board: Board, places: Place[], isWord?: (word: string) => boolean): Result {
  if (!places.length) return fail("Put some tiles on the board first.");
  if (places.length > RACK) return fail("That's more tiles than a rack holds.");
  const placed = new Map<number, Tile>();
  for (const p of places) {
    if (!Number.isInteger(p.i) || p.i < 0 || p.i >= SIZE * SIZE) return fail("That square isn't on the board.");
    if (board[p.i] || placed.has(p.i)) return fail("That square is already taken.");
    if (typeof p.l !== "string" || !/^[A-Z]$/.test(p.l)) return fail("Every tile needs a letter.");
    placed.set(p.i, p.b ? { l: p.l, b: 1 } : { l: p.l });
  }
  const at = (r: number, c: number) =>
    r < 0 || c < 0 || r >= SIZE || c >= SIZE ? null : (placed.get(r * SIZE + c) ?? board[r * SIZE + c]);

  const rows = new Set(places.map((p) => Math.floor(p.i / SIZE)));
  const cols = new Set(places.map((p) => p.i % SIZE));
  if (rows.size > 1 && cols.size > 1) return fail("Tiles must go in one line, across or down.");
  const r0 = Math.floor(places[0].i / SIZE), c0 = places[0].i % SIZE;
  // A single tile reads across if it touches something across, otherwise down.
  const across = places.length > 1 ? rows.size === 1 : !!(at(r0, c0 - 1) || at(r0, c0 + 1) || !(at(r0 - 1, c0) || at(r0 + 1, c0)));

  const line = places.map((p) => (across ? p.i % SIZE : Math.floor(p.i / SIZE)));
  for (let k = Math.min(...line); k <= Math.max(...line); k++)
    if (!(across ? at(r0, k) : at(k, c0))) return fail("Leave no gaps between your tiles.");

  const read = (r: number, c: number, dr: number, dc: number): Word | null => {
    while (at(r - dr, c - dc)) (r -= dr), (c -= dc);
    const cells: number[] = [];
    for (; at(r, c); r += dr, c += dc) cells.push(r * SIZE + c);
    if (cells.length < 2) return null;
    let sum = 0, times = 1;
    for (const i of cells) {
      const tile = placed.get(i) ?? board[i]!;
      let value = tile.b ? 0 : VALUES[tile.l];
      // Premium squares count only for the tiles played on them this turn.
      if (placed.has(i)) {
        const p = PREMIUMS[i];
        if (p === "dl") value *= 2;
        else if (p === "tl") value *= 3;
        else if (p === "dw") times *= 2;
        else if (p === "tw") times *= 3;
      }
      sum += value;
    }
    return { word: cells.map((i) => (placed.get(i) ?? board[i])!.l).join(""), score: sum * times, cells };
  };

  const [dr, dc] = across ? [0, 1] : [1, 0];
  const words: Word[] = [];
  const main = read(r0, c0, dr, dc);
  if (main) words.push(main);
  for (const p of places) {
    const cross = read(Math.floor(p.i / SIZE), p.i % SIZE, dc, dr);
    if (cross) words.push(cross);
  }

  if (board.every((t) => !t)) {
    if (!placed.has(CENTER)) return fail("The first word must cover the centre square.");
    if (places.length < 2) return fail("The first word needs at least two letters.");
  } else if (!words.some((w) => w.cells.some((i) => board[i]))) {
    return fail("Your word must join onto tiles already on the board.");
  }
  if (!words.length) return fail("Make a word of at least two letters.");

  const bad = isWord ? words.filter((w) => !isWord(w.word.toLowerCase())) : [];
  if (bad.length) {
    const list = bad.map((w) => w.word).join(", ");
    return fail(`${list} ${bad.length > 1 ? "aren't" : "isn't"} in the word list.`, words);
  }
  const bingo = places.length === RACK;
  return { ok: true, words, score: words.reduce((s, w) => s + w.score, 0) + (bingo ? BINGO : 0), bingo };
}
