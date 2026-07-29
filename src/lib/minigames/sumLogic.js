import { getMinigameDifficulty } from "../gameDifficulty.js";

export const SUM_ROUND_PATTERNS = Object.freeze({
  easy: getMinigameDifficulty("easy").sum.roundPattern,
  normal: getMinigameDifficulty("normal").sum.roundPattern,
  hard: getMinigameDifficulty("hard").sum.roundPattern,
});

export const SUM_ROUND_PATTERN = SUM_ROUND_PATTERNS.easy;

/** @param {unknown} difficulty */
export function getSumRoundPattern(difficulty) {
  return getMinigameDifficulty(difficulty).sum.roundPattern;
}
