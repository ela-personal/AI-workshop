/**
 * Small numeric helpers shared by the scoring engine and the mock data generator.
 * Kept dependency-free so `lib/domain` and `lib/scoring` stay pure and testable.
 */

/** Constrain `value` to the inclusive range [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(Math.max(value, min), max);
}

/** Constrain `value` to [0, 1]. */
export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** Round to a fixed number of decimal places without floating-point drift. */
export function roundTo(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** Arithmetic mean; returns 0 for an empty input rather than NaN. */
export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Population standard deviation; returns 0 for inputs of length < 2. */
export function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const average = mean(values);
  const variance = mean(values.map((value) => (value - average) ** 2));
  return Math.sqrt(variance);
}

/**
 * Map `value` onto [0, 1] using a base-10 log scale.
 *
 * Volume figures span several orders of magnitude ($40k on a Wednesday MLS
 * match, $40M on a playoff game), so a linear scale would push every ordinary
 * event to ~0 and let one outlier own the top of the range.
 */
export function logNormalize(value: number, floor: number, ceiling: number): number {
  // NaN fails both comparisons below and would fall through to `Math.log10(NaN)`,
  // returning NaN into a weighted sum where it poisons the whole score.
  if (!Number.isFinite(value) || value <= floor) return 0;
  if (value >= ceiling) return 1;
  return (Math.log10(value) - Math.log10(floor)) / (Math.log10(ceiling) - Math.log10(floor));
}

/**
 * Coerce a value into a usable 0-1 weight input.
 *
 * Scoring inputs come from third-party feeds. A single `null` that arrived as
 * `NaN`, or an `Infinity` from a divide-by-zero, silently turns the final index
 * into `NaN` and drops the item to the bottom of every leaderboard with no
 * error anywhere. Treating a non-finite signal as "absent" is the safe read.
 */
export function safeUnit(value: number): number {
  return Number.isFinite(value) ? clamp01(value) : 0;
}

/** Coerce a raw measurement for display; non-finite becomes 0. */
export function safeNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Cumulative distribution function of the standard normal, via the
 * Abramowitz & Stegun 7.1.26 error-function approximation (|error| < 1.5e-7).
 * Used to translate point spreads into win probabilities.
 */
export function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;

  const t = 1 / (1 + 0.3275911 * x);
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-x * x);

  return 0.5 * (1 + sign * erf);
}
