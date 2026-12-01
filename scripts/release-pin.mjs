#!/usr/bin/env node
// Compares a built release file with the checksum docs/install.md tells people to check it against.
// The release workflow runs this before it publishes anything, so a file that the install page does not name never reaches a release.
//
//   node scripts/release-pin.mjs <100x-engineer-skill-X.Y.Z.tgz> [--page docs/install.md] [--report]
//
// Without --report a difference exits 1. With --report it prints the checksum to pin and exits 0, which is what a manual build of the workflow uses.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = /^100x-engineer-skill-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/;

export function pinOnPage(text) {
  const version = /^- Version: `([^`]+)`/m.exec(text)?.[1] ?? null;
  const sha256 = /^- SHA-256: `([0-9a-f]{64})`/m.exec(text)?.[1] ?? null;
  return { version, sha256 };
}

export function checkPin(file, pageFile) {
  const name = path.basename(file);
  const named = NAME.exec(name);
  if (!named) return { ok: false, message: `${name} is not named 100x-engineer-skill-<version>.tgz.` };
  const built = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const page = pinOnPage(fs.readFileSync(pageFile, 'utf8'));
  if (!page.version || !page.sha256) return { ok: false, built, message: `${pageFile} has no "- Version:" and "- SHA-256:" lines to compare with.` };
  if (page.version !== named[1]) return { ok: false, built, message: `${pageFile} names version ${page.version} and this file is version ${named[1]}. Pin the new release on the page before the tag.` };
  if (page.sha256 !== built) return { ok: false, built, message: `${pageFile} names SHA-256 ${page.sha256} and this build is ${built}.` };
  return { ok: true, built, message: `${name} matches the SHA-256 on ${pageFile}: ${built}` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const report = args.includes('--report');
  const pageAt = args.indexOf('--page');
  const page = pageAt > -1 ? args[pageAt + 1] : path.join(ROOT, 'docs', 'install.md');
  const file = args.find((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--page');
  if (!file) {
    console.error('Usage: node scripts/release-pin.mjs <100x-engineer-skill-X.Y.Z.tgz> [--page docs/install.md] [--report]');
    process.exit(2);
  }
  const result = checkPin(file, page);
  console.log(result.message);
  if (result.built) console.log(`SHA-256 of this build: ${result.built}`);
  process.exit(result.ok || report ? 0 : 1);
}
