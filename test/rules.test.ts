import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CENTER, COUNTS, evaluate, PREMIUMS, SIZE, type Board, type Place } from "../shared/rules.ts";
import { act, newGame, view, type State } from "../shared/game.ts";

const words = new Set(readFileSync(new URL("../data/words.txt", import.meta.url), "utf8").split("\n"));
const isWord = (w: string) => words.has(w);
const empty = (): Board => Array(SIZE * SIZE).fill(null);
const at = (r: number, c: number) => r * SIZE + c;
/** Letters laid out from (r, c) going across or down. */
const lay = (text: string, r: number, c: number, across = true): Place[] =>
  [...text].map((l, k) => ({ i: across ? at(r, c + k) : at(r + k, c), l }));
const put = (board: Board, places: Place[]) => places.forEach((p) => (board[p.i] = { l: p.l, ...(p.b ? { b: 1 as const } : {}) }));

let seed = 1;
const random = (n: number) => ((seed = (seed * 16807) % 2147483647) % n);

test("the bag holds 100 tiles and the layout is symmetric", () => {
  assert.equal(Object.values(COUNTS).reduce((a, b) => a + b), 100);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const r = Math.floor(i / SIZE), c = i % SIZE;
    assert.equal(PREMIUMS[i], PREMIUMS[at(c, r)]);
    assert.equal(PREMIUMS[i], PREMIUMS[at(SIZE - 1 - r, c)]);
  }
  const count = (p: string) => PREMIUMS.filter((x) => x === p).length;
  assert.deepEqual([count("tw"), count("dw"), count("tl"), count("dl")], [8, 13, 12, 24]);
});

test("the first word must cover the centre and be two letters", () => {
  assert.match((evaluate(empty(), lay("CAT", 0, 0), isWord) as { error: string }).error, /centre/);
  assert.match((evaluate(empty(), [{ i: CENTER, l: "A" }], isWord) as { error: string }).error, /two letters/);
  const r = evaluate(empty(), lay("CAT", 7, 6), isWord);
  // C3 + A1 + T1 = 5, doubled by the centre square.
  assert.deepEqual(r.ok && [r.score, r.words.map((w) => w.word)], [10, ["CAT"]]);
});

test("placement rules", () => {
  const board = empty();
  put(board, lay("CAT", 7, 6));
  const error = (places: Place[]) => (evaluate(board, places, isWord) as { error?: string }).error;
  assert.match(error([{ i: at(0, 0), l: "A" }, { i: at(1, 1), l: "B" }])!, /one line/);
  assert.match(error(lay("DOG", 0, 0))!, /join onto/);
  assert.match(error([{ i: at(8, 6), l: "A" }, { i: at(10, 6), l: "E" }])!, /gaps/);
  assert.match(error([{ i: at(7, 7), l: "A" }])!, /taken/);
  assert.match(error(lay("QX", 8, 6))!, /isn't in the word list|aren't in the word list/);
});

test("words through existing tiles, cross words and premiums", () => {
  const board = empty();
  put(board, lay("CAT", 7, 6));
  // One S under the A reads down: AS.
  const r = evaluate(board, [{ i: at(8, 7), l: "S" }], isWord);
  assert.ok(r.ok);
  assert.deepEqual(r.words.map((w) => w.word), ["AS"]);
  // Extending CAT to CATS scores the whole word without the centre bonus (already used).
  const cats = evaluate(board, [{ i: at(7, 9), l: "S" }], isWord);
  assert.ok(cats.ok && cats.score === 6 && cats.words[0].word === "CATS");
  // A blank scores nothing but still doubles on a premium word square.
  const blank = evaluate(empty(), [{ i: at(7, 6), l: "Q", b: 1 }, { i: CENTER, l: "I" }], isWord);
  assert.ok(blank.ok && blank.score === 2);
});

test("a seven-tile play earns the bonus", () => {
  const r = evaluate(empty(), lay("RETAINS", 7, 4), isWord);
  assert.ok(r.ok && r.bingo && r.score === 2 * 7 + 50);
});

test("British and local spellings are words", () => {
  for (const w of ["favourite", "colour", "realise", "braai", "qi", "za", "cat"]) assert.ok(isWord(w), w);
  for (const w of ["km", "cm", "xq", "ing"]) assert.ok(!isWord(w), w);
});

test("a whole game: turns, drawing, swapping and going out", () => {
  const s: State = newGame(["Ann", "Ben"], ["a", "b"], random);
  assert.equal(s.racks[0].length, 7);
  assert.equal(s.bag.length, 86);
  assert.match(act(s, 1, { type: "pass" }, isWord, random)!, /Ann's turn/);
  s.racks[0] = ["C", "A", "T", "E", "E", "E", "E"];
  assert.match(act(s, 0, { type: "play", places: lay("DOG", 7, 6) }, isWord, random)!, /don't have/);
  assert.equal(act(s, 0, { type: "play", places: lay("CAT", 7, 6) }, isWord, random), null);
  assert.deepEqual([s.scores[0], s.turn, s.racks[0].length, s.bag.length], [10, 1, 7, 83]);

  const before = [...s.racks[1]];
  assert.equal(act(s, 1, { type: "swap", letters: before.slice(0, 3) }, isWord, random), null);
  assert.equal(s.racks[1].length, 7);
  assert.equal(s.bag.length, 83);

  // Empty the bag and give Ann a rack she can play out with.
  s.bag = [];
  s.racks[0] = ["S"];
  s.racks[1] = ["Q", "Z"];
  assert.equal(act(s, 0, { type: "play", places: [{ i: at(7, 9), l: "S" }] }, isWord, random), null);
  assert.equal(s.over?.reason, "out");
  assert.equal(s.over?.winner, 0);
  assert.deepEqual(s.scores, [10 + 6 + 20, -20]);
  assert.deepEqual(s.tally, [1, 0]);

  const mine = view(s, 1);
  assert.ok(!("secrets" in mine) && !("racks" in mine) && mine.theirs === 0);

  assert.equal(act(s, 1, { type: "rematch" }, isWord, random), null);
  assert.deepEqual([s.round, s.turn, s.scores, s.tally, s.over], [2, 1, [0, 0], [1, 0], null]);
});

test("six scoreless turns end the game", () => {
  const s = newGame(["Ann", "Ben"], ["a", "b"], random);
  for (let k = 0; k < 6; k++) assert.equal(act(s, s.turn, { type: "pass" }, isWord, random), null);
  assert.equal(s.over?.reason, "stuck");
  assert.ok(s.scores[0] < 0 && s.scores[1] < 0);
});

test("resigning hands the game over", () => {
  const s = newGame(["Ann", "Ben"], ["a", "b"], random);
  act(s, 1, { type: "resign" }, isWord, random);
  assert.equal(s.over?.winner, 0);
});
