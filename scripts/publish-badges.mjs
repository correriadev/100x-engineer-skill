#!/usr/bin/env node
// Puts the badge files that `audit-status.mjs --badges <dir>` wrote onto the `badges` branch, which the README badges read through
// shields.io. The branch holds only those files, has no common history with main, and gets a new commit only when a file changed.
//
//   node scripts/publish-badges.mjs <dir> [--remote <url or name>] [--branch badges] [--dry-run]
//
// It uses git's plumbing, so the working tree and the current branch are never touched. This is the only script in the repository that
// pushes; the workflow that runs it (`audit-status.yml`) is the only job with `contents: write`.
//
// Exit 0: pushed, or nothing changed, or --dry-run. Exit 1: git failed. Exit 3: bad usage or a folder without badge files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from '../lib/proc.mjs';
import { wantsHelp } from './plain.mjs';

const NAME = /^[\w-]+\.json$/;

function git(args, { cwd, input } = {}) {
  const run = runProgram('git', args, { cwd, input, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${(run.stderr || run.stdout).trim().slice(-300)}`);
  return run.stdout.trim();
}

// Publishes the *.json files of `dir`. Returns { pushed, commit, reason }. `remote` is a name or a URL.
export function publish(dir, { cwd = process.cwd(), remote = 'origin', branch = 'badges', dryRun = false, author = { name: 'badges', email: 'badges@users.noreply.github.com' } } = {}) {
  const files = fs.readdirSync(dir).filter((name) => NAME.test(name)).sort();
  if (!files.length) throw Object.assign(new Error(`${dir} holds no badge files (<name>.json).`), { usage: true });
  for (const name of files) {
    const body = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (body?.schemaVersion !== 1 || typeof body.label !== 'string' || typeof body.message !== 'string') throw Object.assign(new Error(`${name} is not a shields.io endpoint badge.`), { usage: true });
  }
  const entries = files.map((name) => `100644 blob ${git(['hash-object', '-w', path.join(dir, name)], { cwd })}\t${name}\n`).join('');
  const tree = git(['mktree'], { cwd, input: entries });
  const lsRemote = git(['ls-remote', '--heads', remote, branch], { cwd });
  const parent = lsRemote ? lsRemote.split(/\s+/)[0] : null;
  if (parent) {
    git(['fetch', '--quiet', '--no-tags', remote, `${branch}:refs/remotes/badges-publish/${branch}`], { cwd });
    if (git(['rev-parse', `${parent}^{tree}`], { cwd }) === tree) return { pushed: false, commit: parent, reason: 'the badge files did not change' };
  }
  const env = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
  const run = runProgram('git', ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Badge status from the skills.sh audits'], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  if (run.status !== 0) throw new Error(`git commit-tree failed: ${run.stderr.trim()}`);
  const commit = run.stdout.trim();
  if (dryRun) return { pushed: false, commit, reason: 'dry run' };
  git(['push', '--quiet', remote, `${commit}:refs/heads/${branch}`], { cwd });
  return { pushed: true, commit, reason: parent ? 'updated' : 'created' };
}

export const USAGE = [
  'Usage: node scripts/publish-badges.mjs <dir> [--remote <url or name>] [--branch badges] [--dry-run]',
  '  Puts the *.json badge files of <dir> on the badges branch, which has no history in common with main.',
  '  --dry-run  say what would be pushed, push nothing',
  'Exit 0 pushed, nothing changed or --dry-run, 1 git failed, 3 bad usage or a folder without badge files.',
].join('\n');

function main(args) {
  if (wantsHelp(args)) {
    console.log(USAGE);
    return 0;
  }
  const flags = { remote: 'origin', branch: 'badges', dryRun: false };
  let dir;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--remote' || arg === '--branch') {
      if (args[at + 1] === undefined || args[at + 1].startsWith('--')) { console.error(`${arg} needs a value.`); return 3; }
      flags[arg.slice(2)] = args[(at += 1)];
    } else if (arg.startsWith('--') || dir) { console.error(`Unknown argument "${arg}".`); return 3; } else dir = arg;
  }
  if (!dir) { console.error(USAGE); return 3; }
  try {
    const result = publish(dir, flags);
    console.log(`${result.pushed ? 'PUSHED' : 'NOT PUSHED'}: ${result.reason} (${result.commit.slice(0, 10)}) on ${flags.branch}.`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return error.usage ? 3 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
