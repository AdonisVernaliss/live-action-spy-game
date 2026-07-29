export const POWER_GRID_PHASES = Object.freeze([
  Object.freeze({ demands: Object.freeze([18, 24, 16, 20]), target: Object.freeze([84, 88]) }),
  Object.freeze({ demands: Object.freeze([24, 16, 22, 18]), target: Object.freeze([88, 92]) }),
  Object.freeze({ demands: Object.freeze([20, 25, 18, 22]), target: Object.freeze([93, 97]) }),
  Object.freeze({ demands: Object.freeze([23, 19, 24, 17]), target: Object.freeze([91, 95]) }),
]);

export const POWER_GRID_DEFAULT_LIMITS = Object.freeze({
  targetPadding: 3,
  maxExcess: 7,
  maxCircuitDelta: 6,
});

/**
 * @param {number[]} allocation
 * @param {{ demands: readonly number[], target: readonly number[] }} phase
 * @param {{ targetPadding?: number, maxExcess: number, maxCircuitDelta: number }} [limits]
 */
export function getPowerGridState(
  allocation,
  phase,
  limits = POWER_GRID_DEFAULT_LIMITS
) {
  const values = allocation.map(Number);
  const total = values.reduce((sum, value) => sum + value, 0);
  const sectorsOk = values.map(
    (value, index) =>
      value >= phase.demands[index] &&
      value <= phase.demands[index] + limits.maxExcess
  );
  const circuitA = values[0] + values[1];
  const circuitB = values[2] + values[3];
  const circuitDelta = Math.abs(circuitA - circuitB);
  const targetPadding = limits.targetPadding ?? 0;
  const targetMin = phase.target[0] - targetPadding;
  const targetMax = phase.target[1] + targetPadding;
  const loadOk = total >= targetMin && total <= targetMax;
  const circuitsOk = circuitDelta <= limits.maxCircuitDelta;

  return {
    total,
    sectorsOk,
    circuitA,
    circuitB,
    circuitDelta,
    targetMin,
    targetMax,
    loadOk,
    circuitsOk,
    stable: total <= 100 && loadOk && circuitsOk && sectorsOk.every(Boolean),
  };
}
