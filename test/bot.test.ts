import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDawg } from "../scripts/dawg.mjs";
import { has } from "../shared/dawg.ts";
import { choose, findMoves } from "../shared/bot.ts";
import { evaluate, SIZE, type Board } from "../shared/rules.ts";
import { act, newGame } from "../shared/game.ts";

const list = readFileSync(new URL("../data/words.txt", import.meta.url), "utf8").trim().split("\n");
const words = new Set(list);
const isWord = (w: string) => words.has(w);
const dawg = buildDawg(list);

let seed = 7;
const random = (n: number) => ((seed = (seed * 16807) % 2147483647) % n);

test("the packed list holds exactly the words", () => {
  for (const w of list) assert.ok(has(dawg, w), w);
  for (const w of ["", "a", "qx", "catz", "favourit", "zzz", "cats s"]) assert.ok(!has(dawg, w), w);
  assert.ok(dawg.length < 700_000, `size ${dawg.length}`);
});

/** Every move found must be legal, and score what the rules say it scores. */
function checkAll(board: Board, rack: string[]) {
  const started = performance.now();
  const moves = findMoves(board, rack, dawg);
  const ms = performance.now() - started;
  for (const m of moves) {
    const r = evaluate(board, m.places, isWord);
    assert.ok(r.ok, `${JSON.stringify(m.places)}: ${!r.ok && r.error}`);
    assert.equal(m.score, r.score, JSON.stringify(m.places));
  }
  return { moves, ms };
}

test("opening moves are all legal and scored right", () => {
  const { moves, ms } = checkAll(Array(SIZE * SIZE).fill(null), [..."RETAINS"]);
  assert.ok(moves.length > 100);
  const best = Math.max(...moves.map((m) => m.score));
  assert.ok(best >= 64, `best ${best}`);
  console.log(`  opening: ${moves.length} moves in ${ms.toFixed(1)} ms, best ${best}`);
});

test("a whole game of computer against computer, every move checked", () => {
  const s = newGame(["Hard", "Medium"], ["a", "b"], random);
  let slowest = 0, turns = 0;
  while (!s.over && turns < 80) {
    const seat = s.turn;
    const { moves, ms } = checkAll(s.board, s.racks[seat]);
    slowest = Math.max(slowest, ms);
    const pick = choose(moves, s.racks[seat], s.bag.length, seat ? "medium" : "hard", random);
    assert.equal(act(s, seat, pick, isWord, random), null, JSON.stringify(pick));
    turns++;
  }
  assert.ok(s.over, "game finished");
  console.log(`  ${turns} turns, final ${s.scores.join(" to ")}, slowest search ${slowest.toFixed(1)} ms`);
});

test("two blanks don't blow up the search", () => {
  const s = newGame(["a", "b"], ["a", "b"], random);
  for (let k = 0; k < 6; k++) {
    const moves = findMoves(s.board, s.racks[s.turn], dawg);
    act(s, s.turn, choose(moves, s.racks[s.turn], s.bag.length, "hard", random), isWord, random);
  }
  const { ms } = checkAll(s.board, ["?", "?", "E", "S", "T", "R", "A"]);
  console.log(`  two blanks mid-game: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 3000);
});

test("easy plays short words and no blanks when it can", () => {
  const moves = findMoves(Array(SIZE * SIZE).fill(null), [..."?ETAINS"], dawg);
  for (let k = 0; k < 20; k++) {
    const c = choose(moves, [..."?ETAINS"], 86, "easy", random);
    assert.equal(c.type, "play");
    if (c.type === "play") assert.ok(c.places.length <= 4 && !c.places.some((p) => p.b));
  }
});
