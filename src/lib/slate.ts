/**
 * Slate date arithmetic and bounds.
 *
 * A "slate" is one calendar day in `SLATE_TIMEZONE`. These helpers are shared
 * by the API route (which validates the `date` parameter) and the dashboard
 * controls (which decide what the calendar may offer), so the UI can never
 * present a date the API will reject.
 */

import type { SlateDate } from '@/lib/domain/types';

/** Slates are cut in US Eastern time; a 1am ET tip belongs to the prior day. */
export const SLATE_TIMEZONE = 'America/New_York';

/**
 * How far from today a slate may be requested. Also a cheap abuse guard: with
 * no bound, a scripted caller can walk arbitrary dates and mint an unbounded
 * number of distinct CDN cache keys.
 */
export const MAX_SLATE_OFFSET_DAYS = 370;

const SLATE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

/**
 * True only for a well-formed date that actually exists on the calendar.
 *
 * The round-trip comparison is the point: a pattern match alone accepts
 * `2026-02-31`, which depending on the engine either fails to parse or rolls
 * forward to March 3rd and quietly resolves to the wrong slate.
 */
export function isValidSlateDate(value: string): boolean {
  if (!SLATE_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Move a slate date by whole days.
 *
 * Arithmetic is done in UTC so a day is always exactly 24 hours. The same
 * operation on local-time `Date` objects lands on the same calendar day twice
 * each autumn and skips one each spring.
 */
export function shiftSlateDate(date: SlateDate, days: number): SlateDate {
  const base = Date.parse(`${date}T00:00:00Z`);
  return new Date(base + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Whole days between two slates, signed: negative means `date` is in the past. */
export function slateOffsetDays(date: SlateDate, from: SlateDate): number {
  return Math.round(
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY,
  );
}

/** True when `date` sits inside the selectable window around `todaySlate`. */
export function isSlateInRange(date: SlateDate, todaySlate: SlateDate): boolean {
  return Math.abs(slateOffsetDays(date, todaySlate)) <= MAX_SLATE_OFFSET_DAYS;
}

/**
 * Today's slate in `SLATE_TIMEZONE`. The `en-CA` locale formats as `YYYY-MM-DD`.
 *
 * This lives here rather than in the data service so client components can ask
 * for today's date without dragging the entire aggregator into the browser
 * bundle.
 */
export function currentSlateDate(reference: Date = new Date()): SlateDate {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: SLATE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(reference);
}

/** Pull a slate date back inside the selectable window. */
export function clampSlateDate(date: SlateDate, todaySlate: SlateDate): SlateDate {
  const offset = slateOffsetDays(date, todaySlate);
  if (offset > MAX_SLATE_OFFSET_DAYS) return shiftSlateDate(todaySlate, MAX_SLATE_OFFSET_DAYS);
  if (offset < -MAX_SLATE_OFFSET_DAYS) return shiftSlateDate(todaySlate, -MAX_SLATE_OFFSET_DAYS);
  return date;
}
