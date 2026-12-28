# Changelog

What changed for people who use NWAero, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/), the numbers
[Semantic Versioning](https://semver.org/).

## 2.1.0 — not released yet

The build guide planned the map for 2.4 and live radar for 2.5. Both came
forward into this version, together with the repairs it had planned for 2.1.

### Added

- **A satellite and radar map** in place of the radar picture.
  - Live weather: clouds and radar on one two-hour loop, each with its own time.
    Zoomed in, the clouds float over sharp aerial photos.
  - Warnings drawn exactly as the forecaster drew them, with name, end time and
    the direction the storm is moving. Alerts for whole counties are dashed.
  - Photos of the ground from eight years between 2010 and 2025, and a satellite
    picture every few days, each with the day it was taken.
  - Before and after: any two dates behind a slider. Four places are saved,
    among them the path of the Decatur tornado of May 26, 2024.
  - The warnings on the map are also a list under it, for anyone who cannot use
    the map.
- Air quality now shows something without a key: a model estimate, marked as one.
- Grid demand has a 48-hour chart with exact values on hover or by keyboard, and
  the same numbers as a table.
- "Show on map" on every alert.
- Every alert says which office issued it and when, and links to the full alert
  on weather.gov.
- A link from the weather panel to the weather service's forecast for your city.
- A privacy page in English and Spanish. It says what the page keeps in your
  browser and which organizations your browser talks to, and it can be read
  offline.
- In the footer: a link to report a problem, and the licences of the open-source
  code the site uses. The footer now also says that NWAero is independent of the
  National Weather Service and the Arkansas Department of Transportation.
- An icon for the home screen, and a picture for links shared in messages.

### Changed

- Alerts cover Benton, Washington, Carroll and Madison counties and say which
  ones concern your city. Before, a tornado warning for Rogers did not appear at
  all while Springdale was selected.
- Traffic is now a link to IDrive Arkansas. The state's terms do not allow its
  feed to be copied without permission.
- Icons are part of the site, so the page no longer loads anything from a CDN.
- Each panel has one line that names its source and the time of its data, with
  the time zone.

### Fixed

- The warning sound played for new traffic incidents but never for a tornado
  warning. It now plays for new warnings in your area, also from a background tab.
- Alerts stopped updating while the tab was in the background.
- When the weather service was slow, its answer was dropped after 12 seconds, so
  alerts could fail again and again. The page now waits up to half a minute, says
  that it is waiting, and shows the list from your last visit until then.
- Switching city asked for the alerts all over again. The list covers every city
  here, so it is now sorted for the new one at once.
- An old weather reading was still labelled "Live". If your station is silent,
  the nearest one that is reporting takes over, and the panel says so.
- Saved data shown while offline looked like new data. It now shows its age.
- Offline mode could not install, because it asked for a file the build renames.
- After changing city, a slow answer for the old city could replace the new one,
  and the old city's weather and air numbers stayed up until the new ones came.
  Both panels now say that they are loading.
- The air-quality index stopped rising in very heavy smoke.
- The air-quality panel could stay empty even with a key.
- Without keys, two panels showed an error instead of what was missing.
- Parts of the page stayed in English in Spanish mode.
- The grid panel named a winter record that could not be confirmed. It is gone.
- Test messages and drills from the weather service were listed like real
  alerts. They are left out now.
- An alert that the weather service had cancelled, or replaced with a more
  serious one, stayed in the list until its old end time and could set off the
  warning sound. It is left out now.
- On a slow connection, the map could put the date of a newly chosen photo on
  the photo before it. It now says that the picture is loading until it is there.
- When the connection dropped while a photo was coming in, the map could go on
  saying that the picture is loading for as long as the page stayed open. After
  twenty seconds without anything arriving it now says that gray areas did not
  load, and asks for them again. A slow connection is not cut off: only silence
  counts, not how long a picture takes.

### For developers

- `npm run dev` answers `/api/*`, and `npm run preview` sends the headers from
  `netlify.toml`, so a blocked source shows up before a release.
- `npm run lint` and `npm run a11y` now have the configuration they were missing.
- Every pull request runs the linter, the tests, the build and Lighthouse on GitHub.
- Node 24 is the version everywhere: here, on GitHub and on Netlify.
- Tests cover the panels, both functions, the service worker and the map's logic.
- `/api/air` answers only for the four cities on the page, and `/api/grid` takes
  no parameters. The functions for traffic incidents and cameras are gone, so two
  remain.
- Tests fail when an address anywhere under `src` has a host that is neither
  allowed by the Content-Security-Policy nor on the test's list of pages the
  site only links to, when the privacy page and the policy name different hosts,
  and when any shipped file names the traffic feed.
- The build writes `/licenses.txt` with the licences of MapLibre GL JS and
  Bootstrap Icons.
- `docs/adr` has six decision records. The two newest are for the map and its
  picture sources, and for the air estimate.
- `node scripts/build-aerial-index.mjs` lists each aerial photo under the name
  it has in the catalogue, so running it again gives the file the site ships.

## 2.0.0

Full rewrite of v1. See [DEBUG_REPORT.md](DEBUG_REPORT.md).
