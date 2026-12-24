# 0005. Bring the map forward, with pictures straight from their publishers

Date: 2026-12-23
Status: accepted

## Context

The roadmap planned the map for version 2.4 and live radar for 2.5. The map
was to stand on a basemap cut for Northwest Arkansas and served from the
project's own GitHub Pages site. That site comes with the archive of
version 2.2 and does not exist yet.

The maintainer asked for the satellite and radar map now, ahead of that plan.

## Decision

Version 2.1 has the map, built on MapLibre GL JS.

The map is a part of the build of its own. Its download begins when its panel
comes near the screen, alongside whatever else is loading. The map itself
starts only once alerts and weather have answered or three seconds have passed,
because starting it holds the page still for a moment. Nothing else on the page
waits for it.

Pictures and data come straight from the organizations that publish them. The
browser asks each one directly. All are free and need no key.

| What | Published by | Host |
|---|---|---|
| Place names, roads and lettering | OpenFreeMap, from OpenMapTiles and OpenStreetMap data | `tiles.openfreemap.org` |
| The ground, without a date | USGS The National Map | `basemap.nationalmap.gov` |
| Dated aerial photos | USDA, through Microsoft's Planetary Computer | `planetarycomputer.microsoft.com`, `naipeuwest.blob.core.windows.net` |
| A satellite picture every few days | Copernicus Sentinel-2, found through Element 84's Earth Search | `earth-search.aws.element84.com`, `sentinel-cogs.s3.us-west-2.amazonaws.com` |
| Clouds | NOAA NESDIS, with NASA GIBS as the backup | `satellitemaps.nesdis.noaa.gov`, `gibs.earthdata.nasa.gov` |
| Radar | National Weather Service radars, joined into one picture by the Iowa Environmental Mesonet | `mesonet.agron.iastate.edu` |
| Warnings | National Weather Service | `api.weather.gov` |
| One still radar picture, where the map cannot run | National Weather Service | `radar.weather.gov` |

Terms that shaped this, as read on the publishers' own pages in December 2026:

- The USDA's aerial photos are in the public domain and are credited.
  Microsoft says that its tile previews are not meant for production and may
  change without notice, so the browser falls back to reading the original
  photo files.
- Sentinel-2 pictures are free to use with the credit "Contains modified
  Copernicus Sentinel data" and the year.
- OpenStreetMap asks for "© OpenStreetMap contributors", which is on the map
  with a link.

Left out because of their terms, or because they bill whoever asks: the aerial
photos of the Arkansas GIS Office (they need the office's written permission),
Esri World Imagery, the NAIPPlus service of the USGS, the USDA's own image
services, and the NAIP storage on Amazon Web Services.

Every source is credited under the map, in the footer and in the README, and
named in the privacy note.

## Consequences

- The map is there three versions early, and radar four.
- The pictures do not pass through Netlify, so they cost none of its bandwidth.
  The map program does: 1.7 MB, about 450 kB as sent, once for each visitor
  until a release changes it.
- It costs speed on a phone. Four Lighthouse phone runs gave 46, 48, 54 and 63
  for performance, against 78 and 95 for version 2.0 on the same computer. The
  target is 85, so `npm run a11y` warns about it, and the workflow on GitHub
  does on some runs. The accessibility score was 100 each time.
- The content security policy grows from two outside hosts to twelve. Any of
  them can be slow, move or stop. Each layer fails by itself and says so. Where
  the map cannot run at all, the weather service's still radar picture takes
  its place.
- Tests keep three lists in step: the hosts the code asks, the hosts the
  policy allows, and the hosts the privacy note names.
- `MAP_ON_REQUEST` in `src/core/config.js` makes the map wait for a press. It
  is there for days when the hosting allowance runs low.
- The roadmap's own basemap is still worth building. It would take OpenFreeMap,
  a free service without a promise of uptime, off the list.
- Not part of this version: markers for weather stations (planned with the map)
  and the single radar at Fort Smith in full detail (planned for 2.5). The
  radar here is the national picture.
