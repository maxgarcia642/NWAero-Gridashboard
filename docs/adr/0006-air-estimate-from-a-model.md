# 0006. Show a model estimate when no air monitor has a recent reading

Date: 2026-12-23
Status: proposed

## Context

The air panel reads monitors through OpenAQ, which needs a key (record 0004).
Without a key, or when no monitor within 25 kilometers has reported in the last
three hours, version 2.0 had nothing to show. An empty air panel cannot be told
apart from clean air.

## Decision

When there is no measured value, the panel shows the U.S. air quality index
from Open-Meteo's air quality service. Its figures come from the model of the
Copernicus Atmosphere Monitoring Service. The browser asks Open-Meteo directly,
with the coordinates of the chosen city and without a key.

The estimate is never passed off as a measurement:

- The panel's status reads "Estimate", not "Live".
- Under the number it says "Model estimate for" the city, "not a measurement".
- The footnote names the model, says that one value covers an area about
  28 miles across, credits Open-Meteo with a link, and links to AirNow for
  official readings.
- When the reason is a missing key, the footnote says that readings from air
  monitors are not set up on this site yet.

Terms, as read on Open-Meteo's own pages in December 2026: free for
non-commercial use with fewer than 10,000 calls a day, under CC BY 4.0, which
asks for the credit.

## Consequences

- The panel shows something useful from the first day, also before the OpenAQ
  key is set.
- The model cannot see smoke from a nearby fire. The footnote says so in
  plainer words, and that is the reason the monitors come first.
- NWAero has to stay non-commercial, or pay Open-Meteo, or drop the estimate.
- To watch: each open page asks every ten minutes for as long as no monitor
  answers. About 10,000 short visits in a day, or 70 pages left open all day,
  would reach the limit. With the key set and a monitor reporting, the model is
  not asked at all.
