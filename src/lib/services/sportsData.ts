/**
 * Sports data aggregator.
 *
 * This is the single read-path entry point the UI talks to. Today it is backed
 * by a deterministic mock generator; when the provider layer lands, only
 * `fetchUnifiedActivity` changes — every consumer keeps working because they
 * depend on `UnifiedActivityItem`, not on any provider's wire format.
 *
 * Contents:
 *   1. Configuration (weights, normalization constants)
 *   2. Public aggregator API
 *   3. The Hype & Action Index
 *   4. Mock data generator
 */

import {
  MARGIN_SIGMA,
  americanToDecimal,
  americanToImpliedProbability,
  applyHold,
  devig,
  holdPercentage,
  probabilityToAmerican,
  spreadToWinProbability,
} from '@/lib/domain/odds';
import type {
  ActivityCategory,
  ActivityScoreBreakdown,
  BettingMarketData,
  BettingSide,
  DataCoverage,
  IsoTimestamp,
  MarketType,
  Participant,
  PredictionMarketData,
  RankedActivityItem,
  ScoreComponent,
  ScoreComponentKey,
  ScoredActivityItem,
  SlateDate,
  UnifiedActivityItem,
} from '@/lib/domain/types';
import { formatCompactUsd } from '@/lib/format';
import { currentSlateDate } from '@/lib/slate';
import { clamp, logNormalize, roundTo, safeNumber, safeUnit } from '@/lib/utils/math';

/* ========================================================================== */
/* 1. Configuration                                                            */
/* ========================================================================== */

/**
 * TODO(dst): hardcoded EDT offset, correct for roughly March-November. Replace
 * with `date-fns-tz` (or `Temporal.ZonedDateTime` once stable) before shipping
 * a slate that crosses a DST boundary.
 */
const SLATE_UTC_OFFSET = '-04:00';

export const DEFAULT_LEADERBOARD_SIZE = 20;

/**
 * Weight profile for the index. Versioned because a score is only comparable
 * over time if you know which weights produced it — store this alongside every
 * persisted score.
 */
export const SCORING_WEIGHTS = {
  version: 'v1.0.0',
  /** Total money in play: sportsbook handle + prediction market volume. */
  volume: 0.4,
  /** Handle% minus ticket% — money disagreeing with the crowd. */
  sharpDivergence: 0.3,
  /** Line movement, or prediction market volatility. */
  movement: 0.3,
} as const;

/**
 * Saturation constants.
 *
 * These map raw measurements onto 0-1 against fixed reference points, which
 * makes a score self-contained: one item can be scored without knowing the rest
 * of the slate. That independence is what lets a scored slate be cached once
 * and then re-filtered per request.
 *
 * The trade-off is that a quiet Tuesday produces uniformly low scores, and the
 * top of the scale is unreachable without every signal maxing out at once.
 * Layering within-slate percentile normalization for display is the fix; see
 * `docs/hype-index.md`.
 */
/** $50k of combined volume reads as 0; $50M reads as 1. */
const VOLUME_FLOOR_USD = 50_000;
const VOLUME_CEILING_USD = 50_000_000;
/** A 25-point handle/ticket gap is a maximal sharp signal. */
const DIVERGENCE_SATURATION_PTS = 25;
/** 3 points of handicap movement is maximal (scaled per sport below). */
const HANDICAP_MOVE_SATURATION_PTS = 3;
/** 12 points of implied-probability movement is maximal. */
const PROBABILITY_MOVE_SATURATION_PTS = 12;
/** An 8-point trailing-24h standard deviation is maximal volatility. */
const PM_VOLATILITY_SATURATION_PTS = 8;

/**
 * Handicap movement means different things in different sports: half a goal in
 * the Premier League is a bigger deal than half a point in the NBA. Divide the
 * observed move by these before comparing to `HANDICAP_MOVE_SATURATION_PTS`.
 */
const HANDICAP_SCALE: Record<ActivityCategory, number> = {
  nfl: 1,
  nba: 1,
  epl: 0.25,
  politics: 1,
  'pop-culture': 1,
};

/* ========================================================================== */
/* 2. Public aggregator API                                                    */
/* ========================================================================== */

export interface ActivityQuery {
  /** Slate to load, `YYYY-MM-DD` in `SLATE_TIMEZONE`. Defaults to today. */
  date?: SlateDate;
  /** Restrict to these verticals. Defaults to all. */
  categories?: ActivityCategory[];
}

/**
 * Load every tracked item for a slate, merged into the canonical shape.
 *
 * The real implementation will fan out across the provider registry with
 * `Promise.allSettled` (so one dead API degrades rather than fails the page),
 * join sportsbook events to prediction markets via `domain/matching/resolve`,
 * and read from the snapshot tables rather than hitting providers inline.
 */
export async function fetchUnifiedActivity(
  query: ActivityQuery = {},
): Promise<UnifiedActivityItem[]> {
  const date = query.date ?? currentSlateDate();
  const items = generateMockActivity({ date });

  if (!query.categories || query.categories.length === 0) return items;

  const allowed = new Set(query.categories);
  return items.filter((item) => allowed.has(item.category));
}

/**
 * Attach the index to each item without ordering them.
 *
 * Split out from ranking because a score depends only on the item itself, so a
 * scored slate can be cached once per day and then filtered and sorted per
 * request for free. See `services/leaderboard`.
 */
export function scoreActivityItems(
  items: readonly UnifiedActivityItem[],
): ScoredActivityItem[] {
  return items.map((item) => {
    const breakdown = explainActivityScore(item);
    return { ...item, score: breakdown.score, breakdown };
  });
}

export type ScoredComparator = (a: ScoredActivityItem, b: ScoredActivityItem) => number;

/** Default ordering: the blended index, highest first. */
export const compareByScore: ScoredComparator = (a, b) => b.score - a.score;

/**
 * Read one scoring component's raw, pre-normalization value.
 *
 * Returns `-1` when the input was missing so items with no coverage sink below
 * items that genuinely measured zero. Every raw value here is non-negative
 * (USD, or absolute percentage points), so the sentinel cannot collide.
 */
export function componentValue(item: ScoredActivityItem, key: ScoreComponentKey): number {
  const component = item.breakdown?.components?.find((entry) => entry.key === key);
  if (!component || !component.available) return -1;
  return safeNumber(component.raw);
}

/** Order by a single signal, falling back to the blended index on ties. */
export function compareByComponent(key: ScoreComponentKey): ScoredComparator {
  return (a, b) => componentValue(b, key) - componentValue(a, key) || compareByScore(a, b);
}

/**
 * Sort scored items and assign 1-based ranks.
 *
 * `id` breaks any remaining tie so the order is total and stable: two items
 * with identical signals must not swap places between requests, or pagination
 * and rank badges would flicker.
 */
export function rankScoredItems(
  items: readonly ScoredActivityItem[],
  limit = DEFAULT_LEADERBOARD_SIZE,
  comparator: ScoredComparator = compareByScore,
): RankedActivityItem[] {
  // Copy before sorting. `Array.prototype.sort` mutates in place, and this
  // array may be a cached value shared by every concurrent request.
  return [...items]
    .sort((a, b) => comparator(a, b) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((item, index) => ({ ...item, rank: index + 1 }));
}

/** Score, sort descending, and assign 1-based ranks. */
export function rankActivityItems(
  items: readonly UnifiedActivityItem[],
  limit = DEFAULT_LEADERBOARD_SIZE,
): RankedActivityItem[] {
  return rankScoredItems(scoreActivityItems(items), limit);
}

/** Fetch a single item for the detail route. */
export async function getActivityById(
  id: string,
  query: ActivityQuery = {},
): Promise<UnifiedActivityItem | null> {
  const items = await fetchUnifiedActivity(query);
  return items.find((item) => item.id === id || item.slug === id) ?? null;
}

/* ========================================================================== */
/* 3. The Hype & Action Index                                                  */
/* ========================================================================== */

/**
 * The headline number: a 0-100 Hype & Action Index for a single item.
 *
 * 40% total volume, 30% sharp money divergence, 30% movement/volatility. Pure
 * and synchronous — no I/O, no clock, no randomness — so it is trivially unit
 * testable and safe to call during render.
 */
export function calculateActivityScore(item: UnifiedActivityItem): number {
  return explainActivityScore(item).score;
}

/**
 * The same calculation, with every intermediate value retained so the UI can
 * show *why* something ranked where it did.
 *
 * Missing inputs are handled by redistributing their weight across the
 * components that do have data, rather than scoring them as zero. Without this,
 * an election market — which has no ticket/handle splits anywhere — would be
 * capped at 70 and could never out-rank a sleepy NFL game. `confidence` records
 * how much of the model was actually backed by data.
 */
export function explainActivityScore(item: UnifiedActivityItem): ActivityScoreBreakdown {
  const drafts = [volumeComponent(item), sharpDivergenceComponent(item), movementComponent(item)];

  const availableWeight = drafts
    .filter((draft) => draft.available)
    .reduce((sum, draft) => sum + SCORING_WEIGHTS[draft.key], 0);

  const rescale = availableWeight > 0 ? 1 / availableWeight : 0;

  const components: ScoreComponent[] = drafts.map((draft) => {
    const weight = draft.available ? SCORING_WEIGHTS[draft.key] * rescale : 0;
    return {
      ...draft,
      weight: roundTo(weight, 4),
      contribution: roundTo(draft.normalized * weight * 100, 2),
    };
  });

  const score = components.reduce((sum, component) => sum + component.contribution, 0);

  return {
    score: roundTo(clamp(score, 0, 100), 1),
    components,
    confidence: roundTo(availableWeight, 3),
    weightsVersion: SCORING_WEIGHTS.version,
  };
}

/** A component before its final weight and contribution are known. */
type ComponentDraft = Omit<ScoreComponent, 'weight' | 'contribution'>;

/**
 * Component 1 — total volume (40%).
 *
 * Sportsbook handle and prediction market volume are summed rather than scored
 * separately: they measure the same underlying thing (dollars committed to an
 * opinion) and most items only have one of the two.
 */
function volumeComponent(item: UnifiedActivityItem): ComponentDraft {
  const handleUsd = safeNumber(item.betting?.totalHandleUsd ?? 0);
  const predictionUsd = safeNumber(item.prediction?.volume24hUsd ?? 0);
  const totalUsd = handleUsd + predictionUsd;

  return {
    key: 'volume',
    label: 'Total volume',
    raw: Math.round(totalUsd),
    unit: 'usd',
    detail: describeVolume(handleUsd, predictionUsd),
    normalized: safeUnit(logNormalize(totalUsd, VOLUME_FLOOR_USD, VOLUME_CEILING_USD)),
    available: totalUsd > 0,
  };
}

/**
 * Component 2 — sharp money divergence (30%).
 *
 * The widest handle-vs-ticket gap across the market's sides. On a two-way
 * market the gap is symmetric, so the max is just the gap; taking the max keeps
 * the function correct for three-way and multi-outcome props too.
 */
function sharpDivergenceComponent(item: UnifiedActivityItem): ComponentDraft {
  const sides = item.betting?.sides ?? [];

  let widest = 0;
  let widestSide: BettingSide | null = null;
  let sawSplit = false;

  for (const side of sides) {
    // `split` is required by the type, but this data crosses a provider
    // boundary and a cache: a book that stops publishing splits mid-season
    // yields sides without one, and reading through would throw during render.
    const split = side?.split;
    if (!split) continue;

    const gap = Math.abs(safeNumber(split.handlePercentage) - safeNumber(split.ticketPercentage));
    sawSplit = true;
    if (gap > widest) {
      widest = gap;
      widestSide = side;
    }
  }

  const available = (item.dataQuality?.hasPublicSplits ?? false) && sawSplit;

  return {
    key: 'sharpDivergence',
    label: 'Sharp money divergence',
    raw: roundTo(widest, 1),
    unit: 'pts',
    detail: describeDivergence(widest, widestSide),
    normalized: safeUnit(widest / DIVERGENCE_SATURATION_PTS),
    available,
  };
}

/**
 * Component 3 — movement and volatility (30%).
 *
 * Three measures of the same idea, in whichever forms are available: how far
 * the handicap moved, how far the sportsbook's implied probability moved, and
 * how much the prediction market's price has been bouncing around. We take the
 * strongest rather than the average — an item is interesting if *any* of these
 * is screaming, and averaging would let missing measures dilute a real signal.
 */
function movementComponent(item: UnifiedActivityItem): ComponentDraft {
  const candidates: Array<{ normalized: number; raw: number; unit: string; detail: string }> = [];

  const movement = item.betting?.movement;
  if (movement?.opening && movement.current) {
    const { opening, current } = movement;

    if (typeof opening.line === 'number' && typeof current.line === 'number') {
      const delta = Math.abs(current.line - opening.line);
      // An unrecognized category (a league added upstream before this map was
      // updated) would otherwise divide by `undefined` and produce NaN.
      const scale = HANDICAP_SCALE[item.category] ?? 1;
      candidates.push({
        normalized: delta / scale / HANDICAP_MOVE_SATURATION_PTS,
        raw: roundTo(delta, 2),
        unit: 'pts',
        detail: `Line moved ${formatDelta(current.line - opening.line)} from ${formatSigned(
          opening.line,
        )} to ${formatSigned(current.line)}`,
      });
    }

    const probDelta =
      Math.abs(safeNumber(current.fairProbability) - safeNumber(opening.fairProbability)) * 100;
    candidates.push({
      normalized: probDelta / PROBABILITY_MOVE_SATURATION_PTS,
      raw: roundTo(probDelta, 1),
      unit: 'prob-pts',
      detail: `Implied probability moved ${roundTo(probDelta, 1)} pts since open`,
    });
  }

  const momentum = item.prediction?.momentum;
  if (momentum) {
    const volatility = safeNumber(momentum.volatility24h);
    const change24h = safeNumber(momentum.change24h);

    candidates.push({
      normalized: volatility / PM_VOLATILITY_SATURATION_PTS,
      raw: roundTo(volatility, 1),
      unit: 'prob-pts',
      detail: `Prediction market 24h volatility of ${roundTo(volatility, 1)} pts`,
    });
    candidates.push({
      normalized: Math.abs(change24h) / PROBABILITY_MOVE_SATURATION_PTS,
      raw: roundTo(Math.abs(change24h), 1),
      unit: 'prob-pts',
      detail: `Prediction market price moved ${formatDelta(roundTo(change24h, 1))} pts in 24h`,
    });
  }

  if (candidates.length === 0) {
    return {
      key: 'movement',
      label: 'Line movement & volatility',
      raw: 0,
      unit: 'pts',
      detail: 'No movement history available',
      normalized: 0,
      available: false,
    };
  }

  const strongest = candidates.reduce((best, next) =>
    safeUnit(next.normalized) > safeUnit(best.normalized) ? next : best,
  );

  return {
    key: 'movement',
    label: 'Line movement & volatility',
    raw: safeNumber(strongest.raw),
    unit: strongest.unit,
    detail: strongest.detail,
    normalized: safeUnit(strongest.normalized),
    available: true,
  };
}

function describeVolume(handleUsd: number, predictionUsd: number): string {
  const parts: string[] = [];
  if (handleUsd > 0) parts.push(`${formatCompactUsd(handleUsd)} sportsbook handle`);
  if (predictionUsd > 0) {
    parts.push(`${formatCompactUsd(predictionUsd)} prediction market volume (24h)`);
  }
  return parts.length > 0 ? parts.join(' + ') : 'No volume reported';
}

function describeDivergence(gap: number, side: BettingSide | null): string {
  if (!side) return 'No public split data';
  const direction =
    side.split.handlePercentage > side.split.ticketPercentage ? 'money on' : 'money off';
  return `${roundTo(gap, 1)} pt gap — ${direction} ${side.label} (${roundTo(
    side.split.handlePercentage,
    0,
  )}% handle vs ${roundTo(side.split.ticketPercentage, 0)}% tickets)`;
}

/* ========================================================================== */
/* 4. Mock data generator                                                      */
/* ========================================================================== */

export interface MockActivityOptions {
  /** Slate to generate. Also seeds the RNG so a given day is reproducible. */
  date?: SlateDate;
  /** Explicit seed override, mainly for tests. */
  seed?: number;
  /** Truncate the output. Defaults to all 30 fixtures. */
  count?: number;
}

/**
 * Build 30 plausible items across the NFL, NBA, Premier League, and
 * political/pop-culture prediction markets.
 *
 * Deterministic by design: the RNG is seeded from the slate date, so the server
 * render and the client hydration produce byte-identical output, and test
 * snapshots stay stable. Values are internally consistent rather than
 * independently random — prices are derived from the handicap, the prediction
 * market price tracks the sportsbook's devigged number with a small
 * disagreement, and lines move *toward* the side holding the money. Without
 * that coupling the index would be scoring noise and every signal would look
 * equally strong.
 */
export function generateMockActivity(options: MockActivityOptions = {}): UnifiedActivityItem[] {
  const date = options.date ?? currentSlateDate();
  const rng = createRng(options.seed ?? hashString(date));
  const items: UnifiedActivityItem[] = [];

  for (const profile of LEAGUE_PROFILES) {
    for (let i = 0; i + 1 < profile.teams.length; i += 2) {
      const awayTeam = profile.teams[i];
      const homeTeam = profile.teams[i + 1];
      if (!awayTeam || !homeTeam) continue;

      const away = toParticipant(profile.category, awayTeam, rng);
      const home = toParticipant(profile.category, homeTeam, rng);
      items.push(buildContestItem(rng, profile, away, home, date));
    }
  }

  for (const fixture of PREDICTION_FIXTURES) {
    items.push(buildPredictionOnlyItem(rng, fixture, date));
  }

  return options.count ? items.slice(0, options.count) : items;
}

/* --- Fixtures ------------------------------------------------------------- */

/** `[abbreviation, full name, short name]`. */
type TeamTuple = readonly [string, string, string];

interface LeagueProfile {
  category: ActivityCategory;
  marketType: MarketType;
  /** Margin-of-victory dispersion, for handicap-to-probability conversion. */
  sigma: number;
  /** Absolute handicap range and tick size. */
  spreadRange: readonly [number, number];
  spreadStep: number;
  /** Sportsbook handle range, USD. Sampled log-uniformly for a realistic tail. */
  handleRange: readonly [number, number];
  /** Prediction market 24h volume range, USD. */
  predictionVolumeRange: readonly [number, number];
  /** Probability that an exchange lists this contest at all. */
  predictionCoverage: number;
  /** Candidate start hours, local to `SLATE_TIMEZONE`. */
  /** Non-empty: a league without a kickoff window cannot produce a slate. */
  startHours: readonly [number, ...number[]];
  bookmakerRange: readonly [number, number];
  teams: readonly TeamTuple[];
}

const NFL_TEAMS: readonly TeamTuple[] = [
  ['KC', 'Kansas City Chiefs', 'Chiefs'],
  ['BUF', 'Buffalo Bills', 'Bills'],
  ['PHI', 'Philadelphia Eagles', 'Eagles'],
  ['SF', 'San Francisco 49ers', '49ers'],
  ['DAL', 'Dallas Cowboys', 'Cowboys'],
  ['BAL', 'Baltimore Ravens', 'Ravens'],
  ['DET', 'Detroit Lions', 'Lions'],
  ['MIA', 'Miami Dolphins', 'Dolphins'],
  ['GB', 'Green Bay Packers', 'Packers'],
  ['CIN', 'Cincinnati Bengals', 'Bengals'],
  ['HOU', 'Houston Texans', 'Texans'],
  ['NYJ', 'New York Jets', 'Jets'],
  ['LAR', 'Los Angeles Rams', 'Rams'],
  ['MIN', 'Minnesota Vikings', 'Vikings'],
  ['PIT', 'Pittsburgh Steelers', 'Steelers'],
  ['JAX', 'Jacksonville Jaguars', 'Jaguars'],
];

const NBA_TEAMS: readonly TeamTuple[] = [
  ['BOS', 'Boston Celtics', 'Celtics'],
  ['DEN', 'Denver Nuggets', 'Nuggets'],
  ['LAL', 'Los Angeles Lakers', 'Lakers'],
  ['GSW', 'Golden State Warriors', 'Warriors'],
  ['MIL', 'Milwaukee Bucks', 'Bucks'],
  ['PHX', 'Phoenix Suns', 'Suns'],
  ['NYK', 'New York Knicks', 'Knicks'],
  ['DAL', 'Dallas Mavericks', 'Mavericks'],
  ['PHI', 'Philadelphia 76ers', '76ers'],
  ['MIA', 'Miami Heat', 'Heat'],
  ['OKC', 'Oklahoma City Thunder', 'Thunder'],
  ['MIN', 'Minnesota Timberwolves', 'Timberwolves'],
  ['CLE', 'Cleveland Cavaliers', 'Cavaliers'],
  ['SAC', 'Sacramento Kings', 'Kings'],
  ['LAC', 'LA Clippers', 'Clippers'],
  ['IND', 'Indiana Pacers', 'Pacers'],
];

const EPL_TEAMS: readonly TeamTuple[] = [
  ['MCI', 'Manchester City', 'Man City'],
  ['ARS', 'Arsenal', 'Arsenal'],
  ['LIV', 'Liverpool', 'Liverpool'],
  ['MUN', 'Manchester United', 'Man United'],
  ['CHE', 'Chelsea', 'Chelsea'],
  ['TOT', 'Tottenham Hotspur', 'Spurs'],
  ['NEW', 'Newcastle United', 'Newcastle'],
  ['AVL', 'Aston Villa', 'Villa'],
  ['BHA', 'Brighton & Hove Albion', 'Brighton'],
  ['WHU', 'West Ham United', 'West Ham'],
  ['EVE', 'Everton', 'Everton'],
  ['FUL', 'Fulham', 'Fulham'],
  ['CRY', 'Crystal Palace', 'Palace'],
  ['BRE', 'Brentford', 'Brentford'],
  ['WOL', 'Wolverhampton Wanderers', 'Wolves'],
  ['NFO', 'Nottingham Forest', 'Forest'],
];

const LEAGUE_PROFILES: readonly LeagueProfile[] = [
  {
    category: 'nfl',
    marketType: 'spread',
    sigma: MARGIN_SIGMA.nfl,
    spreadRange: [1, 14],
    spreadStep: 0.5,
    handleRange: [1_500_000, 45_000_000],
    predictionVolumeRange: [150_000, 5_000_000],
    predictionCoverage: 0.9,
    startHours: [13, 16, 20],
    bookmakerRange: [9, 16],
    teams: NFL_TEAMS,
  },
  {
    category: 'nba',
    marketType: 'spread',
    sigma: MARGIN_SIGMA.nba,
    spreadRange: [1, 13.5],
    spreadStep: 0.5,
    handleRange: [350_000, 9_000_000],
    predictionVolumeRange: [40_000, 900_000],
    predictionCoverage: 0.6,
    startHours: [19, 20, 21, 22],
    bookmakerRange: [8, 14],
    teams: NBA_TEAMS,
  },
  {
    category: 'epl',
    marketType: 'spread',
    sigma: MARGIN_SIGMA.epl,
    spreadRange: [0.25, 2.5],
    spreadStep: 0.25,
    handleRange: [200_000, 6_000_000],
    predictionVolumeRange: [30_000, 1_200_000],
    predictionCoverage: 0.5,
    startHours: [7, 9, 10, 12],
    bookmakerRange: [10, 18],
    teams: EPL_TEAMS,
  },
];

interface PredictionFixture {
  category: Extract<ActivityCategory, 'politics' | 'pop-culture'>;
  slug: string;
  question: string;
  subtitle: string;
  /** Rough current consensus, before noise is applied. */
  anchorProbability: number;
  volumeRange: readonly [number, number];
  /** Baseline choppiness of this market, in probability points. */
  volatilityBase: number;
  tags: string[];
}

const PREDICTION_FIXTURES: readonly PredictionFixture[] = [
  {
    category: 'politics',
    slug: 'fomc-rate-cut',
    question: 'Will the Fed cut rates at the next FOMC meeting?',
    subtitle: 'Resolves on the FOMC statement release',
    anchorProbability: 0.62,
    volumeRange: [4_000_000, 38_000_000],
    volatilityBase: 3.2,
    tags: ['macro', 'high-liquidity'],
  },
  {
    category: 'politics',
    slug: 'budget-bill-before-recess',
    question: 'Will the House pass the budget bill before recess?',
    subtitle: 'Resolves on the recorded floor vote',
    anchorProbability: 0.41,
    volumeRange: [900_000, 12_000_000],
    volatilityBase: 5.4,
    tags: ['legislative'],
  },
  {
    category: 'politics',
    slug: 'oh-06-special-election',
    question: 'Will the incumbent party hold the OH-06 special election?',
    subtitle: 'Resolves when the race is called by AP',
    anchorProbability: 0.55,
    volumeRange: [600_000, 8_000_000],
    volatilityBase: 4.1,
    tags: ['election'],
  },
  {
    category: 'pop-culture',
    slug: 'dune-three-opening-weekend',
    question: 'Will Dune: Part Three open above $100M domestic?',
    subtitle: 'Resolves on Monday studio estimates',
    anchorProbability: 0.68,
    volumeRange: [200_000, 3_500_000],
    volatilityBase: 2.6,
    tags: ['box-office'],
  },
  {
    category: 'pop-culture',
    slug: 'stadium-tour-announcement',
    question: 'Will a new stadium tour be announced before July?',
    subtitle: 'Resolves on official artist announcement',
    anchorProbability: 0.33,
    volumeRange: [120_000, 2_200_000],
    volatilityBase: 6.8,
    tags: ['music', 'rumor-driven'],
  },
  {
    category: 'pop-culture',
    slug: 'emmys-best-drama',
    question: 'Will Severance win Best Drama at the Emmys?',
    subtitle: 'Resolves on the awards ceremony',
    anchorProbability: 0.47,
    volumeRange: [150_000, 2_800_000],
    volatilityBase: 3.9,
    tags: ['awards'],
  },
];

/* --- Builders ------------------------------------------------------------- */

function buildContestItem(
  rng: Rng,
  profile: LeagueProfile,
  away: Participant,
  home: Participant,
  slateDate: SlateDate,
): UnifiedActivityItem {
  const startHour = pick(rng, profile.startHours);
  const startTime = toIsoTimestamp(slateDate, startHour, pick(rng, [0, 5, 10, 30, 45]));
  // Simulate an observation taken three hours before kickoff, so the item has a
  // plausible "open vs. now" window without depending on the real clock.
  const observedAtMs = new Date(startTime).getTime() - 3 * 60 * 60 * 1000;
  const lastUpdated = new Date(observedAtMs).toISOString();

  // Handicap, from the home team's perspective: negative means home is favored.
  const magnitude = roundToStep(
    randBetween(rng, profile.spreadRange[0], profile.spreadRange[1]),
    profile.spreadStep,
  );
  const homeIsFavorite = rng() < 0.6; // home-field advantage shows up in the lines
  const currentHomeLine = homeIsFavorite ? -magnitude : magnitude;

  // Public money piles onto favorites; the split is expressed for the home side.
  const ticketsOnFavorite = clamp(randNormal(rng, 66, 9), 52, 90);
  const ticketHome = homeIsFavorite ? ticketsOnFavorite : 100 - ticketsOnFavorite;

  // ~30% of the slate carries a genuine sharp signal; the rest is noise.
  const isSharpGame = rng() < 0.3;
  const gap = isSharpGame ? randBetween(rng, 9, 22) : randBetween(rng, 0.5, 6);
  const moneyOpposesPublic = rng() < 0.8;
  const publicOnHome = ticketHome >= 50;
  const handleShiftsToHome = publicOnHome ? !moneyOpposesPublic : moneyOpposesPublic;
  const handleHome = clamp(handleShiftsToHome ? ticketHome + gap : ticketHome - gap, 3, 97);

  // The line moves toward the money, not toward the tickets. Bigger divergence
  // implies a bigger move, which is what makes reverse line movement detectable.
  const moveMagnitude = roundToStep(
    (randBetween(rng, 0, 1.2) + (gap / DIVERGENCE_SATURATION_PTS) * randBetween(rng, 0, 2.4)) *
      HANDICAP_SCALE[profile.category],
    profile.spreadStep,
  );
  const moveSign = handleHome > ticketHome ? -1 : 1; // money on home => home line shortens
  const openingHomeLine = roundToStep(currentHomeLine - moveSign * moveMagnitude, profile.spreadStep);

  // Outright win probabilities implied by the handicap at each capture point.
  const openingFairHome = spreadToWinProbability(openingHomeLine, profile.sigma);
  const currentFairHome = spreadToWinProbability(currentHomeLine, profile.sigma);

  // Spread markets are priced near even money on each side; the book takes its
  // hold in the price, not in the handicap.
  const hold = randBetween(rng, 4, 5.4);
  const homeCoverImplied = clamp(applyHold(0.5, hold) + randBetween(rng, -0.03, 0.03), 0.4, 0.62);
  const awayCoverImplied = applyHold(1, hold) - homeCoverImplied;
  const [awayFair, homeFair] = devig([awayCoverImplied, homeCoverImplied]);

  const totalHandleUsd = randLogUniform(rng, profile.handleRange[0], profile.handleRange[1]);
  const averageBetUsd = randBetween(rng, 45, 210);

  const awayLine = -currentHomeLine;
  const awaySide: BettingSide = {
    key: 'away',
    label: `${away.shortName} ${formatSigned(awayLine)}`,
    line: awayLine,
    price: buildPrice(awayCoverImplied, awayFair),
    split: {
      ticketPercentage: roundTo(100 - ticketHome, 1),
      handlePercentage: roundTo(100 - handleHome, 1),
    },
  };
  const homeSide: BettingSide = {
    key: 'home',
    label: `${home.shortName} ${formatSigned(currentHomeLine)}`,
    line: currentHomeLine,
    price: buildPrice(homeCoverImplied, homeFair),
    split: {
      ticketPercentage: roundTo(ticketHome, 1),
      handlePercentage: roundTo(handleHome, 1),
    },
  };
  const sides: BettingSide[] = [awaySide, homeSide];

  const betting: BettingMarketData = {
    provider: 'mock',
    marketType: profile.marketType,
    bookmakerCount: randInt(rng, profile.bookmakerRange[0], profile.bookmakerRange[1]),
    sides,
    movement: {
      referenceSide: 'home',
      opening: {
        line: openingHomeLine,
        american: probabilityToAmerican(applyHold(0.5, hold)),
        fairProbability: roundTo(openingFairHome, 4),
        capturedAt: new Date(observedAtMs - 46 * 60 * 60 * 1000).toISOString(),
      },
      current: {
        line: currentHomeLine,
        american: homeSide.price.american,
        fairProbability: roundTo(currentFairHome, 4),
        capturedAt: lastUpdated,
      },
      changeCount: randInt(rng, 1, moveMagnitude > 1 ? 14 : 5),
    },
    totalHandleUsd: Math.round(totalHandleUsd),
    totalTickets: Math.round(totalHandleUsd / averageBetUsd),
    holdPercentage: holdPercentage([awayCoverImplied, homeCoverImplied]),
    lastUpdated,
  };

  const prediction =
    rng() < profile.predictionCoverage
      ? buildContestPredictionMarket(rng, profile, away, home, {
          currentFairHome,
          openingFairHome,
          lastUpdated,
        })
      : null;

  const tags = buildContestTags(rng, startHour, profile.category);

  return {
    id: `${profile.category}:${slateDate}:${away.abbreviation}-${home.abbreviation}`,
    slug: `${profile.category}-${away.abbreviation}-${home.abbreviation}-${slateDate}`.toLowerCase(),
    category: profile.category,
    kind: 'game',
    title: `${away.shortName} @ ${home.shortName}`,
    subtitle: `${away.name} at ${home.name}`,
    participants: [away, home],
    startTime,
    slateDate,
    status: 'scheduled',
    betting,
    prediction,
    tags,
    dataQuality: buildCoverage(betting, prediction),
    updatedAt: lastUpdated,
  };
}

/**
 * A prediction market attached to a contest. Its price tracks the sportsbook's
 * devigged number with a small disagreement, which is realistic and makes the
 * cross-market gap signal meaningful once it is added to the index.
 */
function buildContestPredictionMarket(
  rng: Rng,
  profile: LeagueProfile,
  away: Participant,
  home: Participant,
  context: { currentFairHome: number; openingFairHome: number; lastUpdated: IsoTimestamp },
): PredictionMarketData {
  const disagreement = randNormal(rng, 0, 0.022);
  const probability = clamp(context.currentFairHome + disagreement, 0.03, 0.97);
  const probability24hAgo = clamp(context.openingFairHome + randNormal(rng, 0, 0.02), 0.03, 0.97);
  const change24h = (probability - probability24hAgo) * 100;

  const volume24hUsd = randLogUniform(
    rng,
    profile.predictionVolumeRange[0],
    profile.predictionVolumeRange[1],
  );
  const spread = randBetween(rng, 0.3, 2.2);

  return {
    provider: 'polymarket',
    marketId: `mock-${profile.category}-${away.abbreviation}-${home.abbreviation}`.toLowerCase(),
    question: `Will the ${home.shortName} beat the ${away.shortName}?`,
    url: `https://polymarket.com/event/mock-${away.abbreviation}-${home.abbreviation}`.toLowerCase(),
    outcomes: [
      buildOutcome('yes', home.shortName, probability, probability24hAgo, spread),
      buildOutcome('no', away.shortName, 1 - probability, 1 - probability24hAgo, spread),
    ],
    volume24hUsd: Math.round(volume24hUsd),
    totalVolumeUsd: Math.round(volume24hUsd * randBetween(rng, 2.5, 11)),
    liquidityUsd: Math.round(volume24hUsd * randBetween(rng, 0.06, 0.24)),
    spread: roundTo(spread, 2),
    momentum: buildMomentum(rng, change24h, 1.8),
    lastUpdated: context.lastUpdated,
  };
}

function buildPredictionOnlyItem(
  rng: Rng,
  fixture: PredictionFixture,
  slateDate: SlateDate,
): UnifiedActivityItem {
  const startTime = toIsoTimestamp(slateDate, 17, 0);
  const lastUpdated = new Date(new Date(startTime).getTime() - 90 * 60 * 1000).toISOString();

  const probability = clamp(fixture.anchorProbability + randNormal(rng, 0, 0.05), 0.04, 0.96);
  const change24h = randNormal(rng, 0, fixture.volatilityBase);
  const probability24hAgo = clamp(probability - change24h / 100, 0.02, 0.98);

  const volume24hUsd = randLogUniform(rng, fixture.volumeRange[0], fixture.volumeRange[1]);
  const spread = randBetween(rng, 0.2, 1.6);

  const prediction: PredictionMarketData = {
    provider: 'polymarket',
    marketId: `mock-${fixture.slug}`,
    question: fixture.question,
    url: `https://polymarket.com/event/${fixture.slug}`,
    outcomes: [
      buildOutcome('yes', 'Yes', probability, probability24hAgo, spread),
      buildOutcome('no', 'No', 1 - probability, 1 - probability24hAgo, spread),
    ],
    volume24hUsd: Math.round(volume24hUsd),
    totalVolumeUsd: Math.round(volume24hUsd * randBetween(rng, 4, 22)),
    liquidityUsd: Math.round(volume24hUsd * randBetween(rng, 0.08, 0.3)),
    spread: roundTo(spread, 2),
    momentum: buildMomentum(rng, change24h, fixture.volatilityBase),
    lastUpdated,
  };

  return {
    id: `${fixture.category}:${slateDate}:${fixture.slug}`,
    slug: `${fixture.slug}-${slateDate}`,
    category: fixture.category,
    kind: 'event',
    title: fixture.question,
    subtitle: fixture.subtitle,
    startTime,
    slateDate,
    status: 'scheduled',
    // No regulated US sportsbook prices these markets, so there is no handle,
    // no ticket count, and no split to divide. The scorer re-weights around it.
    betting: null,
    prediction,
    tags: [...fixture.tags, 'prediction-market'],
    dataQuality: buildCoverage(null, prediction),
    updatedAt: lastUpdated,
  };
}

function buildOutcome(
  key: 'yes' | 'no',
  label: string,
  probability: number,
  probability24hAgo: number,
  spread: number,
) {
  const half = spread / 200; // spread is in probability points; halve and rescale to 0-1
  return {
    key,
    label,
    probability: roundTo(probability, 4),
    probability24hAgo: roundTo(probability24hAgo, 4),
    bestBid: roundTo(clamp(probability - half, 0.01, 0.99), 4),
    bestAsk: roundTo(clamp(probability + half, 0.01, 0.99), 4),
  };
}

/**
 * Derive a momentum profile from a 24h change. Volatility is correlated with
 * the net move — a market that ended 8 points higher got there by being choppy —
 * plus a floor so quiet markets are not exactly zero.
 */
function buildMomentum(rng: Rng, change24h: number, volatilityBase: number) {
  const volatility24h = clamp(
    volatilityBase * randBetween(rng, 0.5, 1.3) + Math.abs(change24h) * randBetween(rng, 0.2, 0.5),
    0.2,
    30,
  );

  // Recent windows are fractions of the daily move, with their own noise.
  const change6h = change24h * randBetween(rng, 0.2, 0.7) + randNormal(rng, 0, volatility24h * 0.2);
  const change1h = change6h * randBetween(rng, 0.1, 0.5) + randNormal(rng, 0, volatility24h * 0.1);

  return {
    change1h: roundTo(change1h, 2),
    change6h: roundTo(change6h, 2),
    change24h: roundTo(change24h, 2),
    volatility24h: roundTo(volatility24h, 2),
    direction: (Math.abs(change24h) < 0.75 ? 'flat' : change24h > 0 ? 'up' : 'down') as
      | 'up'
      | 'down'
      | 'flat',
  };
}

function buildPrice(impliedProbability: number, fairProbability: number) {
  const american = probabilityToAmerican(impliedProbability);
  return {
    american,
    decimal: roundTo(americanToDecimal(american), 3),
    impliedProbability: roundTo(americanToImpliedProbability(american), 4),
    fairProbability: roundTo(fairProbability, 4),
  };
}

function buildContestTags(rng: Rng, startHour: number, category: ActivityCategory): string[] {
  const tags: string[] = [];
  if (startHour >= 20) tags.push('primetime');
  if (rng() < 0.18) tags.push('rivalry');
  if (rng() < 0.25) tags.push('playoff-implications');
  if (category === 'nfl' && rng() < 0.4) tags.push('nationally-televised');
  return tags;
}

/** Report which scoring inputs are actually present for an item. */
function buildCoverage(
  betting: BettingMarketData | null,
  prediction: PredictionMarketData | null,
): DataCoverage {
  const hasBettingMarket = betting !== null;
  const hasPredictionMarket = prediction !== null;
  const hasPublicSplits = (betting?.sides.length ?? 0) > 0;

  const hasVolume = (betting?.totalHandleUsd ?? 0) + (prediction?.volume24hUsd ?? 0) > 0;
  const hasMovement = hasBettingMarket || hasPredictionMarket;
  const present = [hasVolume, hasPublicSplits, hasMovement].filter(Boolean).length;

  const timestamps = [betting?.lastUpdated, prediction?.lastUpdated].filter(
    (value): value is IsoTimestamp => typeof value === 'string',
  );

  return {
    hasBettingMarket,
    hasPredictionMarket,
    hasPublicSplits,
    completeness: roundTo(present / 3, 3),
    freshestUpdate: timestamps.sort().at(-1) ?? new Date().toISOString(),
  };
}

function toParticipant(category: ActivityCategory, team: TeamTuple, rng: Rng): Participant {
  const [abbreviation, name, shortName] = team;
  return {
    id: `${category}:${abbreviation}`,
    name,
    shortName,
    abbreviation,
    record: `${randInt(rng, 3, 14)}-${randInt(rng, 2, 12)}`,
  };
}

/* --- Deterministic randomness -------------------------------------------- */

type Rng = () => number;

/**
 * mulberry32 — small, fast, and seedable. `Math.random` is unusable here: it
 * would produce different data on the server and the client and blow up
 * hydration.
 */
function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return function next(): number {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a, used to turn a slate date into a stable seed. */
function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function randBetween(rng: Rng, min: number, max: number): number {
  return min + rng() * (max - min);
}

function randInt(rng: Rng, min: number, max: number): number {
  return Math.floor(randBetween(rng, min, max + 1));
}

/** Log-uniform sampling, so volumes have a realistic long right tail. */
function randLogUniform(rng: Rng, min: number, max: number): number {
  return Math.exp(randBetween(rng, Math.log(min), Math.log(max)));
}

/** Box-Muller normal variate. */
function randNormal(rng: Rng, mu: number, sigma: number): number {
  const u1 = Math.max(rng(), Number.EPSILON);
  const u2 = rng();
  return mu + sigma * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Uniform choice from a non-empty list.
 *
 * The tuple signature makes "non-empty" a compile-time obligation, and the
 * clamp keeps the index in range if an `rng` ever returns exactly 1.
 */
function pick<T>(rng: Rng, values: readonly [T, ...T[]]): T {
  const index = Math.min(values.length - 1, Math.floor(rng() * values.length));
  return values[index] ?? values[0];
}

function roundToStep(value: number, step: number): number {
  return roundTo(Math.round(value / step) * step, 2);
}

/* --- Formatting ----------------------------------------------------------- */

function toIsoTimestamp(slateDate: SlateDate, hour: number, minute: number): IsoTimestamp {
  const hh = String(Math.floor(hour)).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return new Date(`${slateDate}T${hh}:${mm}:00${SLATE_UTC_OFFSET}`).toISOString();
}

/** Render a posted handicap: `-6.5`, `+2`, or `PK` for a pick'em. */
function formatSigned(value: number): string {
  if (value === 0) return 'PK';
  return value > 0 ? `+${value}` : `${value}`;
}

/** Render a change with an explicit sign. Unlike a handicap, zero is `0`, not `PK`. */
function formatDelta(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

/* ========================================================================== */
/* Re-exports                                                                  */
/* ========================================================================== */

/**
 * Consumers may import the domain types straight from this service rather than
 * reaching into `lib/domain`, which keeps UI imports to a single specifier.
 */
export type {
  ActivityScoreBreakdown,
  BettingMarketData,
  BettingSide,
  BettingSplit,
  DataCoverage,
  LineMovement,
  LinePoint,
  OddsPrice,
  Participant,
  PredictionMarketData,
  PredictionOutcome,
  PriceMomentum,
  RankedActivityItem,
  ScoreComponent,
  ScoredActivityItem,
  UnifiedActivityItem,
} from '@/lib/domain/types';
