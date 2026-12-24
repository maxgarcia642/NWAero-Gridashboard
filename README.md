# NWAero Grid Dashboard

A live satellite and radar map, National Weather Service alerts, dated aerial
photos, weather, air quality, and Southwest Power Pool demand for Northwest
Arkansas — Fayetteville, Springdale, Rogers, and Bentonville.

Rework of [Cameron Wilson's airtrak.me](http://airtrak.me) by
[Maximiliano Garcia](https://www.linkedin.com/in/maximiliano-garcia642/).

**v2.1.0** — the satellite map, and repairs to every panel. See
[CHANGELOG.md](CHANGELOG.md). For the 41 defects found in v1 and how v2.0
addressed each, see [DEBUG_REPORT.md](DEBUG_REPORT.md). That report describes
2.0 as it stood in August 2026; where 2.1 differs, the changelog says so.

---

## What it does

| Panel | Source | Key |
|-------|--------|-----|
| Weather alerts | `api.weather.gov` for Benton, Washington, Carroll and Madison counties. Each alert names the office that issued it and when, and links to it on weather.gov | None |
| Satellite and radar | See [The map](#the-map) | None |
| Current conditions | `api.weather.gov` station observations, with a link to the weather service's forecast for the chosen city | None |
| Air quality | OpenAQ monitors via serverless function; without a key or a recent reading, a model estimate from Open-Meteo, marked as one | `OPENAQ_API_KEY`, optional |
| Power grid demand | EIA-930 via serverless function | `EIA_API_KEY` |
| Traffic | A link to IDrive Arkansas | None |

Panels without a configured key say so explicitly rather than rendering an empty
chart — a blank air-quality gauge is indistinguishable from clean air, and that
ambiguity is unacceptable in a public-health readout. For the same reason every
reading carries its source, its own time and its time zone, and an old one is
marked as old.

Test messages and drills from the weather service are left out, in the list and
on the map.

## The map

| View | What it shows | How old it is |
|------|---------------|---------------|
| Live weather | NOAA satellite clouds and national radar on one two-hour loop, with NWS warnings exactly as they were drawn | Clouds about 35–45 minutes, radar about 5 |
| Dated photos | USDA aerial photos from eight summers and falls between 2010 and 2025, and the newest clear Sentinel-2 satellite picture | The day is shown for the spot on screen |
| Before and after | Any two dates behind a slider, with four saved places | The two dates are shown |

Clouds and radar run on different clocks, so both times are always on screen.
Under the dated photos lies a USGS mosaic without a date. It turns gray there, so
color always means the photo whose date is shown.
The saved places include the EF3 tornado of May 26, 2024 near Decatur, with the
National Weather Service damage survey drawn on top.

The warnings on the map are also there as a list under it, for anyone who cannot
use the map. "Show where I am" compares your position with the warnings on your
own device; it is not sent anywhere. Where a browser cannot draw the map, one
still radar picture from the weather service takes its place.

## Stack

Vanilla ES modules, no framework. Native CSS Grid. Inline SVG for the one chart
and for the icons. MapLibre GL JS for the map. Vite for the build, Vitest for
tests, Netlify Functions for the two sources that need a secret key.

v1 loaded Bootstrap CSS, the Bootstrap JS bundle, and Chart.js — roughly 647 KB
across six blocking requests — to render a grid, four utility classes, and a
20-point line. Everything in v2.1 except the map is 125 KB, or 42 KB compressed.
The map adds 1.7 MB, or 450 KB compressed. It downloads when its panel comes
near the screen and starts once alerts and weather have answered, or after
three seconds, so starting it does not hold them up.

## Getting started

Node 24 or newer.

```bash
npm ci               # the exact versions in package-lock.json
npm run dev          # vite dev server, including /api/*
npm test             # unit tests
npm run coverage     # the same, with the coverage that CI asks of src/core
npm run lint         # biome
npm run build        # production build to dist/
npm run preview      # the build, with the headers from netlify.toml
npm run a11y         # Lighthouse; needs Chrome, or CHROME_PATH set to Edge
```

`npm run dev` answers `/api/*` itself, so the Netlify CLI is not needed.

### Environment variables

```bash
OPENAQ_API_KEY=...   # https://explore.openaq.org/register  (free)
EIA_API_KEY=...      # https://www.eia.gov/opendata/register.php  (free)
```

Set these in the Netlify dashboard, never in the bundle. A key shipped to the
browser is a public key. A new or changed key takes effect only with the next
deploy. To use them locally, copy `.env.example` to `.env.local`, which git
ignores.

Without `OPENAQ_API_KEY` the air panel shows a model estimate and says that
monitors are not set up. Without `EIA_API_KEY` the grid panel says that a key is
needed. In both cases the function answers with status 503 and the name of the
missing setting, so a monitor notices. The browser console lists those two
answers as errors, here and in the Lighthouse run on GitHub, where no keys are
set either.

## Architecture

```
index.html        the dashboard
privacy.html      the privacy note: both languages, no script
src/
  core/
    config.js     one source of truth for coordinates, intervals, storage keys
    net.js        requests with timeout + abort; Scheduler with jittered backoff
    util.js       pure functions — conversions, geodesy, met indices, AQI, storage
    dom.js        el() node builder, icons, feed-status pills
    audio.js      Web Audio warning tone
  panels/         one module per data source: load + render + renderError
  i18n/           flat dictionaries, en + es, and how times and distances read
  map/            loaded only when the map comes near the screen
    index.js      the panel itself: views, controls, words on the map
    live.js       clouds and radar on one timeline
    scenes.js     dated photos as map layers
    aerial.js     works out which USDA photo covers a tile from the file names
    cog.js        reads pixels straight out of satellite and aerial image files
    warp.js       redraws them in the map's projection
    warnings.js   NWS warnings as shapes
    place.js      the reader's position against the warnings, on the device
    data/         county lines, photo index, the 2024 tornado survey
  app.js          wiring: register feeds, bind controls, boot
netlify/
  functions/      air and grid
  shared/         timeouts, error answers and caching for both
public/
  sw.js           service worker: last known data, with its age, when offline
  icons.svg       the icons in use, collected by scripts/build-icons.mjs
  icons/          home-screen icons, made by scripts/build-brand-images.ps1
scripts/          answers /api/* locally, applies the netlify.toml headers,
                  and builds the icons, the photo index and the map shapes
docs/adr/         why things are the way they are
tests/
```

Each panel module exports `load*`, `render*`, and `render*Error`. Adding a data
source means adding one file and one `scheduler.register()` call. If it comes
from a new host, add the host to the `Content-Security-Policy` in `netlify.toml`
and to the privacy note. A test reads every address under `src` and fails when
its host is neither in the policy nor in that test's list of pages the site only
links to. Another fails when a host in the policy is missing from the note.

### Why functions

The weather service and every picture source allow browsers to call them
directly. OpenAQ and EIA need secret keys, so those two go through a function.
`/api/air` answers only for the four cities on the page, so nobody can use the
key up by asking for other places. `/api/grid` takes no parameters, for the same
reason.

Traffic is only a link because the Arkansas Department of Transportation's terms
do not allow its feed to be copied without permission.

### Decisions

[docs/adr](docs/adr) holds one short record for each choice that shapes the
project: the Node version, the air quality formula, the traffic link, the two
functions, the map and its picture sources, and the air estimate. All six are
accepted. The roadmap and the build guide that the records mention are the
maintainer's planning documents and are not part of this repository.

## Accessibility

- Text colours are chosen for a contrast of at least 4.5:1, which is what
  WCAG 2.2 asks for at level AA. v1's `--text-muted` measured 3.51:1 against the
  background; the replacement measures 7.72:1. Ratios are recorded in the
  stylesheet header.
- `prefers-reduced-motion` disables the scanline overlay and all animation. v1
  had no motion guard while running a full-viewport scanline and an infinite
  pulse — a vestibular trigger with no opt-out, on a site someone may open
  during a tornado warning. The radar loop never starts by itself.
- Skip links to the dashboard and past the map, visible focus rings,
  `aria-pressed` on toggles. New alerts are read aloud once; the list itself is
  not re-read every minute.
- Buttons, menus and links that stand alone are at least 44 px high and wide,
  measured at phone and desktop width. Links in the footer's rows are 27 px
  high. The round button for the map's credits is drawn 24 px wide and has a
  touch area of 44 px. Links inside a sentence are as tall as the text.
- The chart and the before-and-after slider work from the keyboard, and the
  chart has a table with the same numbers. The warnings on the map are repeated
  as a list.
- Colour never carries meaning alone — dewpoint bands and AQI categories pair
  colour with text, and warnings on the map carry their name and end time.

Lighthouse gave 100 for accessibility. That is an automated check and finds
only part of what can go wrong. Still to do: a pass with a screen reader, and
testing by people with disabilities.

## Internationalisation

English and Spanish. Not boilerplate: Springdale, whose ASOS v1 hardcoded, is
**42.1% Hispanic or Latino** — its largest population group. An English-only
public-safety dashboard for that city has a documented equity problem.

Alert names are translated and shown next to the official English name. The body
of an alert stays in English, as the weather service wrote it. The forecast page
on weather.gov and the pages under "More sources" are in English too, and the
links say so. A test fails when the two languages do not have the same texts.

The Spanish was not yet checked by native speakers.

## Privacy

No analytics, no tracking cookies, no ads. The text of the page uses fonts that
are already on the device; only the map downloads its lettering, from
OpenFreeMap. The city, the language and the sound setting stay in the browser.
[privacy.html](privacy.html) says in both languages what the page keeps and
which organizations the browser talks to, and it can still be read offline.

## Known limits

- Version 2.1 is not on the live site yet. It was checked in three places: on
  one Windows computer (unit tests, the build, a browser on the local preview),
  by the workflow on GitHub, and on a Netlify deploy preview, where the page,
  both functions and the offline copy were tried without keys.
- The two functions are tested against stand-ins for OpenAQ and EIA, not against
  the live services, because no keys were at hand.
- Aerial photos cover Benton and Washington counties. Elsewhere the ground is a
  USGS mosaic without a date.
- Aerial tiles come from Microsoft's Planetary Computer, a free service with no
  promise of uptime. If its tile service fails, the browser cuts the tile out of
  the photo file itself, which is slower. Microsoft hosts those files too, so
  an outage there leaves the map without aerial photos.
- Lines ahead of a storm show where its current speed and direction would take
  it. Storms turn. They are not a forecast.
- The air-quality model has one value for an area about 28 miles across. It
  cannot see smoke from a nearby fire.
- Demand is EIA's `SWPP` series, the Southwest Power Pool area that includes
  Arkansas. It spans many states and is not a figure for Northwest Arkansas.
- Starting the map keeps a slow phone busy for a few seconds. Four Lighthouse
  phone runs gave 46, 48, 54 and 63 for performance, against 78 and 95 for v2.0
  on the same computer. GitHub's runner is faster: 73 to 76 in one run of the
  workflow, and 85 or more for the best of three in the next. The target is 85,
  so `npm run a11y` warns about it, and the workflow does on some runs.
- Offline, the page shows the last data it saved, with its age. Map pictures are
  not saved, so that old weather never passes for new.
- Unit tests cover the logic, not the drawing. There are no end-to-end tests.

## Before a release

- Both keys are set in Netlify, and a deploy has run since they were set.
- No watch or warning is in effect for Benton or Washington County. A broken
  release during severe weather is the worst time to find out.
- After the deploy: both languages, each panel's source and time, the page with
  the network off, and a browser console without errors or blocked requests.

## Not an official warning source

NWAero is an independent project. It is not affiliated with the National Weather
Service or the Arkansas Department of Transportation. In an emergency, follow
the National Weather Service and local authorities.

## Feedback

Problems and ideas: [open an issue](https://github.com/maxgarcia642/NWAero-Gridashboard/issues),
in English or Spanish. The page's footer links there too.

## License

MIT © 2026 Max Garcia. See [LICENSE](LICENSE).

The site carries the licences of the code it builds on in `/licenses.txt`,
written by the build: MapLibre GL JS (BSD-3-Clause) and Bootstrap Icons (MIT).

Data and pictures: NWS and NOAA NESDIS / CIRA (public domain) · NASA GIBS ·
radar mosaic by the Iowa Environmental Mesonet · USDA Farm Production and
Conservation - Business Center, Geospatial Enterprise Operations · USGS The
National Map · contains modified Copernicus Sentinel data, 2024 to the current
year · OpenStreetMap contributors, OpenMapTiles and OpenFreeMap · OpenAQ
(CC BY 4.0) and the agencies whose monitors it collects · Open-Meteo (CC BY 4.0)
with data from the Copernicus Atmosphere Monitoring Service · EIA (public
domain). Icons: Bootstrap Icons (MIT).
