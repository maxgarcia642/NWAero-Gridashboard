# 0003. Link to IDrive Arkansas instead of showing its data

Date: 2026-12-23
Status: accepted

## Context

Version 1 asked IDrive Arkansas for incidents and cameras straight from the
browser, which the browser blocked. Version 2.0 fetched both through two
functions and showed them inside NWAero.

The build guide (section 3.7) reads the terms of IDrive Arkansas this way: its
Acceptable Use policy does not allow its content to be framed or presented as
one's own, asks for the credit "provided courtesy of the Arkansas Department of
Transportation", and limits what developers may do with the data. Its camera
terms forbid linking to a camera from another site or app.

## Decision

Until the department gives written permission, NWAero neither fetches nor shows
its data.

- The traffic panel is one card: a link to the IDrive Arkansas home page, opened
  in a new tab, and the credit line. It links to the home page only, never to a
  camera or to a place on the state's map.
- The two functions and the two panels of version 2.0 are gone.
- No request goes to IDrive Arkansas when the page loads, and the content
  security policy in `netlify.toml` does not name its address.

## Permission request

The letter is in the build guide, section 3.7. It asks to show the list of
current incidents in Benton and Washington counties, credited and linked,
refreshed no more often than every five minutes, and without camera pictures.

- Sent: not yet, as of 2026-12-23. Sending it is the maintainer's step.
- Answer: none.

Whoever sends the letter writes the date here, and the answer when it comes.

## Consequences

- No crashes, closures or cameras inside NWAero. One more tap takes the reader
  to the state's own map.
- Nothing here can break the department's terms or add to the load on its
  servers.
- If permission comes, a new record replaces this one and names the conditions.
- A test in `tests/site.test.js` fails when anything that ships names an
  IDrive Arkansas address other than its home page.
