# 0001. Use Node 24 everywhere

Date: 2026-12-23
Status: accepted

## Context

Version 2.0 asked for Node 20 or newer and named no version for the build or
for continuous integration. Node 20 reached the end of its support on
30 April 2026.

The tools need a current Node too. As installed for this version, and going by
what each package states about itself:

| Tool | Node versions it accepts |
|---|---|
| Vite 8.4 | 20 from 20.19, or 22.12 and newer |
| Vitest 5.1 | 22 from 22.12, 24, or 26 and newer |
| jsdom 29 | 20 from 20.19, 22 from 22.13, or 24 and newer |
| Lighthouse CI 0.18 | 22.19 and newer |

Node 24 is a long-term-support line. It went into maintenance on
20 October 2026 and is supported until 30 April 2028. Node 26 has been the
newest long-term-support line since 28 October 2026. The dates are from the
release schedule that the Node.js project publishes.

## Decision

Node 24 is the one version for this project: on a developer's computer, in
continuous integration and for the Netlify build. Only the major version is
pinned, so every place takes the newest 24.x. The choice is looked at again
each April, the month in which Node lines reach their end.

It is written down in three places, and they have to agree:

- `.nvmrc` says `24`, and the GitHub workflow reads it
- `package.json` says `"engines": { "node": ">=24" }`
- `netlify.toml` says `NODE_VERSION = "24"`

## Consequences

- One version to test against, and the same result on every machine.
- Anyone who works on the code needs Node 24 or newer.
- The project has to be on a newer line before May 2028. The first review is
  due in April 2027. Every tool named above already accepts Node 26.
- Not confirmed yet: which Node version Netlify gives the two functions. That
  can only be read from a function's log after a deploy, and this version has
  not been deployed.
