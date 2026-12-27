#!/usr/bin/env node
// Packs the package the way `npm publish` does, then bundles its public entry
// from that tarball. The bundle fails if a file the library imports is missing
// from package.json "files". Builds the one-file stage and browser bundles first
// and fails if either is missing from the package.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-pack-'));

try {
  // ./stage and ./browser are one minified file each. They are not committed on
  // development, so build them here the way a release does before packing.
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-stage.mjs')], { cwd: ROOT, stdio: 'inherit' });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-browser.mjs')], { cwd: ROOT, stdio: 'inherit' });
  const json = execSync(`npm pack --json --pack-destination "${tmp}"`, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  // npm 11 prints an array of packages, npm 12 an object keyed by package name
  const packed = JSON.parse(json);
  const info = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
  // relative paths from inside tmp: GNU tar (Git for Windows) reads "C:\..." as host:path
  execFileSync('tar', ['-xzf', info.filename], { cwd: tmp });
  const pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package', 'package.json'), 'utf8'));
  for (const relFile of ['browser/es3d-stage.min.js', 'browser/es3d.min.js']) {
    if (!fs.existsSync(path.join(tmp, 'package', relFile))) throw new Error(`${relFile} is missing from the package`);
  }
  const rel = (pkg.exports && pkg.exports['.']) || pkg.main;
  const entry = path.join(tmp, 'package', rel);
  const input = path.join(tmp, 'entry.js');
  fs.writeFileSync(input, "import * as es3d from '@es3d/es3d';\nif (typeof es3d.compile !== 'function' || typeof es3d.createRenderer !== 'function') throw new Error('public entry is incomplete');\n");
  const vite = await import('vite');
  await vite.build({
    configFile: false,
    root: tmp,
    logLevel: 'warn',
    resolve: { alias: [{ find: /^@es3d\/es3d$/, replacement: entry }] },
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      copyPublicDir: false,
      modulePreload: false,
      rolldownOptions: {
        input,
        output: { format: 'es', codeSplitting: false },
      },
    },
  });
  console.log(`${info.filename}: ${info.entryCount} files, ${(info.size / 1000).toFixed(1)} kB — entry bundles from the tarball.`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
