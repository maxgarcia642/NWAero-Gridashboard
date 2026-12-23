# 0004. Keep the two keyed sources behind Netlify functions

Date: 2026-12-23
Status: accepted

## Context

Two sources need a key: OpenAQ for air monitors, and the U.S. Energy
Information Administration (EIA) for power demand. Everything that is sent to a
browser can be read by anyone, so a key in the page is a public key. Every
other source NWAero uses lets browsers ask it directly and needs no key.

## Decision

For these two, the browser asks NWAero's own address and a Netlify function
asks the source:

- `/api/air` asks OpenAQ, with `OPENAQ_API_KEY`
- `/api/grid` asks EIA, with `EIA_API_KEY`

The keys are environment variables, set in Netlify's dashboard. They are never
written into the repository, into `netlify.toml` or into anything under `src/`.
Nothing else goes through a function.

Both functions keep to the same rules, which live in `netlify/shared/source.js`:

- Every request to a source has a time limit and says who is asking: its
  `User-Agent` names this project and its repository. A browser may not set
  that header, so only the functions can.
- Browsers and Netlify may reuse a good answer for ten minutes, so one request
  to the source serves every visitor.
- An error never repeats the address that was asked, because EIA wants its key
  inside the address.
- A missing key is answered with status 503 and the name of the missing
  setting, so that a monitor notices. The page reads the reason and says what
  is missing: the grid panel says that a key is needed, and the air panel shows
  a model estimate that is marked as one.
- `/api/air` answers only for the four cities on the page, written exactly as
  the page writes them. Anything else is refused before a request is spent, so
  nobody can use up the key, or the hosting allowance, by asking for other
  places.

## Consequences

- No key can leak through the page or its source maps.
- The two functions count against Netlify's allowance. Reusing answers for ten
  minutes keeps that small.
- A new or changed key takes effect only with the next deploy.
- Working on the code needs no Netlify tooling: `npm run dev` answers `/api/*`
  itself and reads the keys from `.env.local`.
- When a source changes its format, one small file changes.
