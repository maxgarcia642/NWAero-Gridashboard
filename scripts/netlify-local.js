/**
 * Makes `npm run dev` and `npm run preview` behave like the deployed site, with
 * nothing extra to install: the functions in netlify/functions answer on their
 * own paths, and the preview also sends the headers set in netlify.toml.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEnv } from 'vite';

const FUNCTIONS = 'netlify/functions';
const KEYS = ['OPENAQ_API_KEY', 'EIA_API_KEY'];

/** Reads the [[headers]] blocks. Knows only as much TOML as netlify.toml uses. */
export function readHeaderRules(toml) {
  const rules = [];
  let section = '';
  for (const line of toml.split(/\r?\n/).map((text) => text.trim())) {
    if (line.startsWith('[')) {
      section = line;
      if (section === '[[headers]]') rules.push({ path: '', headers: {} });
      continue;
    }
    const [, key, value] = /^([\w-]+) = "(.*)"$/.exec(line) ?? [];
    if (section === '[[headers]]' && key === 'for') rules.at(-1).path = value;
    if (section === '[headers.values]' && key) rules.at(-1).headers[key] = value;
  }
  return rules;
}

/** Netlify's paths are exact, or end in a star that stands for anything. */
export function headersFor(rules, pathname) {
  const matching = rules.filter(({ path }) =>
    path.endsWith('*') ? pathname.startsWith(path.slice(0, -1)) : pathname === path,
  );
  return Object.assign({}, ...matching.map(({ headers }) => headers));
}

/** Runs whichever function has asked for this path, or passes the request on. */
function runFunctions(root, load) {
  const files = readdirSync(resolve(root, FUNCTIONS)).filter((name) => name.endsWith('.js'));
  return async (request, response, next) => {
    const url = new URL(request.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return next();
    try {
      const modules = await Promise.all(files.map((name) => load(`${FUNCTIONS}/${name}`)));
      const match = modules.find(({ config }) => config.path === url.pathname);
      if (!match) return next();
      const result = await match.default(new Request(url, { method: request.method }));
      response.statusCode = result.status;
      for (const [name, value] of result.headers) response.setHeader(name, value);
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) {
      next(error);
    }
  };
}

export function netlifyLocal() {
  let root;
  return {
    name: 'netlify-local',
    configResolved(config) {
      root = config.root;
      const saved = loadEnv(config.mode, root, KEYS);
      for (const key of KEYS) if (saved[key]) process.env[key] ??= saved[key];
    },
    configureServer(server) {
      server.middlewares.use(runFunctions(root, (file) => server.ssrLoadModule(`/${file}`)));
    },
    configurePreviewServer(server) {
      const rules = readHeaderRules(readFileSync(resolve(root, 'netlify.toml'), 'utf8'));
      server.middlewares.use((request, response, next) => {
        const { pathname } = new URL(request.url, 'http://localhost');
        for (const [name, value] of Object.entries(headersFor(rules, pathname))) {
          response.setHeader(name, value);
        }
        next();
      });
      server.middlewares.use(
        runFunctions(root, (file) => import(pathToFileURL(resolve(root, file)))),
      );
    },
  };
}
