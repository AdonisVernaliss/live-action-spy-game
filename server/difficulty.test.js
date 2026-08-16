import assert from "node:assert/strict";
import test from "node:test";
import {
  GAME_DIFFICULTY_SETTINGS,
  normalizeGameDifficulty as normalizeServerDifficulty,
} from "./consts.js";
import * as serverConstants from "./consts.js";
import {
  getMinigameDifficulty,
  normalizeGameDifficulty as normalizeClientDifficulty,
} from "../src/lib/gameDifficulty.js";

test("easy is the safe default for missing or invalid difficulty", () => {
  for (const value of [undefined, null, "", "expert"]) {
    assert.equal(normalizeServerDifficulty(value), "easy");
    assert.equal(normalizeClientDifficulty(value), "easy");
  }
});

test("all ten minigames have progressively tighter difficulty profiles", () => {
  const easy = getMinigameDifficulty("easy");
  const normal = getMinigameDifficulty("normal");
  const hard = getMinigameDifficulty("hard");
  const expectedGames = [
    "accessLog",
    "deleteEvidence",
    "mining",
    "packetRouting",
    "password",
    "powerGrid",
    "simon",
    "sum",
    "virus",
    "wiretap",
  ];

  for (const profile of [easy, normal, hard]) {
    assert.deepEqual(Object.keys(profile).sort(), expectedGames);
  }

  assert.deepEqual(easy.simon.patternLengths, [3, 4, 5, 5]);
  assert.deepEqual(normal.simon.patternLengths, [3, 4, 5, 6, 6]);
  assert.deepEqual(hard.simon.patternLengths, [4, 5, 6, 7, 8, 8]);
  assert.ok(easy.virus.targetScore < normal.virus.targetScore);
  assert.ok(normal.virus.targetScore < hard.virus.targetScore);
  assert.ok(easy.sum.roundPattern.filter((count) => count === 2).length > normal.sum.roundPattern.filter((count) => count === 2).length);
  assert.ok(normal.sum.roundPattern.filter((count) => count === 2).length > hard.sum.roundPattern.filter((count) => count === 2).length);
  assert.ok(easy.powerGrid.maxExcess > normal.powerGrid.maxExcess);
  assert.ok(normal.powerGrid.maxExcess > hard.powerGrid.maxExcess);
  assert.ok(easy.wiretap.holdSeconds < normal.wiretap.holdSeconds);
  assert.ok(normal.wiretap.holdSeconds < hard.wiretap.holdSeconds);
  assert.ok(easy.password.length < normal.password.length);
  assert.ok(normal.password.length < hard.password.length);
  assert.ok(easy.mining.locksPerModule < normal.mining.locksPerModule);
  assert.ok(normal.mining.locksPerModule < hard.mining.locksPerModule);
  assert.ok(easy.deleteEvidence.evidenceCount < normal.deleteEvidence.evidenceCount);
  assert.ok(normal.deleteEvidence.evidenceCount < hard.deleteEvidence.evidenceCount);
  assert.ok(easy.packetRouting.gridSize < normal.packetRouting.gridSize);
  assert.ok(normal.packetRouting.gridSize < hard.packetRouting.gridSize);
  assert.ok(easy.accessLog.goal < normal.accessLog.goal);
  assert.ok(normal.accessLog.goal < hard.accessLog.goal);
});

test("hard mode increases pressure without changing the easy baseline", () => {
  assert.equal(GAME_DIFFICULTY_SETTINGS.easy.killCooldown, 55);
  assert.ok(
    GAME_DIFFICULTY_SETTINGS.hard.killCooldown <
      GAME_DIFFICULTY_SETTINGS.easy.killCooldown
  );
  assert.ok(
    GAME_DIFFICULTY_SETTINGS.hard.virusPenalty >
      GAME_DIFFICULTY_SETTINGS.easy.virusPenalty
  );
});

test("QR is the safe default and every scan mode allows only its configured inputs", () => {
  const normalizeScanMode = serverConstants.normalizeScanMode;
  const scanModeAllows = serverConstants.scanModeAllows;

  assert.equal(typeof normalizeScanMode, "function");
  assert.equal(typeof scanModeAllows, "function");

  for (const value of [undefined, null, "", "camera", "both"]) {
    assert.equal(normalizeScanMode(value), "qr");
  }

  assert.equal(normalizeScanMode("nfc"), "nfc");
  assert.equal(normalizeScanMode("hybrid"), "hybrid");
  assert.equal(scanModeAllows("qr", "qr"), true);
  assert.equal(scanModeAllows("qr", "nfc"), false);
  assert.equal(scanModeAllows("nfc", "qr"), false);
  assert.equal(scanModeAllows("nfc", "nfc"), true);
  assert.equal(scanModeAllows("hybrid", "qr"), true);
  assert.equal(scanModeAllows("hybrid", "nfc"), true);
});
