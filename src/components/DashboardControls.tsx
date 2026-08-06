'use client';

/**
 * Sticky secondary navigation for the slate dashboard: date picker, category
 * tabs, and a sort toggle.
 *
 * The URL query string is the source of truth, not component state. That buys
 * shareable links, a working back button, and — because the leaderboard is a
 * server component reading the same `searchParams` — refetching for free, with
 * no client-side data store to keep in sync. `onChange` is fired alongside the
 * navigation for parents that also want the values in hand.
 *
 * Requires the shadcn primitives below:
 *   npx shadcn@latest add button calendar popover toggle-group
 *
 * `useSearchParams` opts the enclosing route into dynamic rendering. If the
 * parent page is statically generated, wrap this component in `<Suspense>`.
 *
 * Sticks to `top-0`. If a fixed site header sits above it, pass the header's
 * height through `className` (for example `top-16`) rather than editing this.
 */

import { useCallback, useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { format, parseISO } from 'date-fns';
import { CalendarDays, ChevronLeft, ChevronRight, Flame, Layers } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  CATEGORY_FILTERS,
  SORT_MODES,
  buildDashboardQuery,
  isSortMode,
  parseDashboardFilters,
  type CategoryFilter,
  type DashboardFilters,
} from '@/lib/dashboard-filters';
import type { SlateDate } from '@/lib/domain/types';
import {
  MAX_SLATE_OFFSET_DAYS,
  currentSlateDate,
  shiftSlateDate,
  slateOffsetDays,
} from '@/lib/slate';
import { cn } from '@/lib/utils';

/** Friendly badge for dates near today; `null` for anything further out. */
function describeOffset(offsetDays: number): string | null {
  if (offsetDays === 0) return 'Today';
  if (offsetDays === -1) return 'Yesterday';
  if (offsetDays === 1) return 'Tomorrow';
  return null;
}

export interface DashboardControlsProps {
  /**
   * Today's date in the slate timezone.
   *
   * Pass this down from the server so both renders agree. Left unset, the
   * client computes it, which can disagree with the server render for the few
   * moments either side of midnight in America/New_York and trigger a
   * hydration warning.
   */
  todaySlate?: SlateDate;
  /** Notified with the full next state whenever any control changes. */
  onChange?: (filters: DashboardFilters) => void;
  className?: string;
}

export function DashboardControls({ todaySlate, onChange, className }: DashboardControlsProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [calendarOpen, setCalendarOpen] = useState(false);

  const today = todaySlate ?? currentSlateDate();
  const filters = useMemo(
    () => parseDashboardFilters(searchParams, today),
    [searchParams, today],
  );

  /** Write the next state to the URL and tell the parent about it. */
  const commit = useCallback(
    (patch: Partial<DashboardFilters>) => {
      const next = { ...filters, ...patch };
      const query = buildDashboardQuery(next, today);

      startTransition(() => {
        router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
      });

      onChange?.(next);
    },
    [filters, onChange, pathname, router, today],
  );

  /** Href for a category tab, so the tabs behave like real links. */
  const categoryHref = useCallback(
    (category: CategoryFilter) => {
      const query = buildDashboardQuery({ ...filters, category }, today);
      return query ? `${pathname}?${query}` : pathname;
    },
    [filters, pathname, today],
  );

  const selectedDate = useMemo(() => parseISO(filters.date), [filters.date]);
  const offsetFromToday = slateOffsetDays(filters.date, today);
  const canGoBack = offsetFromToday > -MAX_SLATE_OFFSET_DAYS;
  const canGoForward = offsetFromToday < MAX_SLATE_OFFSET_DAYS;

  const calendarBounds = useMemo(
    () => ({
      min: parseISO(shiftSlateDate(today, -MAX_SLATE_OFFSET_DAYS)),
      max: parseISO(shiftSlateDate(today, MAX_SLATE_OFFSET_DAYS)),
    }),
    [today],
  );

  const activeCategory =
    CATEGORY_FILTERS.find((option) => option.value === filters.category) ?? CATEGORY_FILTERS[0];
  const activeSort = SORT_MODES.find((option) => option.value === filters.sortBy) ?? SORT_MODES[0];

  const relativeLabel = describeOffset(offsetFromToday);

  return (
    <div
      className={cn(
        'sticky top-0 z-40 w-full border-b border-border/60 bg-background/80 backdrop-blur',
        'supports-[backdrop-filter]:bg-background/60',
        isPending && 'opacity-70 transition-opacity',
        className,
      )}
      aria-busy={isPending}
    >
      {/* Announce the resulting view once, rather than letting a screen reader
          infer it from three separate control changes. */}
      <p className="sr-only" role="status" aria-live="polite">
        {`Showing ${activeCategory.label} for ${format(selectedDate, 'EEEE, MMMM d, yyyy')}, sorted by ${activeSort.label}.`}
      </p>

      <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* ---------------------------------------------------------------- */}
          {/* Date picker                                                       */}
          {/* ---------------------------------------------------------------- */}
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              className="h-9 w-9 shrink-0"
              aria-label="Previous day"
              disabled={!canGoBack}
              onClick={() => commit({ date: shiftSlateDate(filters.date, -1) })}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </Button>

            <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className="h-9 min-w-[11.5rem] justify-start gap-2 font-normal"
                  aria-label={`Change date. Currently ${format(selectedDate, 'EEEE, MMMM d, yyyy')}`}
                >
                  <CalendarDays className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
                  <time dateTime={filters.date} className="truncate">
                    {format(selectedDate, 'EEE, MMM d')}
                  </time>
                  {relativeLabel && (
                    <span className="ml-auto rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {relativeLabel}
                    </span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={selectedDate}
                  defaultMonth={selectedDate}
                  disabled={[{ before: calendarBounds.min }, { after: calendarBounds.max }]}
                  onSelect={(date) => {
                    if (!date) return;
                    setCalendarOpen(false);
                    // Format in local time. `toISOString()` here would roll the
                    // date back a day for anyone west of UTC.
                    commit({ date: format(date, 'yyyy-MM-dd') });
                  }}
                  initialFocus
                />
              </PopoverContent>
            </Popover>

            <Button
              variant="outline"
              size="icon"
              className="h-9 w-9 shrink-0"
              aria-label="Next day"
              disabled={!canGoForward}
              onClick={() => commit({ date: shiftSlateDate(filters.date, 1) })}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>

            {offsetFromToday !== 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="ml-1 h-9"
                onClick={() => commit({ date: today })}
              >
                Today
              </Button>
            )}
          </div>

          {/* ---------------------------------------------------------------- */}
          {/* Sort toggle                                                       */}
          {/* ---------------------------------------------------------------- */}
          {/* A Switch would be the wrong control here: this is a choice between
              two named modes, not an on/off state, and a switch gives a screen
              reader no way to announce the alternative. */}
          <ToggleGroup
            type="single"
            value={filters.sortBy}
            onValueChange={(value) => {
              // Radix emits '' when the active item is pressed again; keep the
              // group behaving as a required single-choice control. The guard
              // narrows the bare `string` Radix hands back without a cast.
              if (!isSortMode(value)) return;
              commit({ sortBy: value });
            }}
            aria-label="Sort order"
            className="h-9 shrink-0 rounded-md border border-border/60 bg-muted/40 p-0.5"
          >
            {SORT_MODES.map((option) => (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                title={option.description}
                aria-label={`${option.label}. ${option.description}`}
                className={cn(
                  'h-8 gap-1.5 rounded px-3 text-xs font-medium',
                  'data-[state=on]:bg-background data-[state=on]:shadow-sm',
                )}
              >
                {option.value === 'volume' ? (
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">{option.label}</span>
                <span className="sm:hidden">{option.value === 'volume' ? 'Volume' : 'Sharp'}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {/* ------------------------------------------------------------------ */}
        {/* Category tabs                                                       */}
        {/* ------------------------------------------------------------------ */}
        {/* Rendered as links rather than a Radix tablist: these filters change
            the URL, and a tablist with no tabpanels lies to assistive tech.
            Links also give users middle-click and "open in new tab" for free. */}
        <nav aria-label="Filter by category" className="-mx-1">
          <ul
            className={cn(
              'flex snap-x snap-mandatory items-center gap-1 overflow-x-auto px-1 pb-0.5',
              '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
            )}
          >
            {CATEGORY_FILTERS.map((option) => {
              const isActive = option.value === filters.category;
              return (
                <li key={option.value} className="snap-start">
                  <Link
                    href={categoryHref(option.value)}
                    scroll={false}
                    replace
                    aria-current={isActive ? 'page' : undefined}
                    title={option.description}
                    onClick={(event) => {
                      // Let the browser handle modified clicks so the href keeps
                      // working; intercept plain clicks to get the transition
                      // and the onChange callback.
                      if (
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey ||
                        event.button !== 0
                      ) {
                        return;
                      }
                      event.preventDefault();
                      commit({ category: option.value });
                    }}
                    className={cn(
                      'inline-flex h-8 items-center whitespace-nowrap rounded-full px-3.5 text-sm font-medium',
                      'transition-colors focus-visible:outline-none focus-visible:ring-2',
                      'focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                      isActive
                        ? 'bg-foreground text-background'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {option.label}
                    <span className="sr-only"> — {option.description}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </div>
  );
}

export default DashboardControls;
