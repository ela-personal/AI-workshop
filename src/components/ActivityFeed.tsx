/**
 * Ranked leaderboard of the day's top activities.
 *
 * A server component by design: it is pure presentation, every hover effect is
 * CSS, and keeping it off the client means the twenty cards cost nothing in
 * JavaScript. All timestamps are rendered in the slate timezone so the server
 * and client produce identical markup.
 *
 * Styling uses the shadcn CSS-variable tokens (`bg-card`, `text-muted-foreground`,
 * `border-border`) so it inherits the theme without importing any primitives.
 */

import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  Activity,
  BarChart3,
  Flame,
  Scale,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';

import {
  formatCompactUsd,
  formatHandicap,
  formatPoints,
  formatProbability,
  formatSlateTime,
} from '@/lib/format';
import { CATEGORY_LABELS, type RankedActivityItem } from '@/lib/domain/types';
import { cn } from '@/lib/utils';

export interface ActivityFeedProps {
  /** Pre-ranked items from the server. Rendering order is trusted as-is. */
  items: RankedActivityItem[];
  /** Shown when the slate or the active filter yields nothing. */
  emptyMessage?: string;
  className?: string;
}

export function ActivityFeed({ items, emptyMessage, className }: ActivityFeedProps) {
  if (items.length === 0) {
    return <EmptyState message={emptyMessage} className={className} />;
  }

  return (
    <ol
      aria-label="Top activities by Hype and Action Index"
      className={cn(
        // One column on phones, two on tablets, then a single ranked stack on
        // desktop. A three-across grid at this width would put rank 4 to the
        // right of rank 3 rather than below it, which fights the ordinal the
        // whole component exists to communicate. The extra width also lets the
        // metrics sit inline instead of wrapping.
        'grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-1 lg:gap-2.5',
        className,
      )}
    >
      {items.map((item) => (
        <li key={item.id}>
          <ActivityCard item={item} />
        </li>
      ))}
    </ol>
  );
}

/* -------------------------------------------------------------------------- */
/* Loading skeleton                                                            */
/* -------------------------------------------------------------------------- */

export interface ActivityFeedSkeletonProps {
  /** Placeholder cards to draw. Enough to fill a viewport, not all twenty. */
  count?: number;
  className?: string;
}

/**
 * Placeholder feed shown while the slate resolves.
 *
 * Deliberately built from the same wrapper classes as `ActivityFeed` and the
 * same block dimensions as `ActivityCard`. A skeleton that only approximates
 * the real layout trades a spinner for a layout shift, which is the worse of
 * the two.
 */
export function ActivityFeedSkeleton({ count = 8, className }: ActivityFeedSkeletonProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      className={cn(
        'grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-1 lg:gap-2.5',
        className,
      )}
    >
      <span className="sr-only">Loading the day&rsquo;s top activities</span>
      {Array.from({ length: count }, (_, index) => (
        <ActivityCardSkeleton key={index} />
      ))}
    </div>
  );
}

function ActivityCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex h-full animate-pulse flex-col gap-4 rounded-xl border border-border/50 bg-card p-4',
        'motion-reduce:animate-none',
        'lg:flex-row lg:items-center lg:gap-6 lg:py-3.5',
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3.5 lg:items-center">
        <SkeletonBlock className="h-10 w-10 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1 space-y-2">
          <SkeletonBlock className="h-3 w-40" />
          <SkeletonBlock className="h-4 w-3/5" />
          <SkeletonBlock className="h-3 w-2/5" />
        </div>
      </div>

      <div
        className={cn(
          'grid grid-cols-2 gap-x-5 gap-y-4 border-t border-border/50 pt-3.5',
          'lg:w-[30rem] lg:shrink-0 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_auto]',
          'lg:items-center lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0',
        )}
      >
        <div className="col-span-2 space-y-2 lg:col-span-1">
          <SkeletonBlock className="h-2.5 w-24" />
          <SkeletonBlock className="h-1.5 w-full rounded-full" />
          <SkeletonBlock className="h-1.5 w-full rounded-full" />
        </div>
        <div className="space-y-2">
          <SkeletonBlock className="h-2.5 w-28" />
          <SkeletonBlock className="h-5 w-16" />
          <SkeletonBlock className="h-2.5 w-20" />
        </div>
        <div className="flex justify-end lg:justify-center">
          <SkeletonBlock className="h-16 w-16 rounded-full" />
        </div>
      </div>
    </div>
  );
}

function SkeletonBlock({ className }: { className?: string }) {
  return <div className={cn('rounded bg-muted', className)} />;
}

/* -------------------------------------------------------------------------- */
/* Card                                                                        */
/* -------------------------------------------------------------------------- */

function ActivityCard({ item }: { item: RankedActivityItem }) {
  const isPodium = item.rank <= 3;
  const split = getSplitView(item);
  const consensus = getConsensusView(item);
  const line = getLineView(item);

  return (
    <article
      className={cn(
        'group relative flex h-full flex-col gap-4 overflow-hidden rounded-xl border bg-card p-4',
        'transition-all duration-200 ease-out',
        'hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-lg',
        'focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background',
        'lg:flex-row lg:items-center lg:gap-6 lg:py-3.5',
        isPodium ? 'border-border/80 shadow-sm' : 'border-border/50',
      )}
    >
      {/* Accent rail: colour-codes the podium without stealing contrast from
          the content. Purely decorative. */}
      {isPodium && (
        <span
          aria-hidden="true"
          className={cn('absolute inset-y-0 left-0 w-1', PODIUM[item.rank]?.rail)}
        />
      )}

      {/* ---------------------------------------------------------------- */}
      {/* Identity: rank, league, matchup, time                             */}
      {/* ---------------------------------------------------------------- */}
      <div className="flex min-w-0 flex-1 items-start gap-3.5 lg:items-center">
        <RankBadge rank={item.rank} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="font-semibold uppercase tracking-wide text-muted-foreground">
              {CATEGORY_LABELS[item.category]}
            </span>
            <span aria-hidden="true" className="text-border">
              •
            </span>
            <StatusPill status={item.status} startTime={item.startTime} />
            {line && (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground/80">
                {line}
              </span>
            )}
          </div>

          <h3 className="mt-1 truncate text-[15px] font-semibold leading-snug text-foreground">
            {/* Stretched link: the whole card is clickable, but only the title
                is announced as the link target. */}
            {/* The slate date rides along so the detail page resolves the item
                against the same day it was ranked on, not against today. */}
            <Link
              href={`/event/${item.slug}?date=${item.slateDate}`}
              className="outline-none after:absolute after:inset-0 after:content-['']"
            >
              {item.title}
            </Link>
          </h3>

          {item.subtitle && (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.subtitle}</p>
          )}
        </div>
      </div>

      {/* ---------------------------------------------------------------- */}
      {/* Market metrics                                                    */}
      {/* ---------------------------------------------------------------- */}
      <div
        className={cn(
          'grid grid-cols-2 gap-x-5 gap-y-4 border-t border-border/50 pt-3.5',
          'lg:w-[30rem] lg:shrink-0 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_auto]',
          'lg:items-center lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0',
        )}
      >
        <div className="col-span-2 lg:col-span-1">
          <MetricLabel icon={BarChart3}>Public Split</MetricLabel>
          {split ? (
            <PublicSplit split={split} />
          ) : (
            <NoData>No sportsbook coverage</NoData>
          )}
        </div>

        <div>
          <MetricLabel icon={Scale}>Market Consensus</MetricLabel>
          <Consensus consensus={consensus} />
        </div>

        <div className="flex items-center justify-end lg:justify-center">
          <HypeScore score={item.score} rank={item.rank} />
        </div>
      </div>
    </article>
  );
}

/* -------------------------------------------------------------------------- */
/* Rank badge                                                                  */
/* -------------------------------------------------------------------------- */

/** Podium treatments. Rank is also printed, so colour is never the only cue. */
const PODIUM: Record<number, { badge: string; rail: string }> = {
  1: {
    badge:
      'bg-gradient-to-br from-amber-300 to-amber-500 text-amber-950 ring-2 ring-amber-400/40 shadow-amber-500/25 shadow-md',
    rail: 'bg-gradient-to-b from-amber-300 to-amber-500',
  },
  2: {
    badge:
      'bg-gradient-to-br from-slate-200 to-slate-400 text-slate-900 ring-2 ring-slate-300/40 shadow-sm',
    rail: 'bg-gradient-to-b from-slate-200 to-slate-400',
  },
  3: {
    badge:
      'bg-gradient-to-br from-orange-300 to-orange-600 text-orange-950 ring-2 ring-orange-400/40 shadow-sm',
    rail: 'bg-gradient-to-b from-orange-300 to-orange-600',
  },
};

function RankBadge({ rank }: { rank: number }) {
  const podium = PODIUM[rank];

  return (
    <div
      className={cn(
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-base font-bold tabular-nums',
        'transition-transform duration-200 group-hover:scale-105',
        podium?.badge ?? 'bg-muted text-muted-foreground',
      )}
    >
      {rank === 1 ? (
        <span className="flex items-center gap-0.5">
          <Flame className="h-3.5 w-3.5" aria-hidden="true" />1
        </span>
      ) : (
        rank
      )}
      <span className="sr-only">{`Rank ${rank}`}</span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Status                                                                      */
/* -------------------------------------------------------------------------- */

function StatusPill({ status, startTime }: { status: RankedActivityItem['status']; startTime: string }) {
  if (status === 'live') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500/10 px-2 py-0.5 font-semibold text-red-600 dark:text-red-400">
        <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75 motion-reduce:animate-none" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-red-500" />
        </span>
        LIVE
      </span>
    );
  }

  if (status === 'final') {
    return <span className="font-medium text-muted-foreground">Final</span>;
  }

  return (
    <time dateTime={startTime} className="font-medium tabular-nums text-muted-foreground">
      {formatSlateTime(startTime)}
    </time>
  );
}

/* -------------------------------------------------------------------------- */
/* Public split                                                                */
/* -------------------------------------------------------------------------- */

interface SplitView {
  awayLabel: string;
  homeLabel: string;
  awayTickets: number;
  awayHandle: number;
  /** Signed handle-minus-ticket gap for the away side, in points. */
  divergence: number;
}

/**
 * Tickets and money as two independently-filled bars using the same colours.
 *
 * Stacking them is the whole point: when the money bar does not line up with
 * the ticket bar, the gap is sharp action, and the misalignment reads instantly
 * without anyone having to compare two numbers.
 */
function PublicSplit({ split }: { split: SplitView }) {
  const sharpSide = split.divergence > 0 ? split.awayLabel : split.homeLabel;
  const gap = Math.abs(split.divergence);

  return (
    <div className="mt-1.5 space-y-1.5">
      <SplitBar
        caption="Tickets"
        leftPercent={split.awayTickets}
        leftLabel={split.awayLabel}
        rightLabel={split.homeLabel}
      />
      <SplitBar
        caption="Money"
        leftPercent={split.awayHandle}
        leftLabel={split.awayLabel}
        rightLabel={split.homeLabel}
      />
      {gap >= 1 && (
        <p className="pt-0.5 text-[11px] text-muted-foreground">
          <span className="font-semibold text-foreground">{formatPoints(gap, 0)} pts</span> more
          money than tickets on{' '}
          <span className="font-semibold text-foreground">{sharpSide}</span>
        </p>
      )}
    </div>
  );
}

function SplitBar({
  caption,
  leftPercent,
  leftLabel,
  rightLabel,
}: {
  caption: string;
  leftPercent: number;
  leftLabel: string;
  rightLabel: string;
}) {
  const left = Math.round(leftPercent);
  const right = 100 - left;

  return (
    <div>
      <div className="flex items-baseline justify-between text-[11px] leading-none">
        <span className="font-medium uppercase tracking-wide text-muted-foreground">{caption}</span>
        <span className="font-semibold tabular-nums text-foreground/70">
          {left}% / {right}%
        </span>
      </div>
      <div
        role="img"
        aria-label={`${caption}: ${left} percent on ${leftLabel}, ${right} percent on ${rightLabel}`}
        className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="bg-sky-500 transition-[width] duration-500 ease-out"
          style={{ width: `${left}%` }}
        />
        <div
          className="bg-violet-500 transition-[width] duration-500 ease-out"
          style={{ width: `${right}%` }}
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Market consensus                                                            */
/* -------------------------------------------------------------------------- */

interface ConsensusView {
  subject: string;
  /** Devigged sportsbook probability, 0-1. */
  bookProbability: number | null;
  /** Prediction market probability for the same outcome, 0-1. */
  marketProbability: number | null;
  /** Prediction market move over 24h, in probability points. */
  momentum: number | null;
  volumeUsd: number;
}

/**
 * Where the exchange disagrees with the book on the same outcome.
 *
 * The gap is the interesting number, not either price on its own: it is the
 * cleanest read on whether crowd money and sharp money have diverged.
 */
function Consensus({ consensus }: { consensus: ConsensusView }) {
  const { bookProbability, marketProbability, momentum, subject, volumeUsd } = consensus;

  if (bookProbability === null && marketProbability === null) {
    return <NoData>No pricing available</NoData>;
  }

  const gapPoints =
    bookProbability !== null && marketProbability !== null
      ? (marketProbability - bookProbability) * 100
      : null;

  return (
    <div className="mt-1.5 space-y-1">
      <p className="truncate text-[11px] font-medium text-muted-foreground">{subject}</p>

      <div className="flex items-baseline gap-2">
        <span className="text-lg font-bold leading-none tabular-nums text-foreground">
          {marketProbability !== null ? formatProbability(marketProbability) : '—'}
        </span>
        <span className="text-[11px] text-muted-foreground">market</span>
        {momentum !== null && Math.abs(momentum) >= 0.5 && (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums',
              momentum > 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400',
            )}
          >
            {momentum > 0 ? (
              <TrendingUp className="h-3 w-3" aria-hidden="true" />
            ) : (
              <TrendingDown className="h-3 w-3" aria-hidden="true" />
            )}
            {formatPoints(momentum)}
            <span className="sr-only"> points over 24 hours</span>
          </span>
        )}
      </div>

      <p className="text-[11px] tabular-nums text-muted-foreground">
        {bookProbability !== null ? (
          <>
            Book {formatProbability(bookProbability)}
            {gapPoints !== null && Math.abs(gapPoints) >= 0.5 && (
              <span className="font-semibold text-foreground"> · {formatPoints(gapPoints)} gap</span>
            )}
          </>
        ) : (
          'No book price'
        )}
      </p>

      {volumeUsd > 0 && (
        <p className="text-[11px] tabular-nums text-muted-foreground">
          {formatCompactUsd(volumeUsd)} in play
        </p>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Hype score                                                                  */
/* -------------------------------------------------------------------------- */

const RING_RADIUS = 24;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Cool to hot as the index climbs. The number carries the real information. */
function scoreTone(score: number): { stroke: string; text: string } {
  if (score >= 70) return { stroke: 'stroke-orange-500', text: 'text-orange-500' };
  if (score >= 55) return { stroke: 'stroke-amber-500', text: 'text-amber-500' };
  if (score >= 40) return { stroke: 'stroke-sky-500', text: 'text-sky-500' };
  return { stroke: 'stroke-slate-400', text: 'text-slate-400' };
}

function HypeScore({ score, rank }: { score: number; rank: number }) {
  const tone = scoreTone(score);
  const offset = RING_CIRCUMFERENCE * (1 - Math.min(Math.max(score, 0), 100) / 100);

  return (
    <div className="flex flex-col items-center gap-1">
      <div className="relative h-16 w-16">
        <svg
          viewBox="0 0 60 60"
          className="h-16 w-16 -rotate-90"
          role="img"
          aria-label={`Hype and Action Index ${score} out of 100, ranked ${rank}`}
        >
          <circle
            cx="30"
            cy="30"
            r={RING_RADIUS}
            fill="none"
            strokeWidth="5"
            className="stroke-muted"
          />
          <circle
            cx="30"
            cy="30"
            r={RING_RADIUS}
            fill="none"
            strokeWidth="5"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={offset}
            className={cn(
              tone.stroke,
              'transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none',
            )}
          />
        </svg>
        <span
          aria-hidden="true"
          className={cn(
            'absolute inset-0 flex items-center justify-center text-lg font-bold tabular-nums',
            tone.text,
          )}
        >
          {Math.round(score)}
        </span>
      </div>
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Hype
      </span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Shared bits                                                                 */
/* -------------------------------------------------------------------------- */

function MetricLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      <Icon className="h-3 w-3" aria-hidden="true" />
      {children}
    </p>
  );
}

function NoData({ children }: { children: ReactNode }) {
  return <p className="mt-1.5 text-xs italic text-muted-foreground/70">{children}</p>;
}

function EmptyState({ message, className }: { message?: string; className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border py-16 text-center',
        className,
      )}
    >
      <Activity className="h-8 w-8 text-muted-foreground/50" aria-hidden="true" />
      <p className="text-sm font-medium text-foreground">Nothing on the board</p>
      <p className="max-w-xs text-xs text-muted-foreground">
        {message ?? 'No tracked markets for this date and filter. Try another day or category.'}
      </p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Data shaping                                                                */
/* -------------------------------------------------------------------------- */

/** Two-way split view, or `null` when the item has no sportsbook coverage. */
function getSplitView(item: RankedActivityItem): SplitView | null {
  const sides = item.betting?.sides;
  if (!sides || !item.dataQuality.hasPublicSplits) return null;

  const away = sides[0];
  const home = sides[1];
  if (!away || !home) return null;

  return {
    awayLabel: away.label,
    homeLabel: home.label,
    awayTickets: away.split.ticketPercentage,
    awayHandle: away.split.handlePercentage,
    divergence: away.split.handlePercentage - away.split.ticketPercentage,
  };
}

/**
 * Line up the book and the exchange on the *same* outcome before comparing.
 *
 * `movement.current.fairProbability` is the devigged outright probability for
 * `referenceSide` (the home team for contests), and the prediction market's
 * first outcome is built for that same side, so the two are directly
 * comparable. Comparing a raw price against an exchange probability instead
 * would bake the book's hold into the gap.
 */
function getConsensusView(item: RankedActivityItem): ConsensusView {
  const primaryOutcome = item.prediction?.outcomes[0] ?? null;
  const homeParticipant = item.participants?.[1];

  return {
    subject: homeParticipant?.shortName ?? primaryOutcome?.label ?? 'Yes',
    bookProbability: item.betting?.movement.current.fairProbability ?? null,
    marketProbability: primaryOutcome?.probability ?? null,
    momentum: item.prediction?.momentum.change24h ?? null,
    volumeUsd: (item.betting?.totalHandleUsd ?? 0) + (item.prediction?.volume24hUsd ?? 0),
  };
}

/** Current handicap on the favourite, e.g. `BUF -6.5`. */
function getLineView(item: RankedActivityItem): string | null {
  const sides = item.betting?.sides;
  if (!sides || sides.length < 2) return null;

  const favourite = sides.find((side) => side.line !== null && side.line < 0);
  if (!favourite) return null;

  const abbreviation =
    item.participants?.find((participant) => favourite.label.startsWith(participant.shortName))
      ?.abbreviation ?? '';

  return `${abbreviation} ${formatHandicap(favourite.line)}`.trim();
}
