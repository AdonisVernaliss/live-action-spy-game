import assert from "node:assert/strict";
import test from "node:test";
import {
  SUM_ROUND_PATTERN,
  getSumRoundPattern,
} from "../src/lib/minigames/sumLogic.js";

test("sum to one hundred stops after pairs and triples", () => {
  assert.deepEqual(SUM_ROUND_PATTERN, [2, 2, 2, 3, 3]);
  assert.deepEqual(getSumRoundPattern("normal"), [2, 2, 3, 3, 3]);
  assert.deepEqual(getSumRoundPattern("hard"), [2, 3, 3, 3, 3, 3]);
  for (const mode of ["easy", "normal", "hard"]) {
    assert.equal(getSumRoundPattern(mode).some((count) => count > 3), false);
  }
});
