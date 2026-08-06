/**
 * Odds math.
 *
 * Every price the app touches is converted here exactly once, at the boundary,
 * so no downstream module has to remember whether a number is American,
 * decimal, a raw implied probability, or a hold-free "fair" probability.
 */

import { normalCdf, roundTo } from '@/lib/utils/math';

/** Convert American odds (-110, +145) to decimal odds (1.909, 2.45). */
export function americanToDecimal(american: number): number {
  return american > 0 ? american / 100 + 1 : 100 / Math.abs(american) + 1;
}

/** Convert decimal odds back to American, using the standard +100/-100 pivot. */
export function decimalToAmerican(decimal: number): number {
  return decimal >= 2 ? Math.round((decimal - 1) * 100) : -Math.round(100 / (decimal - 1));
}

/**
 * Implied probability of an American price, *including* the book's hold.
 * Two sides of a real market will sum to slightly more than 1.
 */
export function americanToImpliedProbability(american: number): number {
  return american > 0
    ? 100 / (american + 100)
    : Math.abs(american) / (Math.abs(american) + 100);
}

/** Convert a probability (0-1) into an American price with no hold applied. */
export function probabilityToAmerican(probability: number): number {
  const safe = Math.min(Math.max(probability, 0.001), 0.999);
  return decimalToAmerican(1 / safe);
}

/**
 * Strip the vig from a set of implied probabilities by proportional
 * normalization, so they sum to exactly 1.
 *
 * This is the simple multiplicative method. It slightly overstates the
 * favorite because real hold is not distributed evenly across sides; swap in
 * Shin or the power method here if backtesting shows favorite-longshot bias.
 */
export function devig<const T extends readonly number[]>(
  impliedProbabilities: T,
): DevigResult<T> {
  const values: readonly number[] = impliedProbabilities;
  const overround = values.reduce((sum, p) => sum + p, 0);
  const scale = overround > 0 ? 1 / overround : 0;
  // `.map` widens a tuple to `number[]`; the assertion restores the arity the
  // signature promises, so two-way callers can destructure without `undefined`.
  return values.map((p) => p * scale) as DevigResult<T>;
}

/** Same arity as the input, so `const [a, b] = devig([x, y])` stays defined. */
type DevigResult<T extends readonly number[]> = { -readonly [K in keyof T]: number };

/** The book's theoretical hold, in percentage points. */
export function holdPercentage(impliedProbabilities: readonly number[]): number {
  const overround = impliedProbabilities.reduce((sum, p) => sum + p, 0);
  return roundTo((overround - 1) * 100, 2);
}

/**
 * Apply a target hold to a fair probability to produce a realistic posted price.
 * Used by the mock generator so simulated books have a plausible overround.
 */
export function applyHold(fairProbability: number, holdPoints: number): number {
  return fairProbability * (1 + holdPoints / 100);
}

/**
 * Typical margin of victory dispersion by sport, in points/goals. These are the
 * historical standard deviations used to convert a handicap into a win
 * probability.
 */
export const MARGIN_SIGMA = {
  nfl: 13.2,
  nba: 11.5,
  /** Goals, not points — Asian handicap markets. */
  epl: 1.35,
} as const;

export type MarginSigmaKey = keyof typeof MARGIN_SIGMA;

/**
 * Convert a point spread into the favorite's win probability.
 *
 * `spread` is expressed from the perspective of the side being priced, using
 * the usual convention where a favorite is negative (-6.5). Pushes are folded
 * into the normal approximation rather than modeled discretely, which is
 * accurate enough above ~2 points and irrelevant for a hype index.
 */
export function spreadToWinProbability(spread: number, sigma: number): number {
  return normalCdf(-spread / sigma);
}
