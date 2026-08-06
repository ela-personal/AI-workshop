/**
 * Cached read path for the leaderboard.
 *
 * Scoring a slate is deterministic given its data, so recomputing it on every
 * page refresh is pure waste. This module memoizes the expensive half —
 * fetching and scoring — behind Next's data cache, then does the cheap half
 * (filter, sort, slice) per request.
 *
 * Kept separate from `sportsData` so that module stays free of `next/*`
 * imports and remains testable in a plain Vitest environment.
 */

import { unstable_cache } from 'next/cache';

import type { ActivityCategory, RankedActivityItem, ScoredActivityItem, SlateDate } from '@/lib/domain/types';
import { DEFAULT_SORT_MODE, type SortMode } from '@/lib/dashboard-filters';
import {
  DEFAULT_LEADERBOARD_SIZE,
  compareByComponent,
  compareByScore,
  fetchUnifiedActivity,
  rankScoredItems,
  scoreActivityItems,
  type ScoredComparator,
} from '@/lib/services/sportsData';
import { currentSlateDate } from '@/lib/slate';

/** Matches the CDN `s-maxage` on the API so both layers expire together. */
export const SLATE_REVALIDATE_SECONDS = 60;

/** Revalidate on demand after an ingestion run: `revalidateTag(ACTIVITIES_TAG)`. */
export const ACTIVITIES_TAG = 'activities';

/**
 * Fetch and score one slate, cached for 60 seconds and shared across every
 * concurrent request and every user.
 *
 * The cache key is the slate date *only*. Category and limit are deliberately
 * excluded: they do not change any score, and folding them in would multiply
 * roughly 740 reachable dates by a dozen category aliases into thousands of
 * near-identical entries — an unbounded-growth footgun rather than an
 * optimization.
 */
const loadScoredSlate = unstable_cache(
  async (date: SlateDate): Promise<ScoredActivityItem[]> => {
    const items = await fetchUnifiedActivity({ date });
    return scoreActivityItems(items);
  },
  ['scored-slate'],
  { revalidate: SLATE_REVALIDATE_SECONDS, tags: [ACTIVITIES_TAG] },
);

/**
 * One scored item, resolved by slug or id against a specific slate.
 *
 * Reads through the same memoized slate the leaderboard uses, so opening a
 * detail page costs nothing extra and shows exactly the score the card showed.
 */
export async function getScoredActivity(
  slugOrId: string,
  date?: SlateDate,
): Promise<ScoredActivityItem | null> {
  const slate = date ?? currentSlateDate();
  const scored = await loadScoredSlate(slate);
  return scored.find((item) => item.slug === slugOrId || item.id === slugOrId) ?? null;
}

export interface LeaderboardQuery {
  date?: SlateDate;
  categories?: ActivityCategory[];
  limit?: number;
  /** Which signal orders the board. Defaults to the blended index. */
  sortBy?: SortMode;
}

export interface LeaderboardResult {
  items: RankedActivityItem[];
  /** Slate that was served, after defaulting. */
  date: SlateDate;
  /** Ordering that was applied, after defaulting. */
  sortBy: SortMode;
  /** Items considered before ranking and truncation. */
  totalItemsProcessed: number;
}

/**
 * Sort mode to comparator.
 *
 * Sorting happens *after* the cached load, so switching modes reorders a slate
 * that is already scored rather than triggering a recompute.
 */
const COMPARATORS: Record<SortMode, ScoredComparator> = {
  hype: compareByScore,
  volume: compareByComponent('volume'),
  sharp: compareByComponent('sharpDivergence'),
};

/**
 * The leaderboard: a scored slate, filtered to the requested categories,
 * ordered, and cut to the top N.
 *
 * Everything after the cached load is O(n log n) over a few dozen items, so
 * serving a different category or a different page size costs nothing extra.
 */
export async function getLeaderboard(query: LeaderboardQuery = {}): Promise<LeaderboardResult> {
  const date = query.date ?? currentSlateDate();
  const sortBy = query.sortBy ?? DEFAULT_SORT_MODE;
  const scored = await loadScoredSlate(date);

  const allowed = query.categories?.length ? new Set(query.categories) : null;
  const filtered = allowed ? scored.filter((item) => allowed.has(item.category)) : scored;

  return {
    items: rankScoredItems(filtered, query.limit ?? DEFAULT_LEADERBOARD_SIZE, COMPARATORS[sortBy]),
    date,
    sortBy,
    totalItemsProcessed: filtered.length,
  };
}
