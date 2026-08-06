/**
 * Slate dashboard.
 *
 * Reading `searchParams` makes this route dynamic, so page-level ISR
 * (`export const revalidate`) does not apply — a segment that varies per query
 * string is never prerendered. Freshness instead comes from the data cache in
 * `services/leaderboard`, which is the better fit anyway: one cached slate is
 * shared across every category filter, every sort order, and every visitor,
 * where ISR would cache each query-string permutation separately.
 */

import { Suspense } from 'react';

import { ActivityFeed, ActivityFeedSkeleton } from '@/components/ActivityFeed';
import { DashboardControls } from '@/components/DashboardControls';
import {
  CATEGORY_FILTERS,
  SORT_MODES,
  parseDashboardFilters,
  resolveCategoryAlias,
  searchParamsFromRecord,
  type DashboardFilters,
} from '@/lib/dashboard-filters';
import { getLeaderboard } from '@/lib/services/leaderboard';
import { currentSlateDate } from '@/lib/slate';

interface HomePageProps {
  searchParams: Record<string, string | string[] | undefined>;
}

export default function HomePage({ searchParams }: HomePageProps) {
  const today = currentSlateDate();
  const filters = parseDashboardFilters(searchParamsFromRecord(searchParams), today);
  const activeSort = SORT_MODES.find((option) => option.value === filters.sortBy) ?? SORT_MODES[0];

  return (
    <main className="min-h-screen bg-background">
      <Suspense fallback={<div className="h-[7.5rem] border-b border-border/60" />}>
        <DashboardControls todaySlate={today} />
      </Suspense>

      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
        <header className="mb-5">
          <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
            {filters.date === today ? 'Today\u2019s Biggest Action' : 'Biggest Action'}
          </h1>
          {/* The subtitle tracks the active sort. A fixed "ranked by our Hype
              Index" line would be a lie the moment someone toggles to volume. */}
          <p className="mt-1 text-sm text-muted-foreground">
            Top 20 markets. {activeSort.description}.
          </p>
        </header>

        {/*
          The `key` matters. Without it React reuses the same Suspense boundary
          across navigations, so changing the date or category swaps in new data
          without ever showing the fallback — the page just sits on stale
          content until the server responds.
        */}
        <Suspense
          key={`${filters.date}:${filters.category}:${filters.sortBy}`}
          fallback={<ActivityFeedSkeleton count={8} />}
        >
          <SlateFeed filters={filters} />
        </Suspense>
      </div>
    </main>
  );
}

/** Async boundary: everything above renders immediately, this streams in. */
async function SlateFeed({ filters }: { filters: DashboardFilters }) {
  const categories = resolveCategoryAlias(filters.category);
  const { items } = await getLeaderboard({
    date: filters.date,
    categories: categories ? [...categories] : undefined,
    sortBy: filters.sortBy,
  });

  const activeLabel =
    CATEGORY_FILTERS.find((option) => option.value === filters.category)?.label ?? 'markets';

  return (
    <ActivityFeed
      items={items}
      emptyMessage={`No ${activeLabel} tracked on this date. Try another day or category.`}
    />
  );
}
