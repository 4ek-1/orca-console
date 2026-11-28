// Remove compiled test files from dist/ before Tauri bundles the server.
// `npm run build` recreates them for `npm test`, so this only affects installers.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.test.js')) rmSync(full, { force: true });
  }
}

walk(path.resolve('dist'));

// Drop the previous resource staging copy so Tauri recopies the cleaned dist
// instead of keeping stale test files from an earlier build.
const stagedServer = path.resolve('src-tauri/target/release/server');
if (existsSync(stagedServer)) rmSync(stagedServer, { recursive: true, force: true });
