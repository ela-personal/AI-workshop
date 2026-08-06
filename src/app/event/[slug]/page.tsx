/**
 * Event detail.
 *
 * The leaderboard card is a summary; this page is where a ranking justifies
 * itself. It shows every scoring component with its raw measurement, the
 * weight applied, and the points contributed, so a reader can disagree with
 * the number on the evidence rather than on faith.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';

import type { ScoreComponent, SlateDate } from '@/lib/domain/types';
import {
  formatAmericanOdds,
  formatCompactUsd,
  formatHandicap,
  formatPoints,
  formatProbability,
  formatSlateDayTime,
} from '@/lib/format';
import { getScoredActivity } from '@/lib/services/leaderboard';
import { currentSlateDate, isValidSlateDate } from '@/lib/slate';
import { cn } from '@/lib/utils';

interface EventPageProps {
  params: { slug: string };
  searchParams: Record<string, string | string[] | undefined>;
}

/**
 * Accept the date only if it parses; a junk value falls back to today.
 *
 * A repeated `?date=` arrives as an array, so take the first entry rather than
 * stringifying the whole thing into an unparseable value.
 */
function resolveDate(raw: string | string[] | undefined): SlateDate {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && isValidSlateDate(value) ? value : currentSlateDate();
}

export async function generateMetadata({
  params,
  searchParams,
}: EventPageProps): Promise<Metadata> {
  const item = await getScoredActivity(params.slug, resolveDate(searchParams.date));
  if (!item) return { title: 'Market not found' };

  return {
    title: item.title,
    description: `Hype & Action Index ${Math.round(item.score)} — ${item.subtitle ?? item.title}.`,
  };
}

export default async function EventPage({ params, searchParams }: EventPageProps) {
  const date = resolveDate(searchParams.date);
  const item = await getScoredActivity(params.slug, date);

  // A slug that is not on this slate is a genuine 404 rather than an empty
  // shell, so crawlers and monitoring both see the right status.
  if (!item) notFound();

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6">
        <Link
          href={`/?date=${date}`}
          className="inline-flex items-center gap-1 rounded text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span aria-hidden="true">&larr;</span> Back to the board
        </Link>

        <header className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {item.category.replace(/-/g, ' ')}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground">{item.title}</h1>
            {item.subtitle && (
              <p className="mt-1 text-sm text-muted-foreground">{item.subtitle}</p>
            )}
            <p className="mt-2 text-sm text-muted-foreground">
              <time dateTime={item.startTime}>{formatSlateDayTime(item.startTime)}</time>
            </p>
          </div>

          <ScoreDial score={item.score} confidence={item.breakdown.confidence} />
        </header>

        <Section title="How this score was built">
          <ol className="divide-y divide-border/60">
            {item.breakdown.components.map((component) => (
              <ComponentRow key={component.key} component={component} />
            ))}
          </ol>
          <p className="mt-3 text-xs text-muted-foreground">
            Weights {item.breakdown.weightsVersion}. When an input is missing its weight is
            redistributed across the rest, and confidence drops to reflect it.
          </p>
        </Section>

        {item.betting ? (
          <Section title="Sportsbook">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              <Stat label="Total handle" value={formatCompactUsd(item.betting.totalHandleUsd)} />
              <Stat label="Tickets" value={item.betting.totalTickets.toLocaleString('en-US')} />
              <Stat label="Books" value={String(item.betting.bookmakerCount)} />
              <Stat label="Hold" value={formatPoints(item.betting.holdPercentage, 2) + '%'} />
            </dl>

            {/* A book can report aggregates with no priced sides attached; an
                empty <ul> would render as a stray bordered gap. */}
            {item.betting.sides.length > 0 ? (
              <ul className="mt-4 space-y-2">
                {item.betting.sides.map((side) => (
                  <li
                    key={side.key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2"
                  >
                    <span className="text-sm font-medium text-foreground">
                      {side.label}{' '}
                      <span className="font-mono text-xs text-muted-foreground">
                        {formatAmericanOdds(side.price.american)}
                      </span>
                    </span>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {formatPoints(side.split.ticketPercentage)}% tickets ·{' '}
                      {formatPoints(side.split.handlePercentage)}% handle
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">No priced sides reported.</p>
            )}

            <p className="mt-3 text-xs text-muted-foreground">
              Line moved from {formatHandicap(item.betting.movement.opening.line)} to{' '}
              {formatHandicap(item.betting.movement.current.line)} across{' '}
              {item.betting.movement.changeCount} change
              {item.betting.movement.changeCount === 1 ? '' : 's'}.
            </p>
          </Section>
        ) : (
          <Section title="Sportsbook">
            <p className="text-sm text-muted-foreground">
              No sportsbook prices this market. The index scored it on prediction market signals
              alone.
            </p>
          </Section>
        )}

        {item.prediction ? (
          <Section title="Prediction market">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              <Stat label="Volume (24h)" value={formatCompactUsd(item.prediction.volume24hUsd)} />
              <Stat
                label="24h change"
                value={formatPoints(item.prediction.momentum.change24h) + ' pts'}
              />
              <Stat
                label="Volatility"
                value={formatPoints(item.prediction.momentum.volatility24h) + ' pts'}
              />
              <Stat label="Liquidity" value={formatCompactUsd(item.prediction.liquidityUsd)} />
            </dl>

            {item.prediction.outcomes.length > 0 ? (
              <ul className="mt-4 space-y-2">
                {item.prediction.outcomes.map((outcome) => (
                  <li
                    key={outcome.key}
                    className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2"
                  >
                    <span className="text-sm font-medium text-foreground">{outcome.label}</span>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {formatProbability(outcome.probability, 1)}{' '}
                      <span className="text-foreground/50">
                        (was {formatProbability(outcome.probability24hAgo, 1)})
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">No outcomes listed.</p>
            )}
          </Section>
        ) : (
          <Section title="Prediction market">
            <p className="text-sm text-muted-foreground">
              No exchange lists this market. The index scored it on sportsbook signals alone.
            </p>
          </Section>
        )}

        <p className="mt-8 text-xs text-muted-foreground">
          Demonstration data generated deterministically per slate. Not betting advice.
        </p>
      </div>
    </main>
  );
}

/* -------------------------------------------------------------------------- */
/* Pieces                                                                      */
/* -------------------------------------------------------------------------- */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h2>
      <div className="rounded-lg border border-border/60 bg-card p-4">{children}</div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
        {value}
      </dd>
    </div>
  );
}

function ComponentRow({ component }: { component: ScoreComponent }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p
          className={cn(
            'text-sm font-medium',
            component.available ? 'text-foreground' : 'text-muted-foreground line-through',
          )}
        >
          {component.label}
        </p>
        <p className="text-xs text-muted-foreground">{component.detail}</p>
      </div>
      <div className="text-right">
        <p className="font-mono text-sm font-semibold tabular-nums text-foreground">
          +{formatPoints(component.contribution)}
        </p>
        <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {formatProbability(component.weight, 0)} weight
        </p>
      </div>
    </li>
  );
}

function ScoreDial({ score, confidence }: { score: number; confidence: number }) {
  return (
    <div className="shrink-0 rounded-lg border border-border/60 bg-card px-4 py-3 text-center">
      <p className="font-mono text-3xl font-bold tabular-nums leading-none text-foreground">
        {Math.round(score)}
      </p>
      <p className="mt-1 text-[11px] uppercase tracking-wide text-muted-foreground">Hype Index</p>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {formatProbability(confidence, 0)} confidence
      </p>
    </div>
  );
}
