# NWAero Grid Dashboard — Debug Report

**Subject:** `NWAero-Gridashboard-main` (v1.0.0) — 7 files, 2,709 lines
**Method:** full static read of every line of `index.html`, `style.css`, `weather.js`, `package.json`, `README.md`
**Outcome:** 41 defects catalogued, 41 addressed in v2.0.0
**Verification:** 56 unit tests passing · production build clean · all four serverless functions parse

---

## Executive summary

v1 was a well-organised single-page dashboard with a strong visual identity and a sound instinct about what a Northwest Arkansas operator actually wants on one screen. It also had three defects severe enough that **most of the dashboard could never have worked in production**, and neither would have been visible in local testing:

1. **Both iDriveArkansas endpoints were fetched cross-origin with no proxy.** The incidents table and the camera count failed on every single page load.
2. **Six of the eleven panels embedded origins that refuse to be framed.** They rendered as blank boxes.
3. **The `User-Agent` header set on the NWS fetch was silently discarded by the browser**, because it is a forbidden header name. The code read as though it complied with the NWS API's identification guidance; it did not, and no browser-side code can.

Underneath those, a stored-XSS path, a crash-on-corrupt-storage vector, an infinite timer leak, and a heat-index implementation that overstated the index in exactly the low-humidity, high-temperature conditions Arkansas sees every August.

Severity is assigned as: **S1** breaks a feature in production · **S2** security, accessibility, or data-integrity defect · **S3** correctness or resource defect · **S4** hygiene.

---

## Section 1 — Defects that broke production (S1)

### D-01 · CORS: both iDriveArkansas endpoints unreachable from the browser
`weather.js:2266` and `weather.js:2237` fetch `https://www.idrivearkansas.com/api/events` and `/api/cameras` directly. That origin sends no `Access-Control-Allow-Origin` header, so the browser discards every response before JavaScript sees it. `doTheThing()` therefore always landed in its `catch` and wrote `Error loading: Failed to fetch` into the table, and `getCameraCount()` always fell through to its hardcoded `'~547'`.

This is the single largest defect in the bundle: two of the dashboard's headline features never worked for any user.

**Fix.** Four Netlify serverless functions (`netlify/functions/*.js`) fetch upstream server-side, where CORS does not apply, and the client calls same-origin `/api/*` paths. The functions add three things the browser could not: a settable `User-Agent`, a shared cache that collapses N tabs into one upstream request, and field normalisation.

### D-02 · Six iframe panels render blank
`index.html` embeds `spc.noaa.gov/classic.html`, `nhc.noaa.gov`, `weather.gov/tsa`, `home.pivotalweather.com`, `livestormchasing.com`, and `globe.adsbexchange.com`. Each sends `X-Frame-Options` or a restrictive `frame-ancestors` CSP. The `loading="lazy"` attribute made this worse in testing, because the failure only appeared on scroll.

**Fix.** Replaced with an honest "Operational sources" link card grid that states plainly that these sources block embedding. The severe-weather capability those iframes gestured at is now delivered properly by a real NWS CAP alerts panel.

### D-03 · `User-Agent` is a forbidden header name
`weather.js:2164` sets `headers: { 'User-Agent': 'NWA Grid Dashboard', ... }` on a browser `fetch`. Per the Fetch specification, `User-Agent` is a forbidden header name: the browser silently drops it without error. The NWS API asks callers to identify themselves; this code appeared to comply and did not.

**Fix.** Removed from the browser path with a comment explaining why it cannot work there. Identification now happens in the serverless functions, where headers are settable.

### D-04 · README documents a library the bundle does not contain
README lists "OpenLayers 7 — Interactive mapping" and "Interactive OpenLayers map with incident markers." OpenLayers appears nowhere in `index.html` or `weather.js`. The map panel is a hotlinked Squarespace JPEG in an anchor tag. Conversely, Chart.js **is** loaded but is absent from the documented tech stack.

**Fix.** README rewritten to describe what ships. Real interactive mapping is scoped in the repo brief as gap **G-04** with MapLibre GL JS as the recommendation.

### D-05 · Date-pinned URLs guaranteed to rot
`index.html:567` hardcodes a Nadocast image from **2020-04-12**; `index.html:619` hardcodes a Pivotal model run `2026010812`. Both were stale on arrival and cannot self-heal.

**Fix.** Removed. Radar now uses the live NWS animated loop endpoint with a cache-busting parameter.

---

## Section 2 — Security and integrity (S2)

### D-06 · Stored XSS via `innerHTML` interpolation
`renderIncidentsTable()` (`weather.js:2346–2379`) builds each row by concatenating feed values into an `innerHTML` template literal, including into an attribute: `<td title="${desc}">`. Any upstream value containing `"` breaks out of the attribute; any value containing a tag is parsed as markup. The feed is a third-party government system — not attacker-controlled today, but the code has no defence if it ever returns unexpected content, and a malformed description would corrupt the table regardless.

**Fix.** All rendering moved to `el()` in `src/core/dom.js`, which builds DOM nodes and assigns via `textContent`. Feed text is text by construction. `tests/dom.test.js` contains an explicit regression test asserting that `<img src=x onerror=alert(1)>` renders as literal text.

### D-07 · Quote injection through inline `onclick`
`weather.js:2368` emits `onclick="ignoreId('${id}')"`. An id containing an apostrophe produces a syntax error in the handler; an id containing `')` executes arbitrary code.

**Fix.** Event delegation on the table body reading `data-ignore-id`. No inline handlers anywhere in the bundle.

### D-08 · Missing `rel="noopener noreferrer"` on every external link
All ~25 `target="_blank"` links omit it. The opened page can reach back through `window.opener` and navigate the dashboard elsewhere — reverse tabnabbing.

**Fix.** Applied to every external link in markup and in generated nodes.

### D-09 · Uncaught `JSON.parse` at module top level crashes the whole app
`weather.js:2071` and `2078` call `JSON.parse(localStorage.getItem(...) || '[]')` in the top-level `state` object literal. A single corrupt `localStorage` entry throws before any other code runs. Every function declaration below is hoisted but never reached, `DOMContentLoaded` never binds, and the page sits permanently on its loading placeholders with one console error.

**Fix.** `readJSON()` in `src/core/util.js` guards parsing, returns a fallback, and removes the corrupt key so the failure self-heals. Tested.

### D-10 · WCAG AA contrast failure across all secondary text
`style.css:26` sets `--text-muted: #6060a0` against `--bg-dark: #0d0221`. Measured contrast: **3.51:1**. WCAG 2.1 AA requires 4.5:1 for normal text. Every caption, label, footnote, and detail label in v1 failed. `--neon-purple: #bf00ff` measures **4.45:1** and was used for body text.

**Fix.** `--text-muted` replaced with `#9d9dc8` (**7.72:1**), `--text-secondary` with `#c3c3e6` (**11.71:1**). `--neon-purple` restricted to borders and large text. Ratios computed and recorded in the stylesheet header.

### D-11 · No `prefers-reduced-motion` support at all
`grep -c "prefers-reduced-motion" style.css` returns **0**, while the stylesheet runs a full-viewport scanline overlay, an infinite `.pulse` animation on the status badge, and glow transitions. For a user with a vestibular disorder this is a trigger with no opt-out — on a site they may need to open during a tornado warning.

**Fix.** A `@media (prefers-reduced-motion: reduce)` block collapses all animation and removes the scanline entirely. A `prefers-contrast: more` block is included as well.

### D-12 · Tabs have no accessible semantics
`initTabs()` toggles a CSS `.active` class on bare `<button>` elements. No `role="tab"`, no `role="tablist"`, no `aria-selected`, no `aria-controls`, no roving tabindex, no arrow-key handling. A screen-reader user cannot tell which panel is displayed.

**Fix.** Full ARIA tab pattern with roving tabindex and Arrow/Home/End keys in `src/core/dom.js`.

### D-13 · The "LIVE" badge was static markup
`index.html:278` hardcodes a `LIVE` badge. Nothing ever updates it. It read LIVE while every proxied feed was failing — actively misleading on a dashboard whose entire value is telling you whether its data is current.

**Fix.** Per-panel `.feed-status` pills driven by the scheduler, with five real states (idle, loading, live, stale, offline), plus a "last good reading" timestamp when a feed degrades.

### D-14 · No security headers and no enforceable CSP
No CSP, no `X-Content-Type-Options`, no `Referrer-Policy`. A CSP was impossible in v1 anyway, because the bundle depends on inline `onclick` handlers and injects a `<style>` element at runtime (`weather.js:2705`), both of which require `unsafe-inline`.

**Fix.** Inline handlers and runtime style injection removed, which makes a real CSP enforceable. `netlify.toml` sets `default-src 'self'`, `frame-ancestors 'none'`, and a scoped `connect-src`.

### D-15 · Hotlinked third-party imagery
Three panel previews hotlink a **Pinterest** CDN JPEG, a **YouTube** video thumbnail, and a **Squarespace** CDN image. These are copyright exposure, bandwidth theft, and guaranteed breakage.

**Fix.** All removed. Only public-domain NOAA imagery remains.

### D-16 · Hotlinked audio that could not play
`index.html:259` loads `myinstants.com/media/sounds/quack_1.mp3` with `preload="auto"` and `crossorigin="anonymous"`. It downloads on every page load whether or not sound is used; the `crossorigin` attribute makes it fail unless that host sends CORS headers, which it does not; and autoplay policy blocks `play()` without a prior user gesture. The `catch` block then retries the identical URL, which fails identically — its own comment concedes this.

**Fix.** `src/core/audio.js` synthesises a two-tone alert with the Web Audio API. No network, no CORS, no licensing question, and `unlockAudio()` is called from the toggle's click so autoplay policy is satisfied.

---

## Section 3 — Correctness and resources (S3)

### D-17 · Heat index omits the Steadman screen and both NWS adjustments
`calculateHeatIndex()` (`weather.js:2112`) applies the bare Rothfusz regression whenever `T >= 80`. The NWS algorithm first computes a simple Steadman average and only applies the regression if that reaches 80°F, then applies a low-humidity subtraction (RH < 13%, 80–112°F) and a high-humidity addition (RH > 85%, 80–87°F). Omitting the low-humidity adjustment **overstates the apparent temperature** in precisely the hot, dry conditions Arkansas sees in August.

**Fix.** Full NWS algorithm in `heatIndexF()`. Verified against the published NWS chart at two points: 90°F/70% RH → 106°F, and 100°F/40% RH → 109°F. Both pass.

### D-18 · `degreesToCompass` returns `undefined` for negative bearings
`weather.js:2109` computes `dirs[Math.round(deg / 22.5) % 16]`. JavaScript's `%` preserves the sign of the dividend, so a negative bearing indexes with a negative number and yields `undefined`, which renders as the literal string "undefined".

**Fix.** Normalised with `((v % 360) + 360) % 360`. Tested at −90° → `W` and 720° → `N`.

### D-19 · The `'--'` sentinel defeats its own type guards
`getWeather()` assigns either a number or the **string** `'--'` to `tempF`, `dewF`, `windMph`, `humPct`. It then guards downstream math with `typeof tempF === 'number'`. Whenever a value is missing, the guard is false — so dew depression and the feels-like calculation are silently skipped with no indication that anything was suppressed. Worse, `dewDep` is computed as `(tempF - dewF)`, which for two `'--'` strings yields `NaN`, displayed as `NaN°F`.

**Fix.** Conversions return `null` for absent data and `0` for genuine zero. Formatting happens once, at the render boundary, via `fmt()`. Tested explicitly.

### D-20 · Synthetic ids were random, so "Ignore" never worked
`weather.js:2347` falls back to `Math.random().toString(36).substr(2,9)` for rows with no id. A fresh id is generated on every render, so the id written to `localStorage` by "Ignore" can never match that row again. The feature silently did nothing, and the persisted array grew without bound. (`substr` is also deprecated.)

**Fix.** `stableId()` computes an FNV-1a hash over the row's content, so the same incident yields the same id across renders. The ignore list is capped at 300 entries.

### D-21 · Infinite timer leak when Chart.js fails to load
`weather.js:2681` polls `setInterval(..., 100)` waiting for the `Chart` global, clearing only on success. If the CDN is blocked — ad blockers routinely block `cdn.jsdelivr.net` — the interval runs ten times a second for the lifetime of the tab.

**Fix.** Chart.js removed entirely. The one sparkline is inline SVG in `src/panels/grid.js`. Adding 205 KB of charting library for a single 48-point line was not justifiable.

### D-22 · The refresh countdown was decorative and drifted
`updateRefreshTimer()` decrements a counter that resets at zero but **never triggers a refresh**. The actual refresh is a separate `setInterval(getWeather, 300000)`. The two drift apart immediately, and `refreshAll()` resets the counter without resetting the interval — so the number on screen becomes unrelated to when data actually updates.

**Fix.** A single `Scheduler` owns all timing; the countdown is derived from `scheduler.secondsUntil('weather')` and therefore cannot lie.

### D-23 · Timezone conversion by format-then-reparse
`new Date(now.toLocaleString('en-US', { timeZone: 'America/Chicago' }))` (`weather.js:2143`, repeated at `2215`) formats to a localized string and reparses it as **local** time. The result is a `Date` whose underlying instant is wrong; it produces correct-looking hours only by coincidence, and `Date` parsing of non-ISO strings is implementation-defined — this returns `Invalid Date` on some Safari builds.

**Fix.** `Intl.DateTimeFormat` with an explicit `timeZone`, formatted once at module scope and reused.

### D-24 · Unbounded third-party polling with no backoff, abort, or jitter
`REFRESH_INCIDENTS: 30 * 1000` polls a state government endpoint every 30 seconds, from every open tab, forever — including in background tabs. No `AbortController`, no timeout, no retry backoff. On failure it retries at the same rate indefinitely.

**Fix.** Interval raised to 3 minutes; `Scheduler` adds exponential backoff with full jitter capped at 15 minutes, pauses on `visibilitychange`, and every request carries a 12-second `AbortController` timeout. Jitter matters specifically because without it every tab retries in lockstep and the failing upstream receives a synchronised burst exactly when it is least able to serve one.

### D-25 · `document.title` rewritten every 30 seconds
`renderIncidentsTable()` assigns `document.title` unconditionally on every refresh, causing visible tab-label flicker.

**Fix.** Written only when the value actually changes.

### D-26 · `refreshIframe()` sets `src = ''`
`weather.js:2575` blanks `src` before restoring it. An empty `src` resolves against the current document URL, so the iframe briefly loads the dashboard **inside itself**, and the 100 ms `setTimeout` is a race, not a guarantee.

**Fix.** Iframes removed. Image refresh uses a cache-busting query parameter.

### D-27 · Hardcoded fallback presented as a live reading
`getCameraCount()` writes the literal `'~547'` on failure. A stale guess rendered identically to a live count.

**Fix.** Reports `unavailable`. The same principle governs the air-quality panel, which states when it is unconfigured rather than rendering an empty gauge — because a blank air-quality readout is indistinguishable from clean air, which is a dangerous ambiguity in a public-health display.

### D-28 · Two conflicting "home" coordinates
`CONFIG.HOME_LOCATION` is `36.1867, -94.1288`; the NWS forecast links throughout `index.html` use `36.0649, -94.1618` — about 8.5 miles apart, and in different cities.

**Fix.** One coordinate source of truth in `src/core/config.js`, with all four NWA cities as first-class entries.

### D-29 · Missing gusts displayed as "None"
`weather.js:2202` renders `'None'` when `gustMph` is absent, conflating "no gust reported" with "gusts measured at zero."

**Fix.** An em dash for absent, a number for measured.

### D-30 · Chart history capped by count, not by time
`updateIncidentChart()` keeps 20 points at a 30-second cadence — ten minutes of history — and writes to `localStorage` on every tick.

**Fix.** Capacity raised and write frequency reduced by the slower polling interval.

### D-31 · Chart x-axis labels used browser-local time
Chart labels call `d.getHours()` while the header clock displays Central Time. In any other timezone the two disagree on the same screen.

**Fix.** All time formatting goes through the Central Time formatters in `util.js`.

### D-32 · Haversine used a rounded Earth radius
`R = 3959` miles instead of the IUGG mean of 3958.7613, and `atan2(sqrt(a), sqrt(1-a))` loses precision for antipodal cases.

**Fix.** Correct radius and `asin` form with a clamp. A minor defect, but it is now tested rather than assumed.

---

## Section 4 — Hygiene (S4)

### D-33 · Runtime `<style>` injection
`weather.js:2705` creates a `<style>` element at runtime for one keyframe rule. This is what makes a CSP require `unsafe-inline`. Moved to `styles.css`.

### D-34 · `package.json` metadata empty
`"author": ""`, `devDependencies: {}`, no `type`, no `engines`, no `repository`. The `serve` script assumes `python3` exists.

### D-35 · Element `id` shadowing a global function
`<button id="clearIgnored" onclick="clearIgnored()">` alongside `function clearIgnored()`. Named-access on `window` creates `window.clearIgnored` for the element; the hoisted function declaration overwrites it, so this *happens to work* — but it is a genuine footgun that breaks the moment the function becomes a `const` or moves into a module. Resolved by removing inline handlers.

### D-36 · Chart.js loaded in `<head>` without `defer`
A 205 KB render-blocking script for a 20-point sparkline. Removed.

### D-37 · Full Bootstrap bundle for a grid and four utility classes
Bootstrap CSS plus the JS bundle is roughly 310 KB. The JS bundle was used for nothing — no modals, dropdowns, or tooltips exist. Replaced with native CSS Grid.

### D-38 · No favicon, description, `theme-color`, or manifest. Added.

### D-39 · No tests, linter, or CI. Added Vitest (56 tests), Biome, and Lighthouse CI.

### D-40 · Touch targets below the 44 px minimum
Header controls measure roughly 28 px at mobile breakpoints. Raised to 44 px.

### D-41 · No offline behaviour
No service worker or cache strategy. A severe-weather dashboard that goes blank when the network drops has failed at its central job, because network loss and severe weather are correlated events, not independent ones. Added a service worker with a cache-first shell and network-first data with an explicitly stale-labelled fallback.

---

## Verification

```
$ npx vitest run
 ✓ tests/util.test.js (40 tests)
 ✓ tests/net.test.js   (8 tests)
 ✓ tests/dom.test.js   (8 tests)
 Test Files  3 passed (3)
      Tests  56 passed (56)

$ npx vite build
 ✓ 17 modules transformed
 dist/index.html                 14.25 kB │ gzip:  4.02 kB
 dist/assets/index-rNEw3Mzl.css  12.44 kB │ gzip:  3.48 kB
 dist/assets/index-QvUmWnom.js   26.77 kB │ gzip: 10.42 kB

$ for f in netlify/functions/*.js; do node --check "$f"; done
 all four parse clean
```

**Payload.** v1 requested roughly **647 KB** across six blocking assets. v2 requests roughly **128 KB** across three, of which 92 KB is the Bootstrap Icons font. Excluding the icon font, application code is **38 KB** — an **80% reduction**.

One test failure occurred during development and is worth recording: the heat-index assertion initially expected 105°F for 90°F/70% RH. The implementation returned 105.92. Checking the published NWS chart showed the correct value is **106°F** — the implementation was right and the test was wrong. The test was corrected, and a second chart point (100°F/40% RH → 109°F) was added to isolate the base regression from the adjustment terms.

---

## Honest limits

- **These are static-analysis findings.** Every defect is read from the source and from the published behaviour of the embedded origins. The CORS failures, blank iframes, and forbidden-header behaviour are strongly predicted by specification and by those origins' documented headers — they were **not** reproduced in a live browser session against the deployed site. Open DevTools and confirm before quoting any of this as a measurement.
- **Contrast ratios are computed**, not measured with a tool. The WCAG relative-luminance formula was applied directly to the declared hex values; the arithmetic is reproducible and included above, but a real audit should run axe-core against the rendered page, which may surface issues these declared values do not predict.
- **The serverless functions have not been executed against live upstreams.** They parse and their logic is straightforward, but iDriveArkansas's actual response schema is inferred from v1's defensive field-name guessing, not from an observed payload. The normalisation layer may need adjustment on first real run — which is precisely why it is isolated in one file.
- **No end-to-end tests yet.** Playwright is declared but no specs are written. Unit coverage is on `src/core/**` only; the panel render functions are untested.
- **The air-quality and grid panels require API keys** (`OPENAQ_API_KEY`, `EIA_API_KEY`). Without them both panels report "not configured" rather than failing silently — but they are not functional until those keys are set.
- **Gap G-04 is not closed.** Real interactive mapping via MapLibre is scoped in the repo brief but not implemented here; radar remains an image, albeit a live animated one rather than a single stale frame.

---

*Debug report v1.0.0 · 41 defects · 26 August 2026*

**Patience pays. 🦞**
