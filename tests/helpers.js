/** Shared by the tests. Not a test file itself. */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi } from 'vitest';

const root = resolve(import.meta.dirname, '..');

export const projectFile = (name) => readFileSync(resolve(root, name), 'utf8');

/** Puts the real page up, so a test fails when the markup and the code drift apart. */
export function openPage() {
  const html = projectFile('index.html');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
}

/**
 * Stands in for the network. Each route is [part of the address, reply], where
 * a reply is plain data, a Response, an Error, or a function that returns one.
 * An address without a route fails, so no test ever reaches a real server.
 */
export function stubNetwork(routes) {
  const requests = [];
  vi.stubGlobal('fetch', async (input, options) => {
    const url = String(input?.url ?? input);
    requests.push({ url, options });
    const match = routes.find(([part]) => url.includes(part));
    if (!match) throw new TypeError(`No route for ${url}`);
    const reply = typeof match[1] === 'function' ? await match[1](url, options) : match[1];
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  });
  return requests;
}

/** 11:08 PM on December 22 in Arkansas, when the alerts in fixtures/alerts.json were in force. */
export const STORM_NIGHT = Date.parse('2026-12-23T05:08:00Z');
