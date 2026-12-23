# 0002. Work out the air quality index from 40 CFR Part 58, Appendix G

Date: 2026-12-23
Status: accepted

## Context

The air panel turns a fine-particle reading (PM2.5, in µg/m³) into the
U.S. Air Quality Index. Version 2.0 did that with a table whose top band was
left over from before the 2024 revision of the federal rule. It got three
things wrong:

- Its Hazardous band ran up to 500.4 µg/m³, so the line was too flat. At
  300 µg/m³ it showed 355 where the rule gives 449.
- It stopped at the top of the table, so nothing could read above 500.
- It did not drop the second decimal. A reading of 9.05 µg/m³ fell between two
  bands and came out as Moderate (51) instead of Good (50).

Readings that high are rare and usually mean wildfire smoke. Those are the
hours when people look at an air quality page.

## Decision

`pm25ToAQI` in `src/core/util.js` follows Appendix G to 40 CFR Part 58 as
revised in 2024:

| PM2.5, µg/m³ | Index | Category |
|---|---|---|
| 0.0 to 9.0 | 0 to 50 | Good |
| 9.1 to 35.4 | 51 to 100 | Moderate |
| 35.5 to 55.4 | 101 to 150 | Unhealthy for sensitive groups |
| 55.5 to 125.4 | 151 to 200 | Unhealthy |
| 125.5 to 225.4 | 201 to 300 | Very unhealthy |
| 225.5 to 325.4 | 301 to 500 | Hazardous |

- The reading is cut to one decimal place before the lookup. It is not rounded.
- Above 325.4 the line of the last band goes on, and the panel says
  "Hazardous, above the top of the AQI scale".
- A missing or negative reading gives no index at all, never a 0.

The tests in `tests/util.test.js` are written from this table, with a value on
each side of every boundary. They are not written from the code.

## Consequences

- The panel shows the right number in heavy smoke.
- When the rule changes again, the table and its tests change together, in one
  place.
- The official index is an average over 24 hours. The panel works from the
  latest reading alone and does not count ozone. It says so under the number
  and links to AirNow for the official value.
- When no monitor nearby has a recent reading, a model estimate from Open-Meteo
  fills in. It arrives as a finished index, so only its category is looked up
  here, and the panel marks it as an estimate.
