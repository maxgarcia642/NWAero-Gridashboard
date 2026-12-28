import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { netlifyLocal } from './scripts/netlify-local.js';

/** What a visitor downloads before anything shows. The map is separate and loads later. */
const ENTRY_LIMIT_KB = 150;

/**
 * v1 had no build at all; this budget makes regressions visible. The general
 * size warning is off because the map library is over it by design.
 */
function entryBudget() {
  return {
    name: 'entry-budget',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        const size = chunk.isEntry ? Buffer.byteLength(chunk.code) / 1000 : 0;
        if (size > ENTRY_LIMIT_KB) {
          this.warn(
            `${chunk.fileName} is ${size.toFixed(0)} kB, over the ${ENTRY_LIMIT_KB} kB budget`,
          );
        }
      }
    },
  };
}

/** Gives the service worker a name for this build, so that browsers replace the old one. */
function stampServiceWorker() {
  let outDir;
  return {
    name: 'stamp-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const hash = createHash('sha256');
      // Every file the worker keeps a copy of. A change to any of them is a new build.
      const kept = [
        'index.html',
        'privacy.html',
        'icons.svg',
        'favicon.svg',
        'manifest.webmanifest',
      ];
      for (const name of kept) {
        hash.update(await readFile(resolve(outDir, name)));
      }
      const file = resolve(outDir, 'sw.js');
      const worker = await readFile(file, 'utf8');
      await writeFile(file, worker.replace('__BUILD__', hash.digest('hex').slice(0, 12)));
    },
  };
}

/**
 * The icons are copied into public/icons.svg, so the bundler cannot tell whose
 * they are. Their licence asks to travel with them, like those of the libraries.
 */
function iconNotice() {
  let root;
  let outDir;
  return {
    name: 'icon-notice',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const file = resolve(outDir, 'licenses.txt');
      // A build that failed has no notices yet, and should report its own error.
      const notices = await readFile(file, 'utf8').catch(() => null);
      if (notices === null) return;
      const icons = resolve(root, 'node_modules/bootstrap-icons');
      const { version, license } = JSON.parse(await readFile(resolve(icons, 'package.json')));
      const text = await readFile(resolve(icons, 'LICENSE'), 'utf8');
      await writeFile(
        file,
        [
          notices.trimEnd(),
          `## bootstrap-icons - ${version} (${license})`,
          'The icons in icons.svg are a selection from this set.',
          text.trim(),
          '',
        ].join('\n\n'),
      );
    },
  };
}

export default defineConfig({
  plugins: [netlifyLocal(), entryBudget(), stampServiceWorker(), iconNotice()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
    // The dashboard, and a privacy note that is plain text without any script.
    rolldownOptions: { input: { main: 'index.html', privacy: 'privacy.html' } },
    // The licences of the libraries in the bundle ship with it, as those licences ask.
    // iconNotice() above adds the one for the icons.
    license: { fileName: 'licenses.txt' },
  },
  worker: { format: 'es' },
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['tests/**/*.test.js'],
    coverage: {
      provider: 'v8',
      include: ['src/core/**'],
      thresholds: { lines: 80, functions: 80, branches: 70, statements: 80 },
    },
  },
});
