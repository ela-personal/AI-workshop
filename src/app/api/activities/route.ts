/**
 * GET /api/activities
 *
 * Returns the top 20 items on a slate, ranked by the Hype & Action Index.
 *
 * Query parameters
 *   date      YYYY-MM-DD, interpreted in America/New_York. Defaults to today.
 *   category  Comma-separated filter. Accepts friendly aliases (`football`,
 *             `basketball`, `prediction-markets`) and canonical keys (`nfl`,
 *             `nba`, `epl`, `politics`, `pop-culture`). Defaults to `all`.
 *   sort      `hype` (default), `volume`, or `sharp`.
 *
 * Examples
 *   /api/activities
 *   /api/activities?date=2026-08-06&category=football
 *   /api/activities?category=basketball,prediction-markets
 *   /api/activities?sort=sharp
 */

import { NextResponse, type NextRequest } from 'next/server';

import {
  ACCEPTED_CATEGORY_ALIASES,
  DEFAULT_SORT_MODE,
  SORT_MODES,
  isSortMode,
  resolveCategoryAlias,
  type SortMode,
} from '@/lib/dashboard-filters';
import { ACTIVITY_CATEGORIES } from '@/lib/domain/types';
import type { ActivityCategory, SlateDate } from '@/lib/domain/types';
import { SLATE_REVALIDATE_SECONDS, getLeaderboard } from '@/lib/services/leaderboard';
import { DEFAULT_LEADERBOARD_SIZE, SCORING_WEIGHTS } from '@/lib/services/sportsData';
import {
  MAX_SLATE_OFFSET_DAYS,
  currentSlateDate,
  isSlateInRange,
  isValidSlateDate,
} from '@/lib/slate';
import type { ActivitiesSuccessResponse, ApiErrorCode, ApiErrorResponse } from '@/types/api';

/** Postgres and the provider SDKs need Node APIs, so this cannot run on Edge. */
export const runtime = 'nodejs';

/*
 * Note there is deliberately no `export const dynamic = 'force-dynamic'` here.
 * Reading `request.nextUrl.searchParams` already opts this handler out of
 * static generation, so the export was redundant — and `force-dynamic` also
 * flips the segment's fetch-cache semantics, which is exactly the machinery the
 * memoized slate in `services/leaderboard` relies on. Leaving it off keeps the
 * response dynamic while the expensive scoring stays cached.
 *
 * Freshness therefore has two independent layers: the 60s data cache (shared
 * server-side across all requests) and the per-response `Cache-Control` below
 * (per-URL, at the CDN).
 */

/* -------------------------------------------------------------------------- */
/* Handler                                                                     */
/* -------------------------------------------------------------------------- */

export async function GET(request: NextRequest): Promise<NextResponse> {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();

  try {
    const { searchParams } = request.nextUrl;

    const dateParam = searchParams.get('date');
    const date = parseSlateDate(dateParam);
    if (!date.ok) return errorResponse('invalid_date', date.message, 400, requestId);

    const categoryParam = searchParams.get('category');
    const categories = parseCategories(categoryParam);
    if (!categories.ok) return errorResponse('invalid_category', categories.message, 400, requestId);

    const sort = parseSortMode(searchParams.get('sort'));
    if (!sort.ok) return errorResponse('invalid_sort', sort.message, 400, requestId);

    // Fetch-and-score is memoized per slate for 60s and shared across every
    // request; ranking, filtering, and truncation to the top 20 then happen
    // per request. That pipeline lives in the service rather than inline here
    // so the cron scorer and the server-rendered leaderboard produce
    // byte-identical ordering — a route handler that ranked its own way would
    // eventually disagree with the page it backs.
    const { items, totalItemsProcessed, sortBy } = await getLeaderboard({
      date: date.value,
      categories: categories.value,
      limit: DEFAULT_LEADERBOARD_SIZE,
      sortBy: sort.value,
    });

    const body: ActivitiesSuccessResponse = {
      data: items,
      meta: {
        requestId,
        timestamp: new Date().toISOString(),
        date: date.value,
        category: categoryParam?.trim().toLowerCase() || 'all',
        resolvedCategories: categories.value,
        sortBy,
        totalItemsProcessed,
        returned: items.length,
        limit: DEFAULT_LEADERBOARD_SIZE,
        weightsVersion: SCORING_WEIGHTS.version,
        durationMs: Date.now() - startedAt,
      },
    };

    return NextResponse.json(body, {
      status: 200,
      headers: {
        'Cache-Control': cacheControlFor(date.value),
        'X-Request-Id': requestId,
      },
    });
  } catch (error) {
    // Log the real cause server-side; return an opaque message so provider
    // names, URLs, and credentials never reach the client.
    console.error('[api/activities] unhandled error', {
      requestId,
      url: request.nextUrl.pathname + request.nextUrl.search,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : error,
    });

    return errorResponse(
      'internal_error',
      'Unable to load activities right now. Please retry shortly.',
      500,
      requestId,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                  */
/* -------------------------------------------------------------------------- */

type ParseResult<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * Validate the `date` parameter, defaulting to today's slate.
 *
 * Validation and the selectable window both come from `lib/slate`, which the
 * dashboard's calendar also uses — so the UI cannot offer a date this handler
 * would turn around and reject.
 */
function parseSlateDate(raw: string | null): ParseResult<SlateDate> {
  const value = raw?.trim();
  if (!value) return { ok: true, value: currentSlateDate() };

  if (!isValidSlateDate(value)) {
    return {
      ok: false,
      message: `Expected "date" as a real calendar date in YYYY-MM-DD format, received "${truncate(
        value,
      )}".`,
    };
  }

  if (!isSlateInRange(value, currentSlateDate())) {
    return {
      ok: false,
      message: `"date" must fall within ${MAX_SLATE_OFFSET_DAYS} days of today.`,
    };
  }

  return { ok: true, value };
}

/** Resolve the `category` parameter into internal categories, defaulting to all. */
function parseCategories(raw: string | null): ParseResult<ActivityCategory[]> {
  const value = raw?.trim();
  if (!value) return { ok: true, value: [...ACTIVITY_CATEGORIES] };

  const tokens = value
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length === 0) return { ok: true, value: [...ACTIVITY_CATEGORIES] };

  const resolved = new Set<ActivityCategory>();
  for (const token of tokens) {
    const mapped = resolveCategoryAlias(token);
    if (!mapped) {
      return {
        ok: false,
        message:
          `Unknown category "${truncate(token)}". Accepted values: ` +
          `${ACCEPTED_CATEGORY_ALIASES.join(', ')}.`,
      };
    }
    for (const category of mapped) resolved.add(category);
  }

  return { ok: true, value: [...resolved] };
}

/** Resolve the `sort` parameter, defaulting to the blended index. */
function parseSortMode(raw: string | null): ParseResult<SortMode> {
  const value = raw?.trim().toLowerCase();
  if (!value) return { ok: true, value: DEFAULT_SORT_MODE };

  if (!isSortMode(value)) {
    return {
      ok: false,
      message:
        `Unknown sort "${truncate(value)}". Accepted values: ` +
        `${SORT_MODES.map((option) => option.value).join(', ')}.`,
    };
  }

  return { ok: true, value };
}

/* -------------------------------------------------------------------------- */
/* Response helpers                                                            */
/* -------------------------------------------------------------------------- */

function errorResponse(
  code: ApiErrorCode,
  message: string,
  status: number,
  requestId: string,
): NextResponse {
  const body: ApiErrorResponse = { error: { code, message, requestId } };
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Request-Id': requestId },
  });
}

/**
 * A slate that has already been played is effectively immutable, so it can sit
 * on the CDN for an hour. Today's slate moves with every ingestion cycle and
 * gets a much shorter TTL.
 */
function cacheControlFor(date: SlateDate): string {
  // Lexicographic comparison is valid for zero-padded YYYY-MM-DD.
  const isSettled = date < currentSlateDate();
  return isSettled
    ? 'public, s-maxage=3600, stale-while-revalidate=86400'
    : `public, s-maxage=${SLATE_REVALIDATE_SECONDS}, stale-while-revalidate=300`;
}

/** Bound reflected user input so error messages stay small and readable. */
function truncate(value: string, max = 32): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}
