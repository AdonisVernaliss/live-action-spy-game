import assert from "node:assert/strict";
import test from "node:test";
import {
  SUM_ROUND_PATTERN,
  getSumRoundPattern,
} from "../src/lib/minigames/sumLogic.js";

test("easy sum to one hundred uses pairs in every round", () => {
  assert.deepEqual(SUM_ROUND_PATTERN, [2, 2, 2, 2, 2]);
  assert.deepEqual(getSumRoundPattern("easy"), [2, 2, 2, 2, 2]);
});

test("normal and hard sum rounds stop after triples", () => {
  assert.deepEqual(getSumRoundPattern("normal"), [2, 2, 3, 3, 3]);
  assert.deepEqual(getSumRoundPattern("hard"), [2, 3, 3, 3, 3, 3]);
  for (const mode of ["easy", "normal", "hard"]) {
    assert.equal(getSumRoundPattern(mode).some((count) => count > 3), false);
  }
});
