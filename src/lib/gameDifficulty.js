export const GAME_DIFFICULTIES = Object.freeze(["easy", "normal", "hard"]);
export const DEFAULT_GAME_DIFFICULTY = "easy";

/**
 * @param {unknown} value
 * @returns {"easy" | "normal" | "hard"}
 */
export function normalizeGameDifficulty(value) {
  if (value === "normal" || value === "hard") return value;
  return DEFAULT_GAME_DIFFICULTY;
}

export const MINIGAME_DIFFICULTY = Object.freeze({
  easy: Object.freeze({
    simon: Object.freeze({ patternLengths: Object.freeze([3, 4, 5, 5]), strikes: 3, time: 78 }),
    virus: Object.freeze({ targetScore: 18, maxBreaches: 5, time: 72, spawnDelayScale: 1.12 }),
    sum: Object.freeze({ roundPattern: Object.freeze([2, 2, 2, 2, 2]) }),
    powerGrid: Object.freeze({ targetPadding: 3, maxExcess: 7, maxCircuitDelta: 6, stability: 5, time: 110 }),
    wiretap: Object.freeze({
      rounds: 1,
      holdSeconds: 2,
      toleranceBonus: 3,
      minimumQualityAdjustment: -6,
      driftEveryTicks: 0,
      driftStep: 0,
      jamPeriodTicks: 0,
      jamDurationTicks: 0,
      revealPeriodTicks: 1,
      revealDurationTicks: 1,
    }),
    password: Object.freeze({ length: 4, maxAttempts: 9, time: 90 }),
    mining: Object.freeze({
      locksPerModule: 3,
      time: 80,
      targetWidths: Object.freeze([24, 20, 18]),
      speedScale: 0.9,
      missHeat: 20,
    }),
    deleteEvidence: Object.freeze({
      rounds: 5,
      time: 65,
      maxMistakes: 4,
      revealTime: 2200,
      evidenceCount: 3,
      replayPenalty: 1.5,
      mistakePenalty: 2.5,
    }),
    packetRouting: Object.freeze({ gridSize: 5, minimumPathLength: 10, time: 140 }),
    accessLog: Object.freeze({ goal: 9, maxStrikes: 4, time: 65, correctPerRule: 3 }),
  }),
  normal: Object.freeze({
    simon: Object.freeze({ patternLengths: Object.freeze([3, 4, 5, 6, 6]), strikes: 3, time: 72 }),
    virus: Object.freeze({ targetScore: 22, maxBreaches: 4, time: 65, spawnDelayScale: 1 }),
    sum: Object.freeze({ roundPattern: Object.freeze([2, 2, 3, 3, 3]) }),
    powerGrid: Object.freeze({ targetPadding: 1, maxExcess: 5, maxCircuitDelta: 4, stability: 7, time: 100 }),
    wiretap: Object.freeze({
      rounds: 2,
      holdSeconds: 4,
      toleranceBonus: 1,
      minimumQualityAdjustment: -2,
      driftEveryTicks: 12,
      driftStep: 0.75,
      jamPeriodTicks: 0,
      jamDurationTicks: 0,
      revealPeriodTicks: 20,
      revealDurationTicks: 12,
    }),
    password: Object.freeze({ length: 5, maxAttempts: 8, time: 85 }),
    mining: Object.freeze({
      locksPerModule: 4,
      time: 70,
      targetWidths: Object.freeze([20, 16, 14]),
      speedScale: 1,
      missHeat: 24,
    }),
    deleteEvidence: Object.freeze({
      rounds: 6,
      time: 60,
      maxMistakes: 3,
      revealTime: 1800,
      evidenceCount: 4,
      replayPenalty: 2,
      mistakePenalty: 3.5,
    }),
    packetRouting: Object.freeze({ gridSize: 6, minimumPathLength: 15, time: 120 }),
    accessLog: Object.freeze({ goal: 12, maxStrikes: 3, time: 60, correctPerRule: 4 }),
  }),
  hard: Object.freeze({
    simon: Object.freeze({ patternLengths: Object.freeze([4, 5, 6, 7, 8, 8]), strikes: 2, time: 68 }),
    virus: Object.freeze({ targetScore: 26, maxBreaches: 3, time: 60, spawnDelayScale: 0.84 }),
    sum: Object.freeze({ roundPattern: Object.freeze([2, 3, 3, 3, 3, 3]) }),
    powerGrid: Object.freeze({ targetPadding: 0, maxExcess: 4, maxCircuitDelta: 3, stability: 8, time: 90 }),
    wiretap: Object.freeze({
      rounds: 3,
      holdSeconds: 5,
      toleranceBonus: 0,
      minimumQualityAdjustment: 0,
      driftEveryTicks: 8,
      driftStep: 1,
      jamPeriodTicks: 50,
      jamDurationTicks: 6,
      revealPeriodTicks: 24,
      revealDurationTicks: 8,
    }),
    password: Object.freeze({ length: 6, maxAttempts: 7, time: 80 }),
    mining: Object.freeze({
      locksPerModule: 5,
      time: 60,
      targetWidths: Object.freeze([18, 14, 12]),
      speedScale: 1.12,
      missHeat: 28,
    }),
    deleteEvidence: Object.freeze({
      rounds: 7,
      time: 55,
      maxMistakes: 2,
      revealTime: 1500,
      evidenceCount: 5,
      replayPenalty: 3,
      mistakePenalty: 4,
    }),
    packetRouting: Object.freeze({ gridSize: 7, minimumPathLength: 20, time: 105 }),
    accessLog: Object.freeze({ goal: 15, maxStrikes: 2, time: 55, correctPerRule: 5 }),
  }),
});

/** @param {unknown} value */
export function getMinigameDifficulty(value) {
  return MINIGAME_DIFFICULTY[normalizeGameDifficulty(value)];
}
