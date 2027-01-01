/**
 * A two-player game as plain data, with the actions that change it. The server keeps one of these
 * per game; each player only ever sees their own View of it.
 */
import { evaluate, fullBag, RACK, rackValue, SIZE, type Board, type Place } from "./rules.ts";
import type { Level } from "./bot.ts";

export type Seat = 0 | 1;
export type Pair<T> = [T, T];

export type Move =
  | { p: Seat; kind: "play"; words: string[]; score: number; cells: number[]; at: number }
  | { p: Seat; kind: "swap"; n: number; at: number }
  | { p: Seat; kind: "pass" | "resign"; at: number };

/** How a game ended. left is what each player still held, already taken off (or added to) scores. */
export type Over = { winner: Seat | null; reason: "out" | "stuck" | "resign"; left: Pair<string[]> };

export type State = {
  v: number;
  names: Pair<string>;
  secrets: Pair<string>;
  racks: Pair<string[]>;
  scores: Pair<number>;
  board: Board;
  bag: string[];
  turn: Seat;
  first: Seat;
  moves: Move[];
  /** Turns in a row without points. Six ends the game. */
  scoreless: number;
  over: Over | null;
  /** Games won by each player across rematches. */
  tally: Pair<number>;
  round: number;
  /** Set when one seat is the computer. */
  bot?: { seat: Seat; level: Level };
};

export type View = Omit<State, "secrets" | "racks" | "bag"> & { seat: Seat; rack: string[]; theirs: number; bag: number };

export type Action =
  | { type: "play"; places: Place[] }
  | { type: "swap"; letters: string[] }
  | { type: "pass" | "resign" | "rematch" };

/** Random whole number below n. The server passes a crypto-backed one; tests pass a seeded one. */
export type Random = (n: number) => number;

export const SCORELESS_LIMIT = 6;
const other = (seat: Seat): Seat => (seat ? 0 : 1);

function shuffle(tiles: string[], random: Random) {
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  return tiles;
}

function fill(s: State, seat: Seat) {
  while (s.racks[seat].length < RACK && s.bag.length) s.racks[seat].push(s.bag.pop()!);
}

export function newGame(names: Pair<string>, secrets: Pair<string>, random: Random, first: Seat = 0, tally: Pair<number> = [0, 0], round = 1): State {
  const s: State = {
    v: 1, names, secrets, racks: [[], []], scores: [0, 0],
    board: Array(SIZE * SIZE).fill(null), bag: shuffle(fullBag(), random),
    turn: first, first, moves: [], scoreless: 0, over: null, tally, round,
  };
  fill(s, 0);
  fill(s, 1);
  return s;
}

function finish(s: State, reason: Over["reason"], by: Seat) {
  const left: Pair<string[]> = [[...s.racks[0]], [...s.racks[1]]];
  if (reason === "out") {
    // Going out earns whatever the other player is left holding.
    const value = rackValue(left[other(by)]);
    s.scores[by] += value;
    s.scores[other(by)] -= value;
  } else if (reason === "stuck") {
    s.scores[0] -= rackValue(left[0]);
    s.scores[1] -= rackValue(left[1]);
  }
  const winner = reason === "resign" ? other(by) : s.scores[0] === s.scores[1] ? null : s.scores[0] > s.scores[1] ? 0 : 1;
  if (winner !== null) s.tally[winner]++;
  s.over = { winner, reason, left };
}

function endTurn(s: State, seat: Seat, scored: boolean) {
  s.scoreless = scored ? 0 : s.scoreless + 1;
  if (!s.racks[seat].length && !s.bag.length) finish(s, "out", seat);
  else if (s.scoreless >= SCORELESS_LIMIT) finish(s, "stuck", seat);
  else s.turn = other(seat);
}

/** Applies an action, or returns why it can't be done. Changes s only when it succeeds. */
export function act(s: State, seat: Seat, action: Action, isWord: (word: string) => boolean, random: Random): string | null {
  if (action.type === "rematch") {
    if (!s.over) return "This game isn't over yet.";
    Object.assign(s, newGame(s.names, s.secrets, random, other(s.first), s.tally, s.round + 1), { v: s.v + 1 });
    return null;
  }
  if (s.over) return "This game has finished.";
  if (action.type === "resign") {
    s.moves.push({ p: seat, kind: "resign", at: Date.now() });
    finish(s, "resign", seat);
    s.v++;
    return null;
  }
  if (s.turn !== seat) return `It's ${s.names[s.turn]}'s turn.`;
  const rack = [...s.racks[seat]];
  const take = (letter: string) => {
    const k = rack.indexOf(letter);
    if (k < 0) return false;
    rack.splice(k, 1);
    return true;
  };

  if (action.type === "play") {
    const places = Array.isArray(action.places) ? action.places : [];
    if (!places.every((p) => p && take(p.b ? "?" : p.l))) return "You don't have those tiles.";
    const result = evaluate(s.board, places, isWord);
    if (!result.ok) return result.error;
    for (const p of places) s.board[p.i] = p.b ? { l: p.l, b: 1 } : { l: p.l };
    s.racks[seat] = rack;
    fill(s, seat);
    s.scores[seat] += result.score;
    s.moves.push({ p: seat, kind: "play", words: result.words.map((w) => w.word), score: result.score, cells: places.map((p) => p.i), at: Date.now() });
    endTurn(s, seat, result.score > 0);
  } else if (action.type === "swap") {
    const letters = Array.isArray(action.letters) ? action.letters : [];
    if (!letters.length) return "Pick at least one tile to swap.";
    if (s.bag.length < RACK) return `Only ${s.bag.length} tiles are left in the bag, so you can't swap now.`;
    if (!letters.every((l) => typeof l === "string" && take(l))) return "You don't have those tiles.";
    // Draw new tiles first, then put the old ones back, so you can't draw the same ones again.
    s.racks[seat] = rack;
    fill(s, seat);
    s.bag.push(...letters);
    shuffle(s.bag, random);
    s.moves.push({ p: seat, kind: "swap", n: letters.length, at: Date.now() });
    endTurn(s, seat, false);
  } else if (action.type === "pass") {
    s.moves.push({ p: seat, kind: "pass", at: Date.now() });
    endTurn(s, seat, false);
  } else {
    return "Unknown move.";
  }
  s.v++;
  return null;
}

export function view(s: State, seat: Seat): View {
  const { secrets: _secrets, racks, bag, ...rest } = s;
  return { ...rest, seat, rack: racks[seat], theirs: racks[other(seat)].length, bag: bag.length };
}
