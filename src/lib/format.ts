/**
 * Display formatters.
 *
 * Every one of these is deterministic given its input — no reliance on the
 * runtime's locale or timezone. That matters because these run during both the
 * server render and hydration: `toLocaleTimeString()` on a UTC server and a
 * browser in Denver produce different strings and React will complain.
 */

import { SLATE_TIMEZONE } from '@/lib/slate';
import { roundTo } from '@/lib/utils/math';

/** Compact currency: `$1.2M`, `$450K`, `$980`. */
export function formatCompactUsd(value: number): string {
  if (value >= 1_000_000) return `$${roundTo(value / 1_000_000, 1)}M`;
  if (value >= 1_000) return `$${Math.round(value / 1_000)}K`;
  return `$${Math.round(value)}`;
}

/** American odds with an explicit sign: `+145`, `-110`. */
export function formatAmericanOdds(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

/** A handicap as a book would post it: `-6.5`, `+2`, `PK`. */
export function formatHandicap(value: number | null): string {
  if (value === null) return 'ML';
  if (value === 0) return 'PK';
  return value > 0 ? `+${value}` : `${value}`;
}

/** A 0-1 probability as a percentage: `62%`, `4.5%`. */
export function formatProbability(value: number, decimals = 0): string {
  return `${roundTo(value * 100, decimals)}%`;
}

/** A signed change in probability points: `+3.2`, `-1.4`. */
export function formatPoints(value: number, decimals = 1): string {
  const rounded = roundTo(value, decimals);
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

const TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: SLATE_TIMEZONE,
  hour: 'numeric',
  minute: '2-digit',
});

const DAY_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: SLATE_TIMEZONE,
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * Start time in the slate timezone: `8:15 PM ET`.
 *
 * Pinned to Eastern rather than the viewer's zone because that is how every US
 * book, broadcast, and betting conversation quotes a start time — and because
 * a fixed zone is the only way this renders identically on server and client.
 */
export function formatSlateTime(iso: string): string {
  return `${TIME_FORMATTER.format(new Date(iso))} ET`;
}

/** Start time with its weekday: `Thu 8:15 PM ET`. */
export function formatSlateDayTime(iso: string): string {
  return `${DAY_TIME_FORMATTER.format(new Date(iso)).replace(',', '')} ET`;
}
