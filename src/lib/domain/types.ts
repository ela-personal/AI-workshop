/**
 * Canonical domain model for the Hype & Action Index.
 *
 * This module is deliberately dependency-free. It describes *what* the data is,
 * never *where* it came from: provider adapters map their wire formats into
 * these shapes at the boundary, and everything downstream (scoring, services,
 * UI) speaks only this language. Adding Kalshi or swapping The Odds API for
 * OpticOdds must not require a change to this file.
 */

/* -------------------------------------------------------------------------- */
/* Primitives                                                                  */
/* -------------------------------------------------------------------------- */

/** ISO-8601 timestamp, always UTC (e.g. `2026-08-06T23:15:00.000Z`). */
export type IsoTimestamp = string;

/** Calendar day of a slate in `YYYY-MM-DD`, anchored to `SLATE_TIMEZONE`. */
export type SlateDate = string;

/** Sources we ingest from. `mock` is used until the provider layer is wired up. */
export type DataProvider =
  | 'the-odds-api'
  | 'polymarket'
  | 'betfair'
  | 'kalshi'
  | 'splits-feed'
  | 'mock';

/** Verticals the hub ranks. Sports and non-sports markets sit side by side. */
export type ActivityCategory = 'nfl' | 'nba' | 'epl' | 'politics' | 'pop-culture';

export const ACTIVITY_CATEGORIES = [
  'nfl',
  'nba',
  'epl',
  'politics',
  'pop-culture',
] as const satisfies readonly ActivityCategory[];

/** Human-readable labels for category chips and filters. */
export const CATEGORY_LABELS: Record<ActivityCategory, string> = {
  nfl: 'NFL',
  nba: 'NBA',
  epl: 'Premier League',
  politics: 'Politics',
  'pop-culture': 'Pop Culture',
};

/** Whether an item is a full contest, a derivative of one, or a standalone market. */
export type ActivityKind = 'game' | 'prop' | 'event';

/** Shape of the market being priced. */
export type MarketType = 'moneyline' | 'spread' | 'total' | 'prop' | 'binary';

export type EventStatus = 'scheduled' | 'live' | 'final';

/**
 * Identifier for one side of a market. The listed values are the conventions we
 * enforce for two-way markets; the `string & {}` arm keeps arbitrary prop sides
 * legal without losing editor autocomplete on the common cases.
 */
export type SideKey = 'home' | 'away' | 'over' | 'under' | 'yes' | 'no' | (string & {});

/* -------------------------------------------------------------------------- */
/* Participants                                                                */
/* -------------------------------------------------------------------------- */

export interface Participant {
  /** Canonical, provider-independent id (e.g. `nfl:KC`). Output of entity resolution. */
  id: string;
  /** Full display name: "Kansas City Chiefs". */
  name: string;
  /** Short display name for narrow layouts: "Chiefs". */
  shortName: string;
  /** Ticker-style abbreviation: "KC". */
  abbreviation: string;
  logoUrl?: string;
  /** Season record as a display string, e.g. "11-3" or "9-2-1". */
  record?: string;
}

/* -------------------------------------------------------------------------- */
/* Sportsbook layer                                                            */
/* -------------------------------------------------------------------------- */

/** A single price expressed in every form the app needs. */
export interface OddsPrice {
  /** American odds as posted, e.g. -110. */
  american: number;
  /** Decimal equivalent, e.g. 1.909. */
  decimal: number;
  /** Implied probability (0-1) *including* the book's hold. */
  impliedProbability: number;
  /** Hold-free probability (0-1), normalized across all sides of the market. */
  fairProbability: number;
}

/**
 * Public betting split for one side.
 *
 * The gap between these two numbers is the single most useful "action" signal
 * we have: many small tickets on one side while the money sits on the other is
 * the classic sharp-versus-public fingerprint.
 */
export interface BettingSplit {
  /** Share of bet slips on this side, 0-100. */
  ticketPercentage: number;
  /** Share of dollars wagered on this side, 0-100. */
  handlePercentage: number;
}

export interface BettingSide {
  key: SideKey;
  /** Display label: "Chiefs -6.5" or "Over 47.5". */
  label: string;
  /** Handicap or total attached to this side; `null` for moneyline and binary markets. */
  line: number | null;
  price: OddsPrice;
  split: BettingSplit;
}

/** A point-in-time capture of the market, used to measure movement. */
export interface LinePoint {
  /** Handicap or total at capture time; `null` for moneyline markets. */
  line: number | null;
  american: number;
  /**
   * Hold-free *outright* win probability for `referenceSide` at capture time,
   * 0-1. For a handicap market this is derived from the line rather than from
   * the price (the price of a spread bet sits near even money either way).
   * Storing it in this form is what makes sportsbook movement directly
   * comparable to a prediction market's price movement.
   */
  fairProbability: number;
  capturedAt: IsoTimestamp;
}

export interface LineMovement {
  /** Side the movement is measured from, so the sign of a delta is unambiguous. */
  referenceSide: SideKey;
  opening: LinePoint;
  current: LinePoint;
  /** Number of distinct line changes since open — a proxy for steam. */
  changeCount: number;
}

export interface BettingMarketData {
  provider: DataProvider;
  marketType: MarketType;
  /** How many books contributed to the consensus price. */
  bookmakerCount: number;
  /** Exactly two entries for two-way markets; more for multi-way props. */
  sides: BettingSide[];
  movement: LineMovement;
  /** Estimated dollars wagered across tracked books, USD. */
  totalHandleUsd: number;
  /** Estimated number of bet slips across tracked books. */
  totalTickets: number;
  /** Book hold, in percentage points. */
  holdPercentage: number;
  lastUpdated: IsoTimestamp;
}

/* -------------------------------------------------------------------------- */
/* Prediction market layer                                                     */
/* -------------------------------------------------------------------------- */

export interface PredictionOutcome {
  key: SideKey;
  label: string;
  /** Current implied probability, 0-1, normalized across outcomes. */
  probability: number;
  /** Same measure 24 hours ago; the basis for momentum. */
  probability24hAgo: number;
  /** Best bid / best ask as probabilities, for spread and depth checks. */
  bestBid: number;
  bestAsk: number;
}

/**
 * Directional pressure on the primary outcome. All deltas are in *probability
 * points* (a move from 0.42 to 0.51 is `+9`), which keeps them readable in the
 * UI and comparable to sportsbook implied-probability moves.
 */
export interface PriceMomentum {
  change1h: number;
  change6h: number;
  change24h: number;
  /** Standard deviation of the probability over the trailing 24h, in points. */
  volatility24h: number;
  direction: 'up' | 'down' | 'flat';
}

export interface PredictionMarketData {
  provider: DataProvider;
  /** Provider-native market id, retained for deep links and reconciliation. */
  marketId: string;
  /** The market's own wording: "Will the Chiefs beat the Bills?" */
  question: string;
  url?: string;
  outcomes: PredictionOutcome[];
  /** Dollars traded in the last 24 hours. */
  volume24hUsd: number;
  /** Lifetime dollars traded. */
  totalVolumeUsd: number;
  /** Resting order-book depth, USD. Distinguishes real liquidity from churn. */
  liquidityUsd: number;
  /** Best bid/ask gap on the primary outcome, in probability points. */
  spread: number;
  momentum: PriceMomentum;
  lastUpdated: IsoTimestamp;
}

/* -------------------------------------------------------------------------- */
/* Unified item                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Which inputs actually arrived for this item.
 *
 * Coverage is uneven by design: US sportsbooks do not price elections, and
 * prediction markets ignore most of a midweek NBA slate. The scoring engine
 * reads this to re-weight around missing inputs instead of silently scoring
 * them as zero.
 */
export interface DataCoverage {
  hasBettingMarket: boolean;
  hasPredictionMarket: boolean;
  hasPublicSplits: boolean;
  /** Share of scoring inputs available for this item, 0-1. */
  completeness: number;
  /** Most recent timestamp across all sources; drives the stale-data banner. */
  freshestUpdate: IsoTimestamp;
}

/**
 * The merged schema. One row of the leaderboard.
 *
 * A sportsbook event and a prediction market are joined into a single item by
 * `domain/matching`, which is why both sides are nullable: an item is valid
 * with either source alone, but not with neither.
 */
export interface UnifiedActivityItem {
  /** Stable internal id, e.g. `nfl:2026-08-06:KC-BUF`. */
  id: string;
  /** URL-safe identifier for the detail route. */
  slug: string;
  category: ActivityCategory;
  kind: ActivityKind;
  /** Headline: "Chiefs @ Bills" or the prediction market question. */
  title: string;
  subtitle?: string;
  /** Present for head-to-head contests, ordered `[away, home]`. */
  participants?: [Participant, Participant];
  /** Scheduled start / market resolution time. */
  startTime: IsoTimestamp;
  /** Slate the item belongs to, after applying the late-night cutoff rule. */
  slateDate: SlateDate;
  status: EventStatus;
  /** Sportsbook data, or `null` when no book prices this market. */
  betting: BettingMarketData | null;
  /** Prediction market data, or `null` when no exchange lists it. */
  prediction: PredictionMarketData | null;
  /** Editorial/contextual flags: `primetime`, `rivalry`, `playoff-implications`. */
  tags: string[];
  dataQuality: DataCoverage;
  updatedAt: IsoTimestamp;
}

/* -------------------------------------------------------------------------- */
/* Scoring output                                                              */
/* -------------------------------------------------------------------------- */

export type ScoreComponentKey = 'volume' | 'sharpDivergence' | 'movement';

/**
 * One weighted input to the index, carried through to the UI so a ranking can
 * always explain itself. A score nobody can interrogate is a score nobody
 * trusts.
 */
export interface ScoreComponent {
  key: ScoreComponentKey;
  label: string;
  /** Measured value in its natural unit, before normalization. */
  raw: number;
  /** Unit of `raw`, for display: `usd`, `pts`, `prob-pts`. */
  unit: string;
  /** Short description of what `raw` measured, e.g. "spread moved 2.5 pts". */
  detail: string;
  /** `raw` mapped onto 0-1. */
  normalized: number;
  /** Weight actually applied, after re-normalizing around missing inputs. */
  weight: number;
  /** Points this component contributed to the final 0-100 score. */
  contribution: number;
  /** False when the underlying data was absent and the weight was redistributed. */
  available: boolean;
}

export interface ActivityScoreBreakdown {
  /** The Hype & Action Index, 0-100. */
  score: number;
  components: ScoreComponent[];
  /** Share of the model's nominal weight backed by real data, 0-1. */
  confidence: number;
  /** Weight profile used, so historical scores stay interpretable. */
  weightsVersion: string;
}

/**
 * An item with its index attached but no position yet.
 *
 * Scoring depends only on the item, so a scored slate can be cached once per
 * day and then filtered, sorted, and sliced per request without recomputing.
 */
export interface ScoredActivityItem extends UnifiedActivityItem {
  score: number;
  breakdown: ActivityScoreBreakdown;
}

/** A scored, ordered leaderboard entry. */
export interface RankedActivityItem extends ScoredActivityItem {
  /** 1-based position within the slate. */
  rank: number;
}
