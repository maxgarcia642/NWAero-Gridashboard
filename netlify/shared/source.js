/**
 * What the functions have in common: asking a data source, and answering the page.
 *
 * Keys stay on the server. An error never repeats the address that was asked,
 * because for one of the sources the key is part of it.
 */

export class SourceError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'SourceError';
    this.status = status;
  }
}

/**
 * Tells each source who is asking and where to complain. A browser may not set
 * this header, so only the functions can.
 */
export const AGENT = 'NWAero (https://github.com/maxgarcia642/NWAero-Gridashboard)';

/** Fetches JSON from a source, or throws a SourceError that is safe to show. */
export async function askSource(name, url, { headers = {}, timeout = 8000 } = {}) {
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': AGENT, ...headers },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new SourceError(`${name} responded ${response.status}`, 502);
    return await response.json();
  } catch (error) {
    if (error instanceof SourceError) throw error;
    if (error?.name === 'TimeoutError') throw new SourceError(`${name} timed out`, 504);
    if (error instanceof SyntaxError)
      throw new SourceError(`${name} sent an unreadable answer`, 502);
    throw new SourceError(`${name} could not be reached`, 504);
  }
}

/**
 * @param {object} body
 * @param {{ status?: number, seconds?: number }} options
 *   seconds: how long browsers and Netlify may reuse the answer
 */
export function answer(body, { status = 200, seconds = 0 } = {}) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': seconds ? `public, max-age=${seconds}` : 'no-store',
      ...(seconds && {
        // One request to the source then serves every visitor.
        'Netlify-CDN-Cache-Control': `public, durable, max-age=${seconds}, stale-while-revalidate=${seconds}`,
        'Netlify-Vary': 'query=lat|lon',
      }),
    },
  });
}

/**
 * The answer while a key has not been set for this site. It is an error on
 * purpose: a monitor then sees it, where a calm 200 would hide it for months.
 * Naming the setting gives nothing away, and tells the maintainer what to do.
 */
export function unconfigured(setting) {
  return answer(
    { error: 'unconfigured', message: `${setting} is not set for this site` },
    { status: 503, seconds: 300 },
  );
}

/** The answer for a source that failed. Anything unexpected is logged, not shown. */
export function failure(error) {
  if (error instanceof SourceError)
    return answer({ error: error.message }, { status: error.status });
  console.error(error);
  return answer({ error: 'Unexpected problem' }, { status: 500 });
}
