/**
 * Public HTTP contract for the hub's route handlers.
 *
 * Kept out of the route files themselves so browser code, tests, and any future
 * consumer can import the response shape without pulling in a server module.
 * Next.js also restricts which names a `route.ts` may export, so contracts do
 * not belong there.
 */

import type { SortMode } from '@/lib/dashboard-filters';
import type { ActivityCategory, RankedActivityItem, SlateDate } from '@/lib/domain/types';

/** Everything the client needs to render provenance and debug a bad response. */
export interface ActivitiesMeta {
  /** Correlates this response with the server log line for the same request. */
  requestId: string;
  /** When the response was produced (not when the underlying data was scraped). */
  timestamp: string;
  /** Slate that was served, after defaulting. */
  date: SlateDate;
  /** The `category` parameter exactly as requested, or `all`. */
  category: string;
  /** Internal categories the request expanded to. */
  resolvedCategories: ActivityCategory[];
  /** Ordering that produced these ranks, after defaulting. */
  sortBy: SortMode;
  /** Items considered before ranking and truncation. */
  totalItemsProcessed: number;
  /** Items actually returned. */
  returned: number;
  /** Hard ceiling applied to `returned`. */
  limit: number;
  /** Weight profile that produced these scores, for reproducibility. */
  weightsVersion: string;
  /** Server-side handling time in milliseconds. */
  durationMs: number;
}

export interface ActivitiesSuccessResponse {
  data: RankedActivityItem[];
  meta: ActivitiesMeta;
}

export type ApiErrorCode =
  | 'invalid_date'
  | 'invalid_category'
  | 'invalid_sort'
  | 'not_found'
  | 'internal_error';

export interface ApiErrorResponse {
  error: {
    code: ApiErrorCode;
    message: string;
    requestId: string;
  };
}

export type ActivitiesResponse = ActivitiesSuccessResponse | ApiErrorResponse;

/** Narrowing helper for clients consuming `ActivitiesResponse`. */
export function isApiError(response: ActivitiesResponse): response is ApiErrorResponse {
  return 'error' in response;
}
