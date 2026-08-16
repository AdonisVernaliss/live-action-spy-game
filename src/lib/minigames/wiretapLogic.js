/** @typedef {1 | 2 | 3} WiretapStation */
/** @typedef {[number, number]} WiretapCoordinates */
/**
 * @typedef {Object} WiretapProfile
 * @property {number} tolerance
 * @property {number} driftEveryTicks
 * @property {number} driftStep
 * @property {number} jamPeriodTicks
 * @property {number} jamDurationTicks
 * @property {number} revealPeriodTicks
 * @property {number} revealDurationTicks
 * @property {number} minimumQuality
 */

/** @type {Readonly<WiretapProfile>} */
const COMMON_WIRETAP_PROFILE = Object.freeze({
  tolerance: 4,
  driftEveryTicks: 0,
  driftStep: 0,
  jamPeriodTicks: 0,
  jamDurationTicks: 0,
  revealPeriodTicks: 1,
  revealDurationTicks: 1,
  minimumQuality: 94,
});

// Physical points identify checkpoints only. Their mechanics are intentionally
// identical; the selected game difficulty supplies every gameplay difference.
/** @type {Readonly<Record<WiretapStation, Readonly<WiretapProfile>>>} */
export const WIRETAP_PROFILES = Object.freeze({
  1: COMMON_WIRETAP_PROFILE,
  2: COMMON_WIRETAP_PROFILE,
  3: COMMON_WIRETAP_PROFILE,
});

/**
 * @param {WiretapStation} station
 * @param {Partial<WiretapProfile>} tuning
 * @returns {WiretapProfile}
 */
function wiretapProfile(station, tuning = {}) {
  const base = WIRETAP_PROFILES[station] || COMMON_WIRETAP_PROFILE;
  return {
    ...base,
    driftEveryTicks: Number.isFinite(tuning.driftEveryTicks)
      ? Number(tuning.driftEveryTicks)
      : base.driftEveryTicks,
    driftStep: Number.isFinite(tuning.driftStep)
      ? Number(tuning.driftStep)
      : base.driftStep,
    jamPeriodTicks: Number.isFinite(tuning.jamPeriodTicks)
      ? Number(tuning.jamPeriodTicks)
      : base.jamPeriodTicks,
    jamDurationTicks: Number.isFinite(tuning.jamDurationTicks)
      ? Number(tuning.jamDurationTicks)
      : base.jamDurationTicks,
    revealPeriodTicks: Number.isFinite(tuning.revealPeriodTicks)
      ? Number(tuning.revealPeriodTicks)
      : base.revealPeriodTicks,
    revealDurationTicks: Number.isFinite(tuning.revealDurationTicks)
      ? Number(tuning.revealDurationTicks)
      : base.revealDurationTicks,
  };
}

/**
 * @param {unknown} tag
 * @returns {WiretapStation}
 */
export function getWiretapStation(tag) {
  const match = /^wiretap([1-3])$/.exec(String(tag || ""));
  return match ? /** @type {WiretapStation} */ (Number(match[1])) : 1;
}

/** @param {number} value */
export function clampWiretapValue(value) {
  return Math.max(8, Math.min(92, value));
}

/**
 * @param {WiretapCoordinates} controls
 * @param {WiretapCoordinates} target
 * @returns {WiretapCoordinates}
 */
export function wiretapErrors(controls, target) {
  return [
    Math.abs(Number(controls[0]) - Number(target[0])),
    Math.abs(Number(controls[1]) - Number(target[1])),
  ];
}

/**
 * @param {WiretapCoordinates} controls
 * @param {WiretapCoordinates} target
 */
export function wiretapSignalQuality(controls, target) {
  const [frequencyError, phaseError] = wiretapErrors(controls, target);
  const distance = Math.hypot(frequencyError, phaseError);
  return Math.max(0, Math.round(100 - distance * 1.35));
}

/**
 * @param {WiretapStation} station
 * @param {number} tick
 * @param {Partial<WiretapProfile>} [tuning]
 */
export function isWiretapJammed(station, tick, tuning = {}) {
  const profile = wiretapProfile(station, tuning);
  if (profile.jamPeriodTicks === 0) return false;
  return tick % profile.jamPeriodTicks < profile.jamDurationTicks;
}

/**
 * @param {WiretapStation} station
 * @param {number} tick
 * @param {Partial<WiretapProfile>} [tuning]
 */
export function isWiretapTargetVisible(station, tick, tuning = {}) {
  const profile = wiretapProfile(station, tuning);
  return tick % profile.revealPeriodTicks < profile.revealDurationTicks;
}

/**
 * @param {WiretapCoordinates} controls
 * @param {WiretapCoordinates} target
 * @param {WiretapStation} station
 * @param {boolean} [jammed]
 * @param {Partial<WiretapProfile> & {toleranceBonus?: number, minimumQualityAdjustment?: number}} [tuning]
 */
export function isWiretapLocked(
  controls,
  target,
  station,
  jammed = false,
  tuning = {}
) {
  if (jammed) return false;
  const profile = wiretapProfile(station, tuning);
  const tolerance = Math.max(1, profile.tolerance + (tuning.toleranceBonus || 0));
  const minimumQuality = Math.max(
    1,
    Math.min(100, profile.minimumQuality + (tuning.minimumQualityAdjustment || 0))
  );
  return (
    wiretapErrors(controls, target).every(
      (error) => error <= tolerance
    ) &&
    wiretapSignalQuality(controls, target) >= minimumQuality
  );
}

/**
 * @param {WiretapStation} station
 * @param {number} tick
 * @param {Partial<WiretapProfile>} [tuning]
 */
export function shouldDriftWiretapTarget(station, tick, tuning = {}) {
  const profile = wiretapProfile(station, tuning);
  return (
    profile.driftEveryTicks > 0 &&
    tick > 0 &&
    tick % profile.driftEveryTicks === 0
  );
}

/**
 * @param {WiretapCoordinates} target
 * @param {WiretapStation} station
 * @param {() => number} [random]
 * @param {Partial<WiretapProfile>} [tuning]
 * @returns {WiretapCoordinates}
 */
export function driftWiretapTarget(
  target,
  station,
  random = Math.random,
  tuning = {}
) {
  const profile = wiretapProfile(station, tuning);
  if (profile.driftStep === 0) return [...target];

  return /** @type {WiretapCoordinates} */ (target.map((value) => {
    const direction = random() >= 0.5 ? 1 : -1;
    return clampWiretapValue(value + direction * profile.driftStep);
  }));
}
