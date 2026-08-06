/**
 * Dashboard filter vocabulary.
 *
 * The URL is the source of truth for dashboard state, which means two places
 * have to agree on how to read it: the server component that fetches the slate,
 * and the client component that writes the query string. Both import from here
 * so a rename can never leave them silently disagreeing.
 *
 * Category values map 1:1 onto the aliases accepted by `GET /api/activities`.
 */

import type { ActivityCategory, SlateDate } from '@/lib/domain/types';
import { ACTIVITY_CATEGORIES } from '@/lib/domain/types';
import { clampSlateDate, isValidSlateDate } from '@/lib/slate';

/* -------------------------------------------------------------------------- */
/* Categories                                                                  */
/* -------------------------------------------------------------------------- */

export type CategoryFilter = 'all' | 'football' | 'basketball' | 'soccer' | 'prediction-markets';

export interface CategoryFilterOption {
  value: CategoryFilter;
  /** Tab label. */
  label: string;
  /** Tooltip / screen-reader clarification of what the tab actually covers. */
  description: string;
}

// Typed as a non-empty tuple so `CATEGORY_FILTERS[0]` is a safe fallback when a
// URL carries an unknown category, rather than a possibly-undefined lookup.
export const CATEGORY_FILTERS: readonly [CategoryFilterOption, ...CategoryFilterOption[]] = [
  { value: 'all', label: 'All', description: 'Every tracked market' },
  { value: 'football', label: 'Football', description: 'NFL' },
  { value: 'basketball', label: 'Basketball', description: 'NBA' },
  { value: 'soccer', label: 'Soccer', description: 'Premier League' },
  {
    value: 'prediction-markets',
    label: 'Novelty Markets',
    description: 'Politics and pop culture',
  },
];

export const DEFAULT_CATEGORY: CategoryFilter = 'all';

/**
 * Public category names mapped onto internal ones.
 *
 * The HTTP and URL surface deliberately speaks a friendlier language than the
 * domain: nobody outside this codebase should need to know that Premier League
 * coverage is keyed `epl`, and we should be free to add leagues without
 * breaking existing links. This is a superset of `CATEGORY_FILTERS` — the API
 * accepts canonical keys and extra synonyms that the tab bar does not surface.
 *
 * Note `football` resolves to the NFL and `soccer` to the Premier League. That
 * split is a US-centric guess — if this hub is aimed at a UK audience, swap
 * them here and both the API and the dashboard follow.
 */
export const CATEGORY_ALIASES: Record<string, readonly ActivityCategory[]> = {
  all: ACTIVITY_CATEGORIES,
  sports: ['nfl', 'nba', 'epl'],
  'prediction-markets': ['politics', 'pop-culture'],

  nfl: ['nfl'],
  football: ['nfl'],
  'american-football': ['nfl'],

  nba: ['nba'],
  basketball: ['nba'],

  epl: ['epl'],
  soccer: ['epl'],
  'premier-league': ['epl'],

  politics: ['politics'],
  'pop-culture': ['pop-culture'],
};

/** Every alias the API will accept, for error messages and docs. */
export const ACCEPTED_CATEGORY_ALIASES = Object.keys(CATEGORY_ALIASES).sort();

/** Resolve one public alias, or `null` if it is not recognized. */
export function resolveCategoryAlias(value: string): readonly ActivityCategory[] | null {
  return CATEGORY_ALIASES[value.trim().toLowerCase()] ?? null;
}

/* -------------------------------------------------------------------------- */
/* Sorting                                                                     */
/* -------------------------------------------------------------------------- */

export type SortMode = 'hype' | 'volume' | 'sharp';

export interface SortModeOption {
  value: SortMode;
  label: string;
  description: string;
}

export const SORT_MODES: readonly [SortModeOption, ...SortModeOption[]] = [
  {
    value: 'hype',
    label: 'Hype Index',
    description: 'Rank by the blended index: volume, sharp divergence, and movement',
  },
  {
    value: 'volume',
    label: 'Highest Volume',
    description: 'Rank by total money in play across books and exchanges',
  },
  {
    value: 'sharp',
    label: 'Max Sharp Activity',
    description: 'Rank by how far the money diverges from the ticket count',
  },
];

/**
 * The blended index is the default because it is the product's headline claim.
 * `volume` and `sharp` are single-signal lenses onto the same slate.
 */
export const DEFAULT_SORT_MODE: SortMode = 'hype';

/**
 * Narrow an arbitrary string to a `SortMode`.
 *
 * Radix's `onValueChange` hands back a bare `string`, and a blind
 * `value as SortMode` would let a typo in a `ToggleGroupItem` propagate into
 * the URL and the API as a silently invalid value.
 */
export function isSortMode(value: string): value is SortMode {
  return SORT_MODES.some((option) => option.value === value);
}

/* -------------------------------------------------------------------------- */
/* Parsing and serializing                                                     */
/* -------------------------------------------------------------------------- */

export interface DashboardFilters {
  date: SlateDate;
  category: CategoryFilter;
  sortBy: SortMode;
}

/** Anything that can answer `get(name)`: `URLSearchParams`, Next's read-only variant. */
export interface SearchParamsLike {
  get(name: string): string | null;
}

/** Convert Next's server `searchParams` record into something `parse` accepts. */
export function searchParamsFromRecord(
  record: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string') params.set(key, value);
    else if (Array.isArray(value) && value[0] !== undefined) params.set(key, value[0]);
  }
  return params;
}

/**
 * Read dashboard state out of a query string.
 *
 * Unrecognized or malformed values fall back to defaults rather than throwing:
 * a hand-edited URL should render a sensible dashboard, not an error page. The
 * API still validates independently — this is UI resilience, not trust.
 */
export function parseDashboardFilters(
  params: SearchParamsLike,
  todaySlate: SlateDate,
): DashboardFilters {
  const rawDate = params.get('date')?.trim() ?? '';
  const date = isValidSlateDate(rawDate) ? clampSlateDate(rawDate, todaySlate) : todaySlate;

  const rawCategory = params.get('category')?.trim().toLowerCase() ?? '';
  const category =
    CATEGORY_FILTERS.find((option) => option.value === rawCategory)?.value ?? DEFAULT_CATEGORY;

  const rawSort = params.get('sortBy')?.trim().toLowerCase() ?? '';
  const sortBy = SORT_MODES.find((option) => option.value === rawSort)?.value ?? DEFAULT_SORT_MODE;

  return { date, category, sortBy };
}

/**
 * Serialize filters back to a query string, omitting anything already at its
 * default so shared links stay short and today's default view has a clean URL.
 */
export function buildDashboardQuery(filters: DashboardFilters, todaySlate: SlateDate): string {
  const params = new URLSearchParams();
  if (filters.date !== todaySlate) params.set('date', filters.date);
  if (filters.category !== DEFAULT_CATEGORY) params.set('category', filters.category);
  if (filters.sortBy !== DEFAULT_SORT_MODE) params.set('sortBy', filters.sortBy);
  return params.toString();
}
