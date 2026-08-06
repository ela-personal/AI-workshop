# AI-workshop

CH sports and entertainment AI workshop.

---

## Hype Index

A content hub that ranks the day's 20 biggest sports betting and prediction markets by a
**Hype & Action Index** — a 0–100 score blending money in play, sharp/public divergence, and
line movement.

Next.js 14 (App Router) · TypeScript · Tailwind CSS · shadcn-style UI primitives.

---

### Quick start

```bash
npm install
npm run dev          # http://localhost:3000
```

Other scripts:

```bash
npm run build        # production build
npm start            # serve the production build
npm run typecheck    # tsc --noEmit
npm test             # vitest
```

Requires Node `>=20.11 <23` (see `engines` in `package.json`).

---

### The index

Each item scores 0–100 from three weighted components:

| Component | Weight | Measures |
| --- | --- | --- |
| Volume | 40% | Sportsbook handle + prediction market volume |
| Sharp divergence | 30% | Handle % minus ticket % — money disagreeing with the crowd |
| Movement | 30% | Line movement, or prediction market volatility |

Two properties are deliberate:

**Scores are self-contained.** Each component maps its raw measurement onto 0–1 against fixed
saturation constants rather than against the rest of the slate. One item can be scored without
knowing the others, which is what allows a scored slate to be cached once and re-filtered per
request. The trade-off is that a quiet Tuesday produces uniformly low scores.

**Missing inputs redistribute rather than zero out.** An item with no sportsbook coverage is not
punished with a 0 for divergence; that weight is spread across the components that do have data,
and `breakdown.confidence` reports how much of the nominal weight was actually backed by real
measurements. Every component is carried through to the UI, so `/event/[slug]` can show exactly
how a number was produced.

Weights are versioned (`SCORING_WEIGHTS.version`). Store that alongside any persisted score —
scores are only comparable over time if you know which profile produced them.

---

### Architecture

```
src/
  app/
    page.tsx                  Dashboard (Server Component, streams the feed)
    event/[slug]/page.tsx     Detail view with the full score breakdown
    api/activities/route.ts   JSON API
    error.tsx / not-found.tsx Route-level boundaries
  components/
    ActivityFeed.tsx          Ranked list + matching skeleton
    DashboardControls.tsx     Date / category / sort (URL-driven)
    ui/                       Button, calendar, popover, toggle, toggle-group
  lib/
    domain/                   Types and odds math — no framework imports
    services/sportsData.ts    Data source, mock generator, scoring
    services/leaderboard.ts   Cached read path (filter, sort, slice)
    slate.ts                  Slate-date arithmetic, shared by API and UI
    dashboard-filters.ts      Filter vocabulary, parsing, serialization
```

The layering rule that matters: `lib/domain` and `lib/services/sportsData` contain no `next/*`
imports, so scoring is testable in plain Vitest. Everything framework-aware lives in
`services/leaderboard` and above.

`slate.ts` and `dashboard-filters.ts` are shared by the API route and the client controls on
purpose — the calendar cannot offer a date the API would reject, because both read the same
bounds.

#### Caching

Fetching and scoring a slate is memoized with `unstable_cache` for 60 seconds, keyed on **the
slate date only**. Category and sort are excluded deliberately: neither changes any score, and
folding them into the key would multiply ~740 reachable dates by a dozen aliases into thousands
of near-identical entries. Filtering, sorting, and slicing run per request over a few dozen
already-scored items.

Invalidate early after an ingestion run with `revalidateTag('activities')`.

---

### API

#### `GET /api/activities`

| Param | Default | Notes |
| --- | --- | --- |
| `date` | today | `YYYY-MM-DD`, interpreted in `America/New_York` |
| `category` | `all` | Comma-separated. Aliases (`football`, `prediction-markets`) or canonical keys (`nfl`, `nba`, `epl`, `politics`, `pop-culture`) |
| `sort` | `hype` | `hype`, `volume`, or `sharp` |

```bash
curl '/api/activities?date=2026-08-06&category=football&sort=sharp'
```

Returns `{ data: RankedActivityItem[], meta: ActivitiesMeta }`, capped at 20 items. `meta`
carries `requestId`, `totalItemsProcessed`, `weightsVersion`, and the resolved filters.

Invalid input returns `400` with `{ error: { code, message, requestId } }`. Codes:
`invalid_date`, `invalid_category`, `invalid_sort`, `not_found`, `internal_error`.

The page and the API validate through the same helpers, but behave differently by design: the
**API is strict** (a bad `category` is a 400), while the **page is tolerant** (a bad query
string falls back to defaults and still renders). A shareable URL should never show a user an
error because a param got mangled.

Responses set `Cache-Control` for the CDN — 60s for today's slate, one hour for settled dates,
both with `stale-while-revalidate`.

---

### Deploying to Vercel

Import the repository and accept the detected Next.js defaults. There are no required
environment variables — the data layer is a deterministic mock generator, so a fresh deploy
renders a full slate immediately.

The build is configured to fail loudly: `next.config.mjs` does not set
`typescript.ignoreBuildErrors` or `eslint.ignoreDuringBuilds`, and `tsconfig.json` enables
`strict`, `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, and
`forceConsistentCasingInFileNames`. That last flag matters specifically here: macOS is
case-insensitive and Vercel's Linux builders are not, so an import-casing typo would otherwise
pass locally and fail only in CI.

`/` and `/api/activities` are dynamic (they read query params); `/event/[slug]` renders on
demand.

---

### Replacing the mock data

`fetchUnifiedActivity` in `lib/services/sportsData.ts` is the single seam. Swap its body for
real provider calls that return `UnifiedActivityItem[]` and nothing downstream changes —
scoring, caching, ranking, and the UI all work against the unified shape rather than any
provider's wire format.

The mock generator is seeded from the slate date, so a given day always produces the same slate.
That keeps server and client renders identical and makes the scoring tests deterministic.

Real integration needs two things the mock sidesteps: **entity resolution** (matching the same
event across a sportsbook and an exchange) and **time-series snapshots** (line movement requires
history, which a single API response cannot provide).

---

### Notes

Demonstration data. Not betting advice, and no real money is represented anywhere in this
codebase.
