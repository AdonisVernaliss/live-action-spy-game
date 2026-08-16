import assert from "node:assert/strict";
import test from "node:test";
import {
  driftWiretapTarget,
  getWiretapStation,
  isWiretapJammed,
  isWiretapLocked,
  isWiretapTargetVisible,
  shouldDriftWiretapTarget,
  wiretapSignalQuality,
} from "../src/lib/minigames/wiretapLogic.js";
import { getMinigameDifficulty } from "../src/lib/gameDifficulty.js";

test("wiretap station is derived only from known physical tags", () => {
  assert.equal(getWiretapStation("wiretap1"), 1);
  assert.equal(getWiretapStation("wiretap2"), 2);
  assert.equal(getWiretapStation("wiretap3"), 3);
  assert.equal(getWiretapStation("wiretap"), 1);
  assert.equal(getWiretapStation("wiretap9"), 1);
});

test("signal quality and lock require both radar axes to be aligned", () => {
  assert.equal(wiretapSignalQuality([50, 50], [50, 50]), 100);
  assert.ok(
    wiretapSignalQuality([55, 50], [50, 50]) >
      wiretapSignalQuality([70, 50], [50, 50])
  );
  assert.equal(isWiretapLocked([53, 52], [50, 50], 1), true);
  assert.equal(isWiretapLocked([54, 54], [50, 50], 2), false);
  assert.equal(isWiretapLocked([50, 50], [50, 50], 3, true), false);
  assert.equal(isWiretapLocked([54.5, 50], [50, 50], 1), false);
  assert.equal(isWiretapLocked([54.5, 50], [50, 50], 1, false, { toleranceBonus: 1.5, minimumQualityAdjustment: -2 }), true);
});

test("all three wiretap points use the same mechanics at each difficulty", () => {
  for (const difficulty of ["easy", "normal", "hard"]) {
    const settings = getMinigameDifficulty(difficulty).wiretap;
    for (const tick of [5, 12, 48, 60]) {
      const states = [1, 2, 3].map((station) => ({
        jammed: isWiretapJammed(station, tick, settings),
        visible: isWiretapTargetVisible(station, tick, settings),
        drifts: shouldDriftWiretapTarget(station, tick, settings),
        moved: driftWiretapTarget([40, 60], station, () => 1, settings),
      }));
      assert.deepEqual(states[1], states[0]);
      assert.deepEqual(states[2], states[0]);
    }
  }
});

test("easy wiretap has no interference and tolerates ordinary finger input", () => {
  const easy = getMinigameDifficulty("easy").wiretap;
  for (const tick of [0, 7, 48, 100]) {
    assert.equal(isWiretapJammed(3, tick, easy), false);
    assert.equal(shouldDriftWiretapTarget(3, tick, easy), false);
    assert.equal(isWiretapTargetVisible(3, tick, easy), true);
  }
  assert.equal(isWiretapLocked([55, 55], [50, 50], 3, false, easy), true);
});
