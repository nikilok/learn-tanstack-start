# Project Notes

## Testing — complex logic ships with tests

Anything with non-obvious rules gets unit tests, so a change in one place cannot
silently break another. This is not aspirational: the slug-URL migration shipped
a live wrong-data bug (a card showing an A rating beside a B-rated licence) while
all 372 existing tests stayed green, because none of them covered that feature.

- **Extract before testing.** Logic inline in a React component or a route file
  is untestable in practice — nothing can import it without rendering. Move it to
  a pure module (`src/lib/company/licences.ts` is the pattern) and have the
  component call that, so the shipping code *is* the tested code.
- **Encode the real failure.** Name the actual production case in the test
  (Platinum Equity holds a B-rated Skilled Worker licence and an A-rated GBM
  licence). A test that pins a bug that really happened outlives a generic one.
- **Prefer structural impossibility over an agreement test.** Two copies of a
  rule that must match (an ORDER BY in two queries, a slugify expression in SQL
  and TS) should become one shared helper — see `slugifiedSqlText` in `@ss/db`.
- **Know what unit tests do not cover.** They lock logic, not SQL behaviour
  (OFFSET pagination, aggregate ordering) and not rendered layout. Those need a
  dry-run against a copy of prod data and screenshots at several widths. Say
  which of the three you did rather than implying full coverage.

### The invariant this feature keeps breaking

A company can hold **different ratings on different visa routes**. Routes and
ratings must therefore never be rendered, serialised, or returned as two parallel
lists — every consumer that re-pairs them by position gets it wrong. This defect
recurred on seven surfaces (search card, both MCP tools, page display, page
prose, FAQ JSON-LD, transitional RPC scalars) because the payload had dropped the
pairing. Carry `licences: {route, rating}[]` end to end; `lib/company/licences.ts`
holds the selection/grouping helpers and `licences.test.ts` locks them.

## Search input visibility — pre-hydration attribute pattern

First-paint visibility is controlled by a blocking inline script
(`scripts/search-input-init.ts`) that stamps `data-hide-search-input` on `<html>`,
and a CSS rule in `styles.css` that gates `.search-input-wrapper` opacity off it
with `!important` (needed to beat React's inline opacity). This lets React default
`ready=true` without server/client divergence.

### Cross-file invariants

- **`pagehide` listener in `HmrcResults` is load-bearing AND must be conditioned on
  `results.length > 0`**: at script-time on the next load the browser hasn't restored
  scroll yet, so `window.scrollY` is still 0. Without `sessionStorage['hmrc-scroll-y']`
  saved on `pagehide`, reload-while-scrolled flashes the input. But registering the
  listener unconditionally breaks iOS: the soft keyboard auto-scrolls on input focus,
  which `pagehide` would persist with no consumer to clear it (HmrcResults early-returns
  on empty search), leaving the input hidden forever after reload.
- **Safety-net cleanup must NOT remove `hmrc-scroll-y`**: `HmrcResults` owns key
  consumption, and its `ready` gate (data + fonts + width) can take many frames.
  Clearing the key here races scroll-restore on back-nav.
- **`hmrc-scroll-y` means "restore to Y > 0", never "0"**: a saved `"0"` is a
  truthy string, so it stamps the hide attribute (`search-input-init.ts`) AND
  defeats the safety-net poll's `!getItem(...)` guard — hiding the input forever
  on a non-restoring full load (empty/short/zero-result home, where `ready` never
  becomes true so the restore effect never consumes the key). Two guards keep the
  key meaning a real scroll: the `HmrcCard` click + `HmrcResults` `pagehide`
  writers only persist when `scrollY >= 1` (click else `removeItem`), and
  `search-input-init.ts` stamps only when the saved value `parseInt`s to `>= 1`.
  Use `>= 1`, not `> 0`: writers and reader must agree, and a sub-pixel scroll
  (e.g. `0.6`, HiDPI/zoom) floors to `0` on read — persisting it would stamp the
  hide with nothing the reader (or restore) will honor.
- **`HmrcResults` discards a stranded key on non-restoring mounts**: a `useEffect`
  keyed on `[queryActive, isLoading, hasRows]` (`hasRows = results.length > 0` —
  it fires on empty↔non-empty transitions, not every length change)
  `removeItem`s `hmrc-scroll-y`
  unless `queryActive && (isLoading || results.length > 0)` — and, since filters,
  only when `rehydratePending()` is false: a stored filter set, or a question's
  record with a ranking alone (lib/search/persist), means the bare
  mount is about to rehydrate into filter mode (index.tsx), whose listing will
  consume the key, so discarding would lose the back-nav scroll. This closes the
  permanent-hide where *any* truthy stale value lands on the empty/short/zero-result
  home with no consumer (a filter-mode zero-result listing still consumes the key —
  once its load has settled the restore effect runs on `ready`, with rows or without).
  Its guard is shaped to
  preserve the key through a genuine pending restore, so it never races the restore
  effect — do NOT widen it to drop the `isLoading ||` disjunct or add `ready` to its
  deps.
- **Attribute is cleared on `isStuck=true` via `useLayoutEffect`**: by then React's
  inline `opacity:0` is in place, so dropping the CSS gate is safe.
- **The safety-net poll clears on "restore done AND not pill", NOT `scrollY === 0`**:
  the restore can settle at a few px — a small saved scroll, or a large one that
  *clamps* because the `scrollTo` rAF raced the virtual list's height — leaving the
  sentinel in view (input mode, not pill) where `isStuck` never goes true. The old
  `scrollY === 0` guard never matched there, stranding the input hidden (visible
  symptom: results page, no input, no pill, "scroll to recover"). The poll now waits
  for `hmrc-scroll-y` to be consumed, then reads the sentinel: in view → not pill →
  clear; scrolled out → leave it for the `isStuck` clearer (so the input never
  flashes at a scrolled position). Gating the rect read on `!getItem(...)` keeps it
  post-restore and accurate.

### Anti-patterns (past bugs)

- **`useLayoutEffect` to set opacity directly**: no-op on server → first SSR paint
  shows the input before JS hides it.
- **Synchronous `getBoundingClientRect` in `useSearchPill` — only safe when gated on
  `!hmrc-scroll-y`**: sentinel is briefly in-viewport on back-nav *before* scroll
  restores, so an ungated read lies. The safety-net poll may read it because it only
  does so once the key is gone (restore complete) — the read is then post-restore and
  accurate. Do NOT add an ungated rect read elsewhere.
- **Diverging server/client initial state for `ready`**: hydration mismatch → React
  reconciles to client and overwrites server HTML, producing a worse flash. The
  pre-hydration attribute is the only correct way to encode client-only first-paint
  state.
- **`!pillClickedRef.current` guard in the IntersectionObserver**: deadlocks with
  `useSearchShortcut` (which sets `pillClicked=true` on printable keys when
  `activeElement: BODY`). Observer can no longer set `isStuck=true`, and the only
  reset (`onBlur`) requires `isStuck=true`. Pill never shows. `onActivate` must be
  conditional on `isStuckRef.current` instead.

### Autofocus belongs to the empty hero only

`shouldAutoFocusSearch` (`lib/search/autofocus.ts`, locked by tests) is the whole rule
and SearchBar is its only caller. Filter mode never autofocuses: a nameless filtered
listing is already an answer, so claiming focus there raises the mobile keyboard over
the results the user came to read.

That gate cannot read `filtersActive` alone. On the hydration mount the prop is false by
construction (SSR parity — see `pendingStoredFilters` in `routes/index.tsx`) and the
rehydrate navigate lands an effect later, while SearchInput's focus effect — a child's —
runs first. So SearchBar reads `rehydratePending()` itself in a lazy `useState`
(once per mount, never on the keystroke path) and ORs it in. Keep that read separate
from the `filtersActive` prop: widening the prop to include it would change the markup
`HmrcResults` renders on the hydration mount and reintroduce a mismatch.

### `isStuck = false` must be debounced

When results reload, the page height changes (content → skeletons → new content) and can
briefly pull the sentinel back into the viewport. Without debouncing, `isStuck` toggles
rapidly and the input blinks between visible and pill mode (especially on iOS Safari).

### `transform: translateZ(0)` on SearchInput — focus-within AND pinned only

Needed for iOS Safari cursor positioning in sticky containers, but the GPU layer garbles
the rotating placeholder text on iOS Safari whenever it's live while the placeholder is
visible (focused + empty input — e.g. after type-then-clear, or a desktop autofocus).
So it must apply only via `:focus-within` AND only when the search bar is pinned/sticky:
the rule in `SearchInput.module.css` is scoped to a `:global([data-search-pinned])`
ancestor, and `index.tsx` stamps `data-search-pinned` on the search wrapper only when a
query exists (not on the empty/hero state, where the bar is `relative` and the placeholder
rotates). On that empty state the cursor-positioning fix isn't needed anyway (not sticky).
Do NOT widen this back to plain `:focus-within` and do NOT add it as a permanent inline style.

**Scope: this is SearchInput-specific** — it exists solely because the GPU layer garbles
SearchInput's *rotating placeholder*. It is NOT a blanket ban on `transform: translateZ(0)`.
Other elements may keep it as a permanent style for legitimate sticky/GPU compositing — e.g.
`.site-header` in `styles.css` uses it to avoid iOS-Safari sticky repaint/flicker on scroll,
which is correct and unrelated to this rule.

## Virtual list sizing — keep in sync with CSS

`HmrcResults.tsx` uses `virtual-text-layout` (`useVirtualTextLayout`) for canvas-based
card height estimation instead of DOM `measureElement`. This eliminates layout reflow
during scroll (35-43% reduction in Layout/Recalculate style).

The compact card has NO wrapping text by design: the org **name** truncates (one line),
and the **metadata** (rating + location + route chip) never wraps — only the location and
chip may truncate. So only two elements vary a row's height, each a whole line that is
there or not: the conditional italic "Previously …" line and, below `sm`, the optional
location line. Everything else is a constant baked into `fixedHeight`.

The metadata is responsive and so is `fixedHeight`: **≥sm (640px)** it is one inline
line (rating · location · chip); **<sm** each item stacks onto its own line (rating /
location / chip). `HmrcCard` switches layout on the `sm:` breakpoint and `HmrcResults`
tracks the SAME breakpoint via `matchMedia('(min-width: 640px)')` to pick `fixedHeight`
— they MUST use the same 640px boundary or row heights desync at that width. Because the
location is optional, it is a `fields[]` entry that only contributes a line **when narrow
AND present** (inline ≥sm costs nothing); rating and chip are always present and fixed.

### Two places to update when HmrcCard styling changes

1. **`HmrcResults.tsx` `useVirtualTextLayout` config** — `fields` + `fixedHeight`:
   - `fields[].font` / `lineHeight` — must match the card's CSS font + line-height in px
   - `fixedHeight` — sum of every always-present constant-height element, switched on
     the `sm` breakpoint via `isNarrow`: `py-2(8) + name(24) + mt-1(4) + base-meta +
     py-2(8) + 4` rounding, where `base-meta = 20` (≥sm, one line) → **68**, or
     `base-meta = 20 + gap-1(4) + 20` (<sm, the always-present rating + chip) → **92**.
     The optional location adds **+24** (`fields[]`) only when <sm — and the breakpoint
     switch lives in the location field's `lineHeight` (`isNarrow ? 24 : 0`), NOT its
     `getText`: `virtual-text-layout` caches each row's `getText` output once (rebuilt
     only when results shrink), so an `isNarrow`-dependent `getText` goes stale on a
     runtime resize across 640px, whereas `lineHeight` is read fresh every estimate. Keep
     `getText` a pure function of row data. If you change the name size/line-height, the
     metadata layout or its gaps, or the link padding, update BOTH numbers, the location
     field's `lineHeight`, and the breakpoint.
   - The other `fields[]` entry measures the **previous-name** line as a
     one-glyph sentinel (`row.matchedPreviousName ? 'M' : ''`) → exactly 1 line when a
     match exists, 0 when not — NOT the real text, because the rendered line is
     `truncate` (never wraps) so only its presence affects height. The card still
     renders the real `previousNameText()` from `utils.ts`; keep that line margin-free
     so its height stays exactly `lineCount * 16px`.
   - Invariant: nothing in the card may wrap: the name, the previous-name line and the
     metadata items all truncate. If you ever let one of them wrap, you must measure it
     as a `fields[]` entry (real text, real font) AND remove its fixed contribution from
     `fixedHeight` — the two move together.
2. **`HmrcResults.tsx`** — `LIST_GUTTER` is the results container's horizontal padding
   class, and the `WidthProbe` the scene, offer and skeleton branches render carries it, so
   the width measurement matches the real list. The `failed` branch measures on a hidden
   div of its own with the class spelled out (`px-4`): change both.

### How the readiness gating works

Items only render when three conditions are met:
1. **Data** — query results available (`isLoading` is false)
2. **Fonts** — `document.fonts.ready` + one `requestAnimationFrame` (canvas needs the
   font rendered, not just downloaded)
3. **Width** — container content-box width measured via `useLayoutEffect` on a hidden div

Until all three are ready, `<SkeletonCards />` stays visible. This prevents layout shifts
from fallback font measurements or missing width data. Two exceptions, by design (both in
lib/search/empty-state): while the ask's offer holds (`quiet` in HmrcResults), the load of a
text that only adds to the one the offer stood on renders the offer, not skeletons, so a word
added to an empty text never flickers through them; and a refine-load from the no-results
scene keeps the WebGPU hole mounted rather than replaying its zoom. Every other load, the
ask's own included, is skeletons.

### Scroll restoration depends on `ready`

The `hmrc-scroll-y` sessionStorage restore runs in an effect gated on `restoresScroll`
(`hooks/listing-state.ts`): once `ready`, and not while rows are still loading — it must
wait for items to be in the DOM at correct heights before calling `window.scrollTo`.

### Highlight rail + Union Jack marker (NOT a per-card box)

The keyboard-highlighted row is marked by a single continuous thin **rail** (1px, the
`.guide-rail` class in styles.css — the empty-state hero `.streaks` spectrum gradient run
vertically, so it reads as part of that colourful grid) down the left gutter plus a Union Jack **marker** that rides
it — both rendered ONCE in `HmrcResults`
(inside the `position: relative` content box), not per card. `HmrcCard` only turns the
highlighted name red; it draws no box/flag, so the highlighted text never shifts right.

Cross-file coupling to keep in sync:
- **`RAIL_X` (HmrcResults)** places the rail/marker centre in the left gutter that the
  card's `-mx-4 px-4` opens up (negative = into that gutter, `x=0` is the text edge).
  `-16` lands it on the **content column's left edge** (the card's 16px gutter), so the
  rail lines up with the search box and the rest of the page. If you change the card's
  horizontal padding/margin, re-check it. `SkeletonCards`' static rail mirrors it (`left-0`,
  i.e. the same column edge).
- **`NAME_LINE_CENTER` (HmrcResults)** is the marker's vertical offset = the name line's
  centre from the card top (`py-2(8) + nameLineHeight(24)/2`). It must track the card's
  top padding and name line-height, or the marker drifts off the title.
- The marker's `top` is the highlighted row's `start - scrollMargin + NAME_LINE_CENTER`
  in the content box's frame (same transform the rows use). It's null — marker hidden —
  when that row isn't in the rendered/overscan window, so it only shows where it can be
  placed accurately. Its `top` updates with **no** transition so the marker tracks the
  highlight instantly; a `top` transition visibly lags and jitters under fast key-repeat
  (held-arrow scrolling), so do not add one.
- The content box has a `minHeight` floor so the rail runs to near the page bottom even
  for a handful of rows; tall result sets exceed it and set the height from `getTotalSize()`.
- `SkeletonCards` draws a matching static rail (no marker) so loading→loaded doesn't pop.

## Name search — index-served predicates + previous-name matching

Both surfaces search names: `searchHmrc` (home, no filters) and `searchFiltered`
(any filter active, name term as `q`). They must find and rank the same
companies, so the previous-name CTEs and score fragments live in ONE place —
`lib/search/prev-name.ts` — and each server fn only assembles them into its own
query shape. `buildPrevNameMatch` returns the raw pieces (home search composes
them across its `g0`/`g` CTEs); `buildNameTermSql` composes them for a
single-level grouped listing (the filtered search) and degrades to the
browse-everything query when there is no term. Changing a scoring rule in one
surface only is not possible by construction — keep it that way.

The match branches pair each pg_trgm function recheck with its index-served
OPERATOR: `org ~* pattern`, `query <% org AND word_similarity(...) > 0.6`,
`org % query AND similarity(...) > 0.5`. The operators let the GIN trigram
indexes BitmapOr the candidate set (~20x faster); the function rechecks pin the
exact thresholds against downward drift of the `pg_trgm.*_threshold` GUCs
(defaults 0.6 / 0.3). The pair is NOT immune upward: a GUC raised above the
recheck's literal (0.6 / 0.5) makes the operator the binding filter and
silently shrinks results. Do NOT "simplify" either half away: bare functions
can never use an index (full scan, ~1s), bare operators silently change
semantics if a GUC moves.

**How the branches are combined is a selectivity trade-off, and the two
surfaces resolve it differently.** ORed into one WHERE, all three predicates
evaluate in a single pass with short-circuiting; UNIONed as three
single-operator SELECTs, each arm can take the trigram index — but all three
always run, so nothing short-circuits. Which wins depends on whether any arm is
selective, NOT on table size (`fuzzyMatch` on the 141k-row
`hmrc_skilled_workers` seq-scans too for an unselective term). Measured on prod
2026-07-27, `ch_previous_names` (48k rows) OR vs UNION: `london` 287ms → 13ms,
`services` 299ms → 40ms, `acme` 10ms → 6ms, `care` 31ms → 32ms, but `limited`
(matching 33.6k of 48.5k rows — no index can help) 128ms → 460ms. Real queries
are company names, so previous-name candidates are UNIONed and the degenerate
stop-word case pays ~330ms on a query already over a second. Keep that trade-off
in view before copying either shape to a new table, and re-measure with EXPLAIN.
`matchBranches` in `lib/search/name-match.ts` is the single source both forms
are built from, so they can never match different rows.

Previous Companies House names are searched via `ch_previous_names`
(company_number, name) — a flattened projection of
`companies_house_profiles.previous_company_names` with its own
`gin_trgm_ops` index, because GIN can't trigram-index inside an array column.
It is maintained by the DB trigger `trg_sync_ch_previous_names` (AFTER
INSERT OR UPDATE OF previous_company_names) — never write to it from
application code, and any environment migration must create the table, index,
trigger, and backfill together. The function body (hardened in 0029)
early-returns on no-op assignments (`OLD IS NOT DISTINCT FROM NEW` — upserts
assign the column on every write, ~29x more often than it changes) and filters
NULL array elements, which would otherwise violate `name NOT NULL` and abort
the parent profile write (poison stream event). The OLD comparison must stay
inside a nested `IF TG_OP = 'UPDATE'` block: plpgsql binds `OLD.x` before
evaluating, so a combined condition errors on INSERT.

Both queries keep prev-name hits in a separate `hits` branch (probe
`idx_hmrc_org_name` by org) rather than `OR`-ing them into the direct WHERE —
an OR across the join would force a seq scan and lose all index use. `hits`
selects `h.*` so the filtered search's WHERE can still filter on any sponsor
column (`buildFilterConditions` reads `h.town_city`), and the two arms are
combined with **`UNION ALL`, never plain `UNION`**: the dedupe is provably a
no-op (the arms carry different `direct` literals, `h.id` is a serial PK, and
`pm` is grouped by `organisation_name` so the join cannot fan out), but it still
sorts every wide tuple to find that out — 78,370 rows spilling 10.4MB to disk on
`limited`, removing 0. Verified on prod: identical rows on every term tried.
A company matching both ways yields two `hits` rows either way, which is what
`bool_or(h.direct)` in the consumer's GROUP BY is there to merge. A result's
`matchedPreviousName` is set only when the previous-name score strictly beats
the current-name score (ties show the current name without the line).
Prev-name wins also sort below equal-score direct matches via the `prev_won`
key — without it, renamed orgs tie prefix queries at full score and flood
page 1 alphabetically by their unrelated current names. In `searchHmrc`
`prev_won` appears in BOTH the `g` ORDER BY and the outer re-sort; in
`searchFiltered` it is the second key of the `relevance` ORDER BY. It is absent
from the other two sorts by design, not by unreachability: `sort=name` and
`sort=incorporated` ARE reachable with a term (only the reverse — `relevance`
without `q` — is dropped by the parser), and there previous-name hits correctly
interleave by their own column. Keep the paired orderings identical or
OFFSET pages duplicate/drop rows. The current-name score is gated on the
`direct` flag carried out of `hits`: for prev-name-only rows, ungated
`scoreCase` is sub-threshold word_similarity noise that would suppress
`matchedPreviousName` and leak past the demotion. Do NOT replace the flag with
a `fuzzyMatch(org)` recheck — that re-runs trigram ops per grouped row.
`public_body`/`no_match` mapping rows have NULL company_number, so they drop
out of the prev-name join naturally.

In the filtered search the filters apply to the company **as it is today**: a
sponsor found under an old name must still satisfy every active filter. The
name term therefore enters through the CTEs and never as a WHERE condition, and
a filter-only listing (no `q`) emits no CTEs and no previous-name join at all —
its plan and its rows are the ones it had before previous-name matching existed
(verified by differential run against prod, not by text comparison: the empty
interpolations still leave their whitespace in the statement).

Adding a name term is not free: it roughly doubles a filtered listing's server
time for common words (prod, 2026-07-27: `q=london&route=…` 95ms → 194ms,
`q=services&status=active` ~200ms → ~360ms, the degenerate `q=limited` ~1.4s →
~2.5s), because the `hits` UNION pulls every register row of every org whose
*previous* name matched. That is the cost of the two surfaces agreeing, and it
is the same cost the home search already pays for the same term — but it lands
on the SSR prefetch (`routes/index.tsx`) and on `/_serverFn`, so weigh it before
widening what the previous-name arm matches.

## Page transitions live in `transitions.css`, not `styles.css`

All View Transitions API rules — keyframes, `view-transition-name` declarations on
`.page-flip-listing` / `.page-flip-details`, `::view-transition-*(active-card)` and
`::view-transition-*(root)` styling, `:active-view-transition-type(forward|back)`
direction-keyed animations, and `html[data-browser="…"]` browser-targeted overrides —
live in `apps/web/src/transitions.css`. It's imported from `styles.css` at the top.

When adding or editing transition behaviour, edit `transitions.css`. Do not put view-
transition rules back into `styles.css` — the split exists so the (substantial) transition
logic doesn't tangle with base tokens, utilities, and component styles.

### Cross-file moving parts to know about

- `HmrcCard` sets `style={{ viewTransitionName: 'active-card' }}` on the clicked card via
  React state in `HmrcResults` (`flushSync` on click so the DOM is committed before
  TanStack Router calls `startViewTransition`). The Safari block in `transitions.css`
  overrides the active-card name to `none` via
  `[style*="view-transition-name"] { ... !important }` because that's the only way to beat
  an inline style from CSS; the block is dormant while `browser-init.ts` shims
  `startViewTransition` on non-Chromium engines (below).
- The `data-browser` attribute on `<html>` is stamped pre-hydration by
  `scripts/browser-init.ts`. Generic mechanism — add `html[data-browser="chrome"] { … }`
  rules in `transitions.css` for future per-browser tweaks.
- Forward navigation passes `viewTransition={{ types: ['forward'] }}` on the `Link` in
  `HmrcCard`; back navigation passes `['back']` on the back link and the Esc navigate in
  `components/BackToSearch.tsx`.
  Other navigations (e.g. search-param updates) deliberately do NOT pass `viewTransition`.
- Browser back/forward pops animate via `defaultViewTransition` in `router.tsx`
  (`resolvePopTransitionTypes`): home ↔ details pops only — everything else returns
  `false`, which is what keeps search-param updates instant. Direction comes from
  `state.__TSR_index` (a decreasing index is provably a back traversal; forward-index
  motion landing on home, e.g. the header-logo push, stays instant). The resolver also
  stamps `data-page-flip` (pops have no click handler) and skips under reduced
  motion. It requires
  the OLD page's structural marker (`.page-flip-details` / `.page-flip-listing`) to
  exist — the root `RouteError` renders at the failed route's URL, and its
  `history.back()` must stay instant, not flip the crash screen. **The option is gated
  on `supportsTypedViewTransitions && isBlink`**: the typed-VT gate stops an ungated
  object default from running an untyped transition for EVERY navigation (search
  keystrokes included); the
  `isBlink` gate stops the resolver's per-pop DOM work on Safari/Firefox, where
  `browser-init.ts` shims `startViewTransition` to a no-op (WebKit + Gecko can't
  composite backdrop-filter in a VT snapshot). Old-iOS pops are instant by design.
- Safari and Firefox run no app transition: `browser-init.ts` shims
  `document.startViewTransition` to a no-op on every non-Chromium engine. An iOS
  edge-swipe back therefore has no transition to double-animate and needs no gesture guard.
- A forward pop onto details replays the click morph: the resolver names the origin
  card via a direct inline-style DOM write (React state can't commit before the OLD
  snapshot capture; the node unmounts with the nav), sweeping stale inline names first
  — in BOTH directions, a leftover cmd+click name must not pair on a back pop — since
  duplicate `active-card` regions abort the transition. The card path is
  `CSS.escape`d (router pathnames arrive DECODED; a quote would otherwise throw
  mid-commit and strand the navigation), and the card is named only if its bbox
  intersects the viewport: `useWindowVirtualizer`'s overscan keeps ~5 off-screen rows
  mounted, and a morph from an off-viewport bbox streaks across the page and paints
  over the header. Otherwise the details content just fades in.
- **Every transition-triggering nav must ALSO call `stampPageFlip('forward'|'back')`**
  (utils.ts) in its click/key handler, synchronously before the navigate. It sets
  `data-page-flip` on `<html>`, which the Safari-scoped rules in `transitions.css` key
  on instead of `:active-view-transition-type()`: TanStack Router only passes `types`
  to `startViewTransition` when `CSS.supports('selector(:active-view-transition-type(a))')`
  is true (router-core's gate), and WebKit only shipped that pseudo-class in Safari 18.2.
  Those rules, and so the stamp, are dormant while `browser-init.ts` shims
  `startViewTransition` on every non-Chromium engine (above): no transition runs there for
  them to style. Current stamp sites: `HmrcCard` onClick (via
  `onActivate` in `HmrcResults`), and the Esc handler + back `Link` in
  `components/BackToSearch.tsx`. The attribute is re-stamped by every such nav and inert between
  transitions, so it needs no cleanup. Chrome-only rules may keep the typed pseudo-class.

## /download owner gating — cross-file invariants

Release visibility (`desktop_releases.visibility`, default `'private'` = fail closed)
is owner-gated via `src/owner.server.ts`: a valid `vercel-flag-overrides` cookie
(sealed by Vercel with `FLAGS_SECRET`, team members only) bootstraps a durable
httpOnly `ss-owner` cookie. Rotating `FLAGS_SECRET` revokes ALL owner credentials —
that is the kill-switch (also for ex-team-members, whose cookies outlive membership).
The edge and the company data calls read the same two cookies with
`src/lib/session/owner.ts` (Web Crypto alone, as the `flags` package pulls in Node
built-ins), whose names `owner.server.ts` and `flags.server.ts` import rather than
spell. It reads `FLAGS_SECRET` as Node's Buffer does under the `flags` package,
skipping stray characters, or a secret re-entered with quotes would still open
/download and nothing else.
`isOwnerRequest` also leaves a readable, non-httpOnly `ss-owner-hint=1` beside it
(lib/ask/access-hint.ts): not a credential, it only lets the home page know at mount that
asking is open, so an owner's offer never waits on a mint and nobody else mints to find out.
The home document's `beforeLoad` sets it the same way (lib/ask/access-hint.server), and a
request that may not ask has it expired there and by the ask's mint, so a rotated secret
closes the offer on the next document. A forged or stale hint shows an offer the mint then
refuses; the server decides every request. While asking is public a visitor's document is
given no hint at all (see "Ask: who may ask, and how often").

- **A no-op `owner-bootstrap` anchor flag must stay in the `flags` registry**
  (`flags.server.ts`): the toolbar only mints the `vercel-flag-overrides` cookie
  when the Flags Explorer has ≥1 flag to toggle. It gates no UI and looks unused —
  deleting it empties the registry and silently breaks new-owner bootstrap (and
  makes the `FLAGS_SECRET` kill-switch irreversible). It is the sole registry
  entry.
- **`/download` must NEVER get a cache routeRule** (route-rules.ts): the loader
  SSR-renders owner-specific content (private releases + Publish buttons from
  `getOwnerDesktopReleases`), which is only safe because documents render
  per-request. Caching the document would serve an owner's HTML to everyone.
- **`getDesktopReleases` must stay cookie-BLIND**: its RPC response is edge-cached
  (LONG + `desktop-releases` tag) and shared by all viewers. Per-viewer data belongs
  only in `getOwnerDesktopReleases`, which sets `private, no-store` and must never
  gain an s-maxage.
- **Owners render `getOwnerDesktopReleases`' full snapshot INSTEAD of a merge**: the
  owner fn returns public+private together because merging the cached public list
  with a private-only list duplicates/drops the flipped release while the two
  queries refetch at different speeds after publish/unpublish.
- Visibility flips propagate via the tag purge in `setReleaseVisibility` (gated on
  `VERCEL_CACHE_INVALIDATION`, like the release POST endpoint's). If you change the
  tag name or caching, keep mutation-purge and cache-tag in lockstep.
- **`beforeLoad` resolves owner membership; the loader forks on it**: the owner
  check is local cookie crypto (no backend), so the load never stalls on it. The
  loader skips the public-releases fetch for owners (`context.owner`) so their SSR
  never blocks on it, but the component's public useQuery must stay UNconditional:
  it warms the list post-hydration so an ss-owner credential dying mid-session
  swaps to the public view instead of flashing the "coming soon" empty state.
  (`/download` itself is public — no feature-flag gate.)
- **`loadReleases` must stay a single SQL statement** (release-window subquery
  LEFT JOIN assets): one snapshot means a concurrent publish/unpublish flip can't
  tear the payload. Splitting it back into two queries can list a release without
  its assets and edge-cache that for up to 30 days (the purge has already run).
- The release workflow never sets visibility — new releases are born private via the
  column default; only the owner-only Publish/Unpublish buttons on /download flip it.

## Ask: who may ask, and how often — cross-file invariants

Asking is the owner's alone until `VITE_ASK_PUBLIC=1` opens it to every visitor,
each device under a budget of the tokens its asks may have the judge use
(`ASK_DAILY_TOKENS`) and a day's cooldown once they are used up.
`lib/ask/access.server.ts` says who a request asks as (`askStanding`: owner,
local, public, nobody) and `lib/ask/admission.server.ts` is the one admission
the mint, the plan and each further slice pass.

- **Public is a constant of the build** (`lib/ask/public.ts`), not a runtime
  read: the home route's first render offers the hero's ask row from it, and
  the server's render must offer the same or the page mismatches on hydration.
  A visitor's document is given no hint cookie while it is on. The /download
  preview and a known cooldown are learnt in the route's layout effect for the
  same reason, never in the first render (`lib/ask/at-mount.ts` decides what
  it learns). The offer to ask a typed text waits
  for that effect too (`mounted` in `askOffers`), open access or not: Enter's
  offer rests on the name search having found nothing, and a search streamed
  with the document can settle between the server's render and hydration. The
  box's arrow waits with it, as the server renders none.
- **The arrow and Enter ask by different rules** (`lib/ask/eligibility`, met
  in `askOffers`, `lib/ask/session`). The
  box's arrow asks any text of three words or more, whatever its name search
  found or has yet to find (`arrowOffered`, on the text as the box holds it).
  Enter asks only once that search has settled with nothing (`askEligible`,
  on the committed text):
  with rows by name it opens the highlighted one (`useResultsKeyboardNav`),
  and the first row is highlighted by default. Do not make Enter ask over
  rows: a long name plus Enter would ask in place of opening its top match.
  Enter opens a row only while the rows are for the text the box holds
  (`listTakesEnter`, `lib/ask/enter`): typed on since, they are the earlier
  text's until the new one is committed, and Enter is the box's. The box's
  text is read from the box itself at the press, against the text it was
  given to show (`boxShows`, `lib/ask/session`): a Back can change the
  committed text under a focused box, which keeps what was typed.
  ⌘ or Ctrl with Enter is the arrow's key, pressed in the box (`shortcutPress`,
  `lib/ask/enter`): it asks wherever the arrow is offered, is never the box's
  own submit, and its key caps sit left of the arrow where a keyboard drives
  the box.
  The token is still minted where Enter's offer shows, not where the arrow
  does: an arrow pressed over rows mints as it asks, so a name search alone
  never mints. An ask over rows that gives no listing adds no line above
  them: the rows stand as found by name, and a question's results are told by
  its own chips and ring. Only a wait for the daily limit is said there.
- **A visitor is never answered unmetered.** Without `ASK_DAILY_TOKENS`,
  `ASK_DAILY_TOKENS_NETWORK` and `ASK_DAILY_TOKENS_SITE`, or with no network
  to count it under, a public request is refused, and an ask whose hold cannot
  be written is `unavailable`. Do not let either fall through to the judge.
  The owner asks without a budget and without the browser check.
- **An ask is counted against three totals**, held in this order
  (`countedFor` in `lib/ask/admission.server.ts`): its device's, its
  network's, the site's. Each is a row of `ask_usage` with its own budget,
  window and cooldown, written by the same statements. A hold refused at one
  gives back the holds already taken (a settle of 0 in each one's own window)
  and tells that total's time; an admitted ask is charged the same amount on
  every total. More
  than one total can be waiting at once, so the browser keeps the later of
  the times it is told (`laterCooldown`), never the one told last.
- **A network's and the site's rows are keyed apart from any device's**
  (`lib/ask/subjects.server.ts`): `net:` and a keyed hash of the address's
  scope (`lib/session/address`), never the address, and `all:`. Neither is a
  device key in form, so `deviceKey` (rpc-input) never yields one. Both carry
  the deployment (`VERCEL_ENV`, else `local`): previews and local runs share
  the table with production, and a deployment's asks count only against its
  own network and site rows. A device's row is shared by all of them.
- **The site's total stops asking for every visitor when it is reached**, for
  a full cooldown, as a device's stops that device. Deleting its row reopens
  asking at once.
- **An ask is admitted on a hold and charged afterwards**
  (`lib/ask/allowance.server.ts`): what it uses is known only once the judge
  has answered, so `holdStatement` sets `HOLD_TOKENS` aside in `held` while it
  runs, and `settleStatement` gives that up and adds what the ask used to
  `tokens`. A handler that admits an ask owes it exactly one `charge`, however
  the ask ends (the `finally` in `planSearch` and `rankMore`): one left out
  leaves the hold set aside until the window ends, which takes room from the
  budget, and one called twice would give up a hold that was never set. The
  hold must stay about the most one call can use, or asks sent together run
  past the budget before any is charged: an ask sets aside the larger of
  `HOLD_TOKENS` and the least it will be charged (`reserveFor`), the same on
  every total, and its settle gives up that same amount.
- **Only tokens used start a cooldown.** A total has room while `tokens` and
  `held` together are under its budget. Room taken up by holds alone is
  `busy`: the ask is `unavailable`, no time is told, and there is room again
  as those asks settle. The cooldown starts in the settle that brings
  `tokens` to the budget, or in a hold that finds them there.
- **A settle writes only the window its hold was set in.** The hold returns
  the window's start as the database says it (`opened`, text, so nothing is
  rounded on the way), and `settleStatement` matches on it: an ask that
  settles after the device's window has begun again writes nothing, where it
  would have taken a later ask's hold off the new total.
- **Every ask is charged at least `minimumCharge`**, whatever it used. One the
  browser check turns away is charged it on its device's and its network's
  totals only: the site's hold is given back whole, as the site's total counts
  admitted asks alone. A check that could not run gives every hold back whole.
- **A visitor's mint is charged to its network** (`chargeMint` in
  `lib/ask/admission.server.ts`): a share of the least an ask costs
  (`mintCharge`), before the browser check is asked, so the tokens issued to
  one network are bounded by its budget as its asks are. The device's and the
  site's totals are only read at a mint, and read first: a mint either tells
  to wait is charged nothing.
- **A further slice is an ask** (`rankMore`): it reaches the judge as a
  question does, so it is admitted and charged exactly as `planSearch` is.
  `searchRanked` is not: it reads the rows of an answer already given, and a
  listing must keep paging through a cooldown.
- **The hold decides and writes in one statement** (`holdStatement`): a row
  waiting out a cooldown is left unwritten, and so is one with no room, and
  `admitted` says whether the ask found room. Split into a read and a write,
  asks sent together each pass. The unit tests render the statements; they do
  not run them. After changing one, run it on a real Postgres (the admission's
  order and the statements' window, hold, busy, settle, late settle, cooldown
  and prune cases are the checks worth repeating).
- **The browser check decides the ask whatever `BROWSER_CHECK_ENFORCE` says**:
  the mint refuses a client it names automated, and a plan or a slice goes on
  only for one it names a person. That switch is the extras' and the
  sessions' rollout, not the ask's.
- **Both device-key lists refuse the ask** (`isListed`): the extras' and the
  sessions'. A key refused anything is refused the ask too.
- **One length for the window, the cooldown and what the browser is told**:
  `COOLDOWN_SECONDS` (`lib/ask/cooldown.ts`). The statements splice it and the
  stored time's sanity bound is measured in it.
- **The time kept in the browser (`ss-ask-cooldown`) is a convenience**: it
  spares a refused call and tells a returning visitor at once. The server
  decides every request, and a time further ahead than two cooldowns is
  discarded, so a clock put back cannot close asking for good. A document
  carrying the owner hint does not read it at mount: the owner asks without
  a budget. A wait told is kept at once (`keepCooldown`), mounted or not, and
  never over a later one. Open tabs hear the store change (`onCooldownKept`)
  and settle on the latest wait (`heardCooldown`): no lock is taken across
  tabs, as nothing relies on the store.
- **A wait just told is never over** (`toldCooldown`, applied by the loader
  as it receives one): the server's clock is the one that counts, so a time
  this device's clock says has passed is held a minute from now. Taken as
  told, it would end at once and the page would mint again, over and over,
  for as long as the clocks disagree.
- **The loader holds every call to the latest wait it knows**
  (`createAskLoader`), whichever answer named it, and the route holds it to
  the wait it shows (`holdAsksUntil`), so one kept for the device or told
  another tab counts too: until it ends nothing is minted or sent from that
  document, and the token goes with every wait, so the first call after one
  mints afresh. One check (`gate`) stands before everything the document
  would send or say, read in the same turn as what it guards: a check parted
  from its use by an `await` lets through a wait told in between.
- **/privacy names the usage total and the stored time.** Change what is
  kept, or for how long (`pruneStatement`), and change the page with it.

## Company documents set their own Cache-Control

- **Only `/api/tiles/**` and `/sw.js` may set caching in a route rule**
  (route-rules.ts, locked by route-rules.test.ts: no `*Cache-Control` header
  and no `cache`/`swr`/`isr`/`prerender` anywhere else). Nitro writes
  route-rule headers onto the H3 event before the handler runs and merges them
  OVER any 2xx `Response` the handler returns (h3 `prepareResponse`), on Vercel
  too: the function applies route rules itself, and Vercel's edge adds its
  config copy to responses that set none. A 30-day `/company/**` rule silently
  replaced the loader's per-request value, so degraded documents were cached
  30 days instead of 5 minutes; a `/download` rule would replace the owner
  document's `private, no-store`.
- **Every edge-cached `/company/**` response sets its own**: 200 documents via
  `setSsrCacheControl` in the loader, thrown redirects via
  `redirect({ headers })` (event headers reach 2xx responses only), and a
  long-cached redirect names the `company-pages` tag there too. 404s are
  deliberately not edge-cached: only the boundary route's `headers` option
  (the root's, keyed on `match._notFound`) could reach one. router-core's own
  canonicalisation 307s (trailing slash, empty `?search=`) carry no header and
  are not edge-cached either.
- Check header changes against a production build, not the dev server:
  `bunx turbo run build --filter=./apps/web`, then
  `PORT=3101 bun apps/web/.output/server/index.mjs` from the repo root. That
  shows the function only: for 3xx/4xx also read the first `routes` entry
  matching the path in `apps/web/.vercel/output/config.json` from a
  `NITRO_PRESET=vercel` build.

## Company pages: in full for crawlers, by data call for everyone else — cross-file invariants

`DOCUMENT_MODE` (Vercel env): unset is off (every company page is served in
full), `observe` logs every decision and changes nothing, `enforce` acts
(logging documents and refusals). The edge middleware (`src/lib/session/`)
gives a crawler address (Global Config `crawlerRanges`) and the owner the full
document, and anyone else the app shell, whatever session they hold; the shell
stands in only for a live company's exact slug, so an unknown or renamed slug
renders in full and the loader can 404 or 301 it. The shell's data comes
from one POST server function, `getCompanyPage` (`api/companyPage.ts`), which
asks the browser check on every call, as the extras do, and answers `denied`
when the check names the caller automated while company pages and the check
are both enforced (`pageAllowed`), so the switch's rollback reaches it too.
At the edge a data call needs a session (the httpOnly `ss-session` cookie, bound
to the visitor's address, naming the device it was issued to, and issued by
`POST /api/session`), unless it comes
from a crawler address or the owner's browser, or the edge cannot decide (no
crawler ranges, no address, no secret), when it passes.

- **The document decision runs at the edge** because company documents are
  edge-cached; a decision in the function would never see a cache hit. The
  data call is never cached: its answer depends on the check.
- **The owner is trusted throughout** (`src/lib/session/owner.ts`, see
  "/download owner gating"): the owner's browser gets the full document, its
  data calls pass the edge without a session, `POST /api/session` issues it one
  without asking the check, and its data and extras calls skip the check
  (`ownerOrBrowser`). Without the edge's pass or the data call's skip, a page
  the owner opens in full fails on its next client-side navigation; the other
  two spare the owner's browser a refused ask and refused extras.
- **A company page's own data leaves the server two ways only**: a full
  document (a crawler's or the owner's), and `getCompanyPage`. Its reads
  (`companyBySlug`, `companyProfile`, `companyTimeline`) are
  `createServerOnlyFn`, never server functions, so no other call can answer
  with them; `resolveCompanySlug` answers the legacy URL's 301 with the slug
  alone. The loader reads a page through `companyPageQueryOptions`: directly on
  the server, by the data call in the browser. The search listings answer with
  listing fields only, by session too (below).
- **The search listings are session calls** (`searchHmrc`, `searchFiltered`):
  GET, the edge checking the session ahead of the cache (the filter listing is
  edge-cached for 5 minutes; the name search sets no caching). They carry no
  browser check of their own, as the check stands in front of POST calls only;
  the session's fetch sends a GET `s-` call as it is. The ask's ranked listing
  (`searchRanked`) is the one POST among them, by design: its ids are one
  visitor's answer and never enter a URL, so the check's hold applies to it as
  to every POST call, though no handler of it asks the check. The home loader streams a
  search's first page with the document only where a company page is served in
  full (the owner, a crawler), or for everyone while `DOCUMENT_MODE` is not
  `enforce` (`rendersListing`, `lib/session/listing.server.ts`; which search it
  starts is `startListing`'s); anyone else's results load through their session.
  Its isomorphic wrapper (`listing.ts`) must not define what its server half
  calls: an exported function stays in the browser's bundle with everything it
  imports. `?render=client` on the home page shows a visitor's page anywhere,
  locally too.
- **A listing that cannot load says so** (`listingState`): `failed` only with
  no data at all (a failed refetch keeps an empty result as found), and a next
  page that failed (`moreFailed`) is not asked for again by scrolling, which
  would ask at once and without end, until the visitor's `Try again`. The search
  hooks never retry a refused session (`retrySessionCall`: the call has already
  renewed). The scroll restore waits for rows, which a visitor's page gets
  after its session, not with its document.
- **With the switch off, a session call made while the page's first ask is out
  still waits for it**: the browser cannot tell the modes apart. The data call
  itself asks no check then (`pageAllowed`), and Instant Rollback is the full
  off switch.
- **Only a company's own slug reads past the slug lookup** (`loadPage`):
  another spelling, a rename or a miss only redirects or 404s, so its profile
  and timeline (and any Companies House call) are never read for it.
- **A server-side read's failure is logged once and reaches the page as the
  generic error** (`fetchCompanyPage`), as the server-function middleware
  (`start.ts`) does for a call. In the browser, a cached page refetched for what
  it lacked stays as it was when the refetch fails.
- **The company route is never preloaded** (`preload: false`): a hover or a
  touch loads its code alone, as every data call asks the check.
- **The edge matches on the routed path** (decoded, lower-cased), as the router
  matches in any case and decodes escapes. Any other spelling of a company page
  301s to `/company/<slug>`; a data call is decided however it is spelled.
- **Company data renders only at its page's own path.** The edge's redirect is
  the guard; the route's `ssr` backs it up by serving the shell to a path that
  differs in case (h3 decodes escapes before the app reads the path, so it
  cannot see those). It serves the shell only for a live company's exact slug
  (`isLiveCompanySlug`): an unknown or renamed slug renders in full, so the
  loader 404s or 301s it.
- **The shell has its own cache key**: the edge rewrites it to the same path
  plus `?render=client` (`RENDER_PARAM`), so the plain URL only holds the full
  document.
- **The company route must keep declaring `render`** in `validateSearch`, or
  router-core redirects the shell URL to the plain one. `head` titles the shell
  from its slug (`shownWithoutData`).
- **The shell carries no company data**: not in markup, dehydrated state or
  structured data. Nothing that reads the database may be added to its `head`
  or `pendingComponent`, and the `ssr` slug check returns only a boolean.
- **Sessions:** a check that cannot run issues a one-hour session; a renewal
  the check refuses leaves a held session to run out (a suspended device's,
  below, is taken away); `BROWSER_CHECK_ENFORCE` off issues sessions whatever
  the check says. The browser asks on load only without a session with time to
  run.
- **A session names the device it was issued to** (`token.ts`: the device key
  sits in the signed value, `-` for none, its shape `DEVICE_KEY_RE`'s). The ask
  sends the document's device key as `{ key }` (`createAsk` in `client.ts`,
  through `documentDeviceKey`, which the pings share), waiting up to
  `KEY_WAIT_MS` for it. A page that will ask starts the key as `client.ts`
  loads, so the ask rarely waits; the check's hold on the ask is timed from
  when it is sent. A session naming no device is a one-hour one, kept without a
  check while the page still names none; a renewal whose key did not arrive
  keeps the device its held session names. A held session is confirmed without
  a check only while the page names its device or none. The edge does not
  compare the device presenting a session with the one it names: the device in
  it is what the sessions' list is checked against.
- **Device keys refused a session are a list of their own** (Global Config
  `sessionSuspendedDeviceKeys`, apart from the extras' `suspendedDeviceKeys`;
  `device/suspended.ts`). A device on it is refused a session under `enforce`,
  asking with its key or holding one issued to it, ahead of any held session
  being kept, with every session cookie cleared; a session issued to it is
  refused at the edge (`decide`, the list read at most once a minute); `observe`
  only logs. The owner is issued one regardless.
- **The hint cookie is `ss-session-expiry`.** A session value with no device in
  it (the shape before sessions named one) reads as naming none until it runs
  out, so no held session is refused for its shape, and the cookie's earlier
  name, `ss-session-hint`, is cleared wherever the hint is set or cleared.
- **The browser check holds the session ask until its challenge has run**, and
  a slow device can take a long while. So the ask's answer is timed from when
  the check lets it go (`sessionAskReleased`: a fetch wrapper installed before
  the check starts sees the release), and the hold has a longer bound of its
  own. An ask that fails before the check lets it go means the check cannot
  run, and no ask is made while it cannot: one would wait out the bound on a
  script that never loads.
- **The browser check starts before any POST call** (a company page's data
  among them): the session's fetch starts it, as a page can make the call
  before the root effect that starts it has run, and a call that leaves before
  the check wraps the fetch carries no challenge.
- **The check's hold on every POST call is bounded as an ask's is**
  (`sendChecked` in `client.ts`, timed from `callReleased`), as the check holds
  every one. A call the check fails (its script failed, which it reports with an
  event, not an error) or holds past the bound goes out past it
  (`fetchUnchecked`), for the server to decide without a challenge, and so does
  every later one while the check cannot run. A held call is withdrawn (its own
  abort signal), or the check would send it a second time once its challenge
  ran. Calls are let go by that signal, which the check passes through, not by
  path: it lets calls to one path go in any order.
- **The check runs again once it shows it can** (`checkRuns`): it lets an ask
  or a withdrawn call go, or starts its challenge afresh, as it does on coming
  back online and on the page being shown again (`onCheckReset`). Without that,
  one failed script load cost a visitor every company page until a reload.
- **The server's verdict has a time limit** (`browserVerdict`, 5 s): the
  service's own call is unbounded, and every company page waits on it. Past it
  the check has failed, which lets the request through. Off (`DOCUMENT_MODE`
  unset), the data call asks no check at all.
- **A renamed or variant slug redirects in the browser too**: most first loads
  render there (the shell). The data call is never cached, and a moved or
  variant slug's page is always refetched (`companyPageStaleTime`), so a
  redirect never follows a stale answer.
- **The shell's frame mirrors the page** (`CompanyScaffold.tsx`). A layout
  change to the company page is made there too, or the page jumps when its
  data lands.
- **Data calls without a session are refused at the edge**, before any
  function runs. `SESSION_CALLS` (`getCompanyPage`, `getCompanyExtras`,
  `searchHmrc`, `searchFiltered`, `searchRanked`) get `s-` ids (`call-ids.ts`);
  `calls.test.ts` fails if one moves, or if a
  server function is placed in neither list. The browser's fetch (`start.ts`)
  holds an `s-` call made with no session until the page's first ask lands, so
  a first visit sends no refused call. It renews the session on a refusal and
  retries once, then throws `SessionRequiredError`; a refusal after a first ask
  that got a definite no stands, and one whose answer stalled asks again first.
  After a TanStack Start upgrade, check the build still carries `s-` ids.
- **Whatever cannot be decided is served in full** (no crawler ranges, no
  address), and a data call passes the edge without a secret.
- **/download preview frames never ask for a session**: they share the page's
  cookie and wait for its `ss-session-expiry`, as long as the page's ask may take.
  They do run the browser check, which their data call carries.

## Company pages: how many a session may open in a day — cross-file invariants

A session's views of company pages are counted, and refused for a day once
they reach an allowance: `PAGE_DAILY_VIEWS` for the session's own total, and,
where set, `PAGE_DAILY_VIEWS_DEVICE` for its device's on any network and
`PAGE_DAILY_VIEWS_NETWORK` for its network's for any device.
`lib/page-limit/admission.server.ts` is the one admission both data calls pass
(`getCompanyPage`, `getCompanyExtras`), and `lib/page-limit/allowance.server.ts`
holds the statements over `page_usage`.

- **Unset is off.** With no allowance set, or `DOCUMENT_MODE` unset, nothing
  is read or counted: no session, no statement. `observe` counts and logs what
  it would refuse; only `enforce` refuses. The values stay out of the repo.
- **Only a session's views are counted**, read in the function as the edge
  reads one (`heldSession`, `lib/session/held.ts`). The owner's are not, and a
  request holding no session is let through: at the edge only a session, the
  owner or a crawler address passes.
- **A session's own total is kept under what the session is bound to**: its
  network and the device it names, the one in its signed value, never a key
  the call's input names (`sessionSubject`). A session issued again for the
  same pair goes on with the same count, and one naming no device is counted
  with the others of its network that name none.
- **A device's total follows the device across networks, and a network's
  covers every device on it** (`deviceSubject`, `networkSubject`). A session
  naming no device has no device total.
- **The totals are counted narrowest first, and a view refused on one goes no
  further** (`admitView`): the session's own, its device's, its network's. A
  view a wider total then refuses stays counted on the narrower ones. The
  wait told is the latest among all the view's totals, each read as the view
  is refused: a narrower one may have begun its wait since this view counted
  it.
- **A view is counted after the browser check and before anything is read**
  (`answerPage`, and the extras' handler): a call the check refuses is counted
  against nothing, and a view is counted whatever its read then finds.
- **A page's data and its extras are counted apart, under the same
  allowances** (`ViewKind`): a page with extras is one view of each.
- **Every subject names its deployment** (`VERCEL_ENV`, else `local`):
  previews and local runs share the table with production and never write its
  rows. A network is kept as a keyed hash of the address's scope, never the
  address, and not the hash the ask keeps.
- **The count decides and writes in one statement** (`countStatement`): the
  view that brings the count to the allowance is admitted and starts the
  cooldown, and a row waiting one out is left unwritten. Split into a read and
  a write, views sent together each pass. The unit tests render the
  statements; they do not run them. After changing one, run it on a real
  Postgres (the window, the cooldown's start and end, a wait ended by hand, a
  changed allowance and the prune are the checks worth repeating).
- **A count that cannot be written lets the view through** and says so in the
  log: a deploy ahead of the table's migration, or a database that is down,
  never closes company pages.
- **A wait is ended by hand by deleting its row**, or by moving its
  `cooldown_until` into the past: either way the next view starts the count
  again at one.
- **Spent rows are cleared behind a count** (`pruneStatement`), so with the
  limit switched off nothing clears them: empty `page_usage` when it is.
- **The limit is told to the browser's data call alone.** A full document's
  read is never counted (`fetchCompanyPage`'s server half reads directly), so
  `PageLimitError` is thrown only in the browser. It must stay so: an error
  that crosses from the server's render keeps its message alone, and the
  route could no longer tell it from any other failure (`limitedUntil`).
- **A company page notes a view whether its data was read or refused**
  (`useCompanyView`, in the page and in the screen that stands in for it past
  the limit): one view ping for each company shown, as one data call is made
  for each. The hook belongs in both, or the two fall out of step.
- **The browser keeps nothing of it.** The page says the time the server
  told (`limitNotice`, `components/CompanyLimit.tsx`) and the next call asks
  again. A `limited` answer is final for its call: the page's loader throws
  `PageLimitError`, which the route's `errorComponent` shows in the page's own
  frame and never reports as a failure, the extras' loader mints no fresh
  token for one, and the agent tool names the limit and its time
  (`limitToolNote`) where any other failure says to try again.
- **A page read is kept for the window in its document, and not counted
  again there** (`PAGE_KEPT_MS`: the `gcTime` of the page's query, through
  `companyPageCache`, and of its extras', through `companyExtrasCache`). A
  return to a company read within the day makes neither call; a reload or
  another tab reads it afresh, and so does a reading kept as a miss, a moved
  slug or a degraded page (`companyPageStaleTime`). Extras refused are not an
  answer to keep: a return asks for them again once `EXTRAS_REFUSAL_FRESH_MS`
  has passed, or a refusal would stand for the day. The time kept is derived
  from the window's length: shortened on its own, a return inside the window
  is counted a second time.
- **/privacy names the totals.** Change what is kept, or for how long
  (`pruneStatement`), and change the page with it.

## /download live Preview — the app iframing itself

`<Preview company platform wallpaper?>` (components/Preview.tsx) renders the real
app in a same-origin iframe at the shell's 1280×860, scaled into a fake desktop
window (PreviewTitleBar chrome replica) over a wallpaper, then drives it like a
user (usePreviewScenario: hydrate → type → real search → click → details page).

- **The iframe's `name` must stay `DESKTOP_PREVIEW_WINDOW_NAME`**
  (`utils/desktop-preview.ts`): `window.name` is the only parent-settable channel
  readable before inline head scripts run. Preview mode = name match AND
  `self !== top` (both in desktop-init and isDesktopPreview) — window.name is
  forgeable by any site via `window.open(url, name)`, so the framed-only check
  keeps a hostile opener from flipping a real top-level tab into headerless
  preview behaviour. `desktop-init.ts` keys THREE behaviours on it pre-paint:
  stamping `data-desktop` (hides the web header, same as the Electron shell),
  patching `history.pushState` → `replaceState` (iframe SPA pushes join the
  tab's joint session history — without the patch the parent's Back button
  steps the demo backwards instead of leaving), and shadowing `sessionStorage`
  with an in-memory store (same-origin iframes share the tab's real
  sessionStorage; unshimmed, the embedded app consumes the parent's
  `hmrc-scroll-y`/`hmrc-highlight` back-nav keys and its router clobbers the
  shared `tsr-scroll-restoration` blob on unload). The shim also means
  DESKTOP_INIT_SCRIPT must stay ordered BEFORE SEARCH_INIT_SCRIPT in
  __root.tsx's head — search-input-init reads sessionStorage.
- **Framing headers must stay same-origin, not DENY** (route-rules.ts `/**`
  routeRule): `X-Frame-Options: SAMEORIGIN` + `frame-ancestors 'self'`. Reverting
  to DENY/'none' blanks the preview; cross-site embedding is still blocked.
- **Focus-stealing needs BOTH guards**: the iframe is `inert` AND SearchBar gates
  `autoFocus` on `!isDesktopPreview()` (via `shouldAutoFocusSearch`). Don't drop
  either — `inert` propagation into iframes has browser variance, and an ungated
  autofocus yanks focus (and scroll) from /download on load.
- **The iframe mounts deferred** (`frameReady` in Preview.tsx: window `load`
  event — with a 4s safety net — then `requestIdleCallback`, setTimeout on
  Safari) so the second app copy doesn't compete with /download's own boot.
  A launch splash — a replica of the shell's (the `--bg-page-edge` ground with
  `Logo`'s default mark, so it follows the theme; mirrors `INITIAL_BG` in
  apps/desktop/src/main/index.ts, keep in lockstep) — fills the window from the
  first measured frame and fades out only
  when the iframe fires `load` (guarded against the initial about:blank
  'complete'), so the window never sits as a bare dark pane. (True no-JS still
  shows just the empty frame: the 1280×860 box is visibility-gated on the
  JS-measured pane scale.) `usePreviewScenario` takes `ready` and gates its
  effect on it — refs changing alone never re-run effects, so dropping the
  param strands the demo unstarted.
- **PreviewTitleBar.tsx + Preview.module.css mirror the shell chrome**
  (apps/desktop/src/renderer components + style.css tokens; window 1280×860, bar
  46px, traffic lights at x:34/y:16). The shell measures the title's inset from
  its cluster edges at runtime; the preview can't, so `TitlePill` hardcodes a
  per-platform snapshot (mac left-361/right-202, win/linux left-273/right-316) —
  re-measure and update it if the shell's logo/nav/control sizing changes.
  Chrome changes in apps/desktop must be hand-mirrored here — including `cleanTitle` in
  src/utils.ts, a copy of the shell's (apps/desktop/src/main/site.ts); keep the regexes
  identical (both copies are locked by matching tests — utils.test.ts / site.test.ts). Responsive (`sm:`) variants are
  deliberately baked to the ≥sm rendering: parent-page media queries would
  otherwise restyle the chrome, while the iframe's own queries correctly use its
  1280px viewport.
- **Preview iframes must stay out of telemetry**: `beforeSend={dropPreviewEvents}`
  on Analytics + SpeedInsights in __root.tsx, and VercelToolbarMount early-returns
  via `isDesktopPreview()`.
- **`<TanStackDevtools>` must stay an unconditional top-level element** in
  __root.tsx: the devtools-vite prod strip removes the element but not a wrapping
  `cond && (...)`, leaving `cond && ()` — a build-time SyntaxError from the router
  code-splitter's re-parse.
- **Theme is mirrored live, not re-derived**: a Preview effect watches the parent
  `<html>` class and applies class + `color-scheme` to the iframe document
  (matching applyThemeMode); the app's own `useIsDark` observers (map tiles,
  skyline) react to that class. Initial load agrees via shared localStorage — the
  observer exists for post-load toggles on /download.
- The scenario detects hydration via React's `__reactProps$*` expando on the
  input and types through the iframe realm's native value setter + `input`
  events; `prefers-reduced-motion` skips the tour via `/?search=` instead.
- **Camera choreography zooms the SCENE, not the iframe content**: the hook
  emits a `PreviewShot` (a live `getBoundingClientRect()` rect in iframe-
  viewport coords, or `rect: null` for the wide shot); Preview's `shotTransform`
  maps it into pane coords (INSET_X/INSET_TOP + base scale — keep those
  constants and the anchor's inline % placement in lockstep) and transforms the
  wallpaper+window layer within the fixed pane, so moving in grows the whole
  window past the card edges like a camera approaching the app. The transitioned
  scene layer must stay separate from the untransitioned base-scale layer, and
  reduced-motion never moves the camera. The wallpaper's lens blur reads as
  rack focus ONLY because blur endpoints are proportional to the zoom
  (`LENS_BLUR_PER_ZOOM × (zoom − 1)`) and both transitions share the shot's
  duration + `CAMERA_EASE` — identical timing makes blur track zoom exactly,
  even mid-interrupt. Don't give the filter its own duration/curve, and keep
  the lens layer oversized (`-inset-6`) so the blur's edge fade stays outside
  the pane.

## Screensaver — cross-file invariants

`<ScreenSaver />` (components/ScreenSaver.tsx) takes the whole window after a
surface-dependent stretch of quiet: three minutes in a browser tab, one in the
desktop shell (`idleTimeoutFor`), and never on a coarse/absent pointer — a
handset blanks its own screen, and reading a page without touching it is the
normal case there. The web threshold must stay the longer of the two: reading
produces no input, so a short one interrupts the most engaged reader on the
site. The curve maths, fit and palette are pure in
`lib/screensaver/coil.ts`; the idleness rules are pure in
`lib/screensaver/idle.ts`; `hooks/useIdle.ts` is the only DOM wiring. Both pure
modules are locked by tests — the envelope test re-derives `COIL_ENVELOPE` from
`sampleCoil`, so a change to the curve fails rather than silently clipping.

- **The curve is not ours and the credit is not decoration**: it is a
  `#つぶやきProcessing` sketch by @yuruyurau (full attribution, including the
  original one-line source, at the top of `lib/screensaver/coil.ts`). The on-screen
  credit line (`.credit`) is the licence to use it — do not remove it, and if the
  curve is ever swapped for another, swap the credit with it.
- **It must render LAST in `__root.tsx`** — after `UnionJackCursor` and
  `AppSplash`. All three sit at z-index 2147483647, so DOM order is the only
  thing that puts the screensaver over the custom cursor.
- **The bokeh field is driven by ONE number per highlight**: its depth. `|depth|`
  is the circle of confusion, so it sets the disc radius; brightness is the same
  light spread over that disc, so it follows inversely; and the sign decides
  whether the highlight draws over the coil or under it. Don't animate radius,
  alpha and layer separately — they are one piece of physics, and splitting them
  is what makes bokeh read as three unrelated effects. The discs are pre-rendered
  sprites (`bokehSprites`) blitted per frame: building a radial gradient per
  highlight per frame is the obvious version and it is much slower. Colours come
  from `coil.ts`'s own exported stops, so the field can't drift from the creature.
- **The dark theme's red tentacles are a two-pass draw**: `sampleCoil` emits each
  sample's `spread` (its offset from the spine, which is exactly `|q|`), and the
  renderer paints body then strands with one `fillStyle` each — 10k dots either
  way. It only stays flicker-free because the share above `TENTACLE_SPREAD` holds
  steady across the whole cycle; `coil.test.ts` locks that, so retuning the
  threshold fails loudly if it starts pulsing.
- **The wordmark lands ON the header logo, pixel for pixel** (verified 0px delta at
  1440 and 900 wide): the overlay repeats Header.tsx's nesting and classes —
  `px-4` › `.page-wrap py-3 sm:py-4` › `inline-flex px-3 py-1.5` › `h-6 sm:h-8`.
  That is the whole effect: the app dissolves and the logo appears to stay put. Its
  horizontal placement can't drift (both use the shared `.page-wrap`), but the
  paddings and heights are mirrored classes — change them in Header.tsx and change
  them here too. `html[data-desktop]` drops the row below the 46px title bar, where
  the web header is hidden and there is no logo to hold position with.
- **`FADE_OUT_MS` (ScreenSaver.tsx) must equal `.leaving`'s
  `transition-duration`** (ScreenSaver.module.css): it's how long the overlay
  stays mounted after waking. Shorter and the fade-out is cut off mid-way.
- **The 6px drift threshold applies in BOTH directions**, and neither side may be
  dropped. Going idle: movement is measured from an `anchor` (the last position
  that counted as activity), not from the previous event, so sensor jitter under a
  resting hand can't hold the countdown open forever while a slow real drag still
  accumulates past it. Waking: measured from the position the pointer rested at
  when the screensaver took over. If there is no such position — clicks never
  record one, and the browser dispatches a move at *unchanged* coordinates to
  recompute hover when the overlay appears under a resting cursor — the first move
  only sets the reference and does NOT wake. Real movement clears the threshold on
  the next event milliseconds later; making that first move wake instead meant the
  screensaver flashed on and vanished forever for anyone who only ever clicks.
- **The waking gesture belongs to the screensaver, not the app**: `useIdle`
  swallows it (`SWALLOW_ON_WAKE` — keydown/pointerdown/wheel) with
  `stopImmediatePropagation` + `preventDefault`, or the keystroke that dismisses
  the screensaver also reaches the app's global key handlers and wipes the search
  query or activates the highlighted result. Capture phase beats every bubble
  handler, but NOT a window-capture listener registered earlier — `useSearchShortcut`
  is one, so it checks `screenSaverHoldsWindow()` itself. Any future global key
  handler registered in window capture needs the same guard.
- **The overlay must not take pointer events until the dissolve finishes**
  (`held`, FADE_IN_MS): for its first second the page underneath is still readable
  and still what the user is aiming at, so a click then has to reach the app. It
  wakes the screensaver on the way through and the fade reverses.
- **The activity listener is the hot path** (every `pointermove`): it writes one
  timestamp, and `check` re-arms itself for the remainder. Do NOT convert it back
  to clearTimeout/setTimeout per event.
- **`scroll` is deliberately not an activity event** — the back-nav scroll
  restore fires it programmatically and would reset the timer on its own.
- **`isDesktopPreview()` gate in `useIdle`**: the /download preview iframes are
  `inert`, so they receive no input and would idle instantly.
- **It runs ON the page's backdrop, it does not paint one**: the canvas keeps its
  alpha, and `html[data-screensaver='on'|'off']` fades `body`'s *children* out
  from under it. That works only because the backdrop — body's glow gradients and
  the fixed grid/dot layers — lives on `body` and its **pseudo-elements**, which
  are not children. Two consequences: the fade must use `opacity` (never
  `display`/`visibility`, or body collapses and takes the gradients, sized to its
  height, with it), and the rule must keep excluding the overlay itself via
  `:not([data-screensaver])`. The attribute carries `on`/`off` rather than being
  a bare flag so the un-fade has a state to transition back to, and it is cleared
  on unmount, not on wake.
- **Desktop is a three-hop round trip**: `setScreenSaver` → main → the title bar's
  `html.screensaver` class (its `#root` fades AND goes `pointer-events: none`,
  since opacity alone leaves every invisible button clickable — top-right on
  Windows/Linux is Close) + `setWindowButtonVisibility` on macOS. Main also hides
  the tooltip view and refuses to re-show it, since that view is separate again
  and never gets the fade.
- **Coming back the other way, `reportChromeInput` forwards ALWAYS, not just while
  the screensaver is up**: the bar is a separate WebContentsView and main
  `preventDefault`s the app's shortcuts before they reach the renderer, so a user
  working entirely from the chrome registers as idle and gets the app dissolved out
  from under them. It carries a `deliberate` flag (`DELIBERATE_INPUT`) because
  Electron's `input-event` fires for `mouseMove` too — forwarding that as a wake
  bypassed the drift threshold and made the screensaver dismiss itself on a pixel
  of drift in the title-bar strip. Non-deliberate input counts as presence only.
- **The two halves ship on different cadences**, so `useIdle` gates on the
  capability (`typeof ssDesktop?.setScreenSaver === 'function'`), never on
  `isSponsorSearchDesktop`. The web app deploys continuously to the URL every
  installed shell loads; a shell that predates the bridge would otherwise take the
  60s desktop timeout with an opaque title bar over the coil and no way to wake it.
- Main clears the state on the site view's `render-process-gone` (a dead renderer
  would leave the window buttons hidden with no way back), re-sends it on
  `titlebar:ready` (a bar that reloads mid-screensaver returns opaque otherwise),
  and guards `isDestroyed` — it is reachable during teardown. Both bridge methods
  are optional in `desktop.d.ts` (older shells predate them).
