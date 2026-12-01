#!/usr/bin/env node
// The one check to require in branch protection. It reads the `needs` context of the `ci-green` job, as JSON, from the NEEDS environment
// variable, and passes only when every job it waits for finished with `success`.
//
// GitHub counts a skipped required check as passed, and a job that did not run because a job before it failed is skipped. So this job runs
// with `if: always()` and fails on `failure`, `cancelled` and `skipped` alike. A job that has a reason not to run decides that inside
// itself, prints why, and finishes with `success`, and so it never shows up here as a skip.
//
//   NEEDS='<toJSON(needs)>' node scripts/ci-green.mjs --expect test,skill-lint,scorecard,coderabbit
//
// Exit 0: every expected job succeeded. Exit 1: one did not, or one that was expected is missing from NEEDS. Exit 3: bad usage.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wantsHelp } from './plain.mjs';

// Pure. `needs` is the parsed `needs` context: { <job>: { result, outputs } }. `expected` is the list of job names the workflow waits for.
export function judge(needs, expected) {
  const problems = [];
  if (!needs || typeof needs !== 'object' || Array.isArray(needs)) return { ok: false, problems: ['NEEDS is not a JSON object, so no job can be read.'], seen: {} };
  const seen = {};
  for (const job of expected) {
    const result = needs[job]?.result;
    seen[job] = typeof result === 'string' ? result : 'missing';
    if (result !== 'success') problems.push(`${job} is ${seen[job]}, and only success counts.`);
  }
  for (const job of Object.keys(needs)) if (!expected.includes(job)) problems.push(`${job} is in needs but not in the list this check expects, so the list and the workflow have drifted apart.`);
  if (!expected.length) problems.push('The expected list is empty, so nothing would be checked.');
  return { ok: problems.length === 0, problems, seen };
}

export const USAGE = [
  'Usage: NEEDS=<json> node scripts/ci-green.mjs --expect <job>,<job>,...',
  '  Passes only when every expected job in the needs context finished with success. Failed, cancelled, skipped and missing all fail.',
  '  NEEDS   the needs context of the job, as JSON (${{ toJSON(needs) }} in a workflow)',
  '  --expect  the jobs it waits for, separated by commas',
  'Exit 0 every expected job succeeded, 1 one did not, 3 bad usage.',
].join('\n');

function main(args, env = process.env) {
  if (wantsHelp(args)) {
    console.log(USAGE);
    return 0;
  }
  if (args.length !== 2 || args[0] !== '--expect' || !args[1]) {
    console.error(USAGE);
    return 3;
  }
  let needs;
  try {
    needs = JSON.parse(env.NEEDS ?? '');
  } catch {
    console.error('NEEDS is not JSON.');
    return 1;
  }
  const expected = args[1].split(',').map((name) => name.trim()).filter(Boolean);
  const verdict = judge(needs, expected);
  const rows = Object.entries(verdict.seen).map(([job, result]) => `- ${job}: ${result}`);
  console.log(verdict.ok ? `PASS: all ${expected.length} jobs succeeded.` : `FAIL: ${verdict.problems.length} problem${verdict.problems.length === 1 ? '' : 's'}.`);
  for (const row of rows) console.log(row);
  for (const item of verdict.problems) console.log(`problem: ${item}`);
  if (!verdict.ok && env.GITHUB_ACTIONS === 'true') for (const item of verdict.problems) console.log(`::error title=ci-green::${item}`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `### ci-green\n\n**${verdict.ok ? 'PASS' : 'FAIL'}**\n\n${rows.join('\n')}\n`);
  return verdict.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
