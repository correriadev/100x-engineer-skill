#!/usr/bin/env node
// Holds an OpenSSF Scorecard result (https://scorecard.dev) to the floors in .github/scorecard-policy.json.
//
//   node scripts/scorecard-gate.mjs --mode local  [--file <result.json>] [--policy <file>]
//   node scripts/scorecard-gate.mjs --mode remote [--file <result.json>] [--policy <file>]
//
// local:  runs the `scorecard` command (or $SCORECARD_BIN) in local mode on a clean `git archive HEAD` export of this checkout. That is the
//         run a pull request can have, because Scorecard's own action refuses to publish from one. The checks that need GitHub's API
//         (Branch-Protection, Code-Review, CI-Tests, SAST, ...) are not scored here, so the floors name only the checks local mode scores.
// remote: reads the result Scorecard published for the default branch, at api.scorecard.dev. That exists only after the `Scorecard`
//         workflow has run on main once, so a 404 is "no result yet", exit 4, never a pass.
//
// Exit 0: every floor is met. Exit 1: a floor is missed, a floored check is missing or could not be scored (score -1). Exit 2: the result
// could not be read. Exit 3: the command line or the policy was wrong. Exit 4: remote mode, and nothing has been published yet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from '../lib/proc.mjs';
import { plain, wantsHelp } from './plain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Pure. `floors` is { minOverall, checks: { <name>: <lowest accepted score> } }. Unknown is never a pass: a floored check that is absent
// from the result, listed twice, or that Scorecard could not score (-1), is a problem.
export function judge(result, floors) {
  const problems = [];
  const notices = [];
  const listed = Array.isArray(result?.checks) ? result.checks : [];
  const scores = new Map(listed.map((check) => [check?.name, check?.score]));
  const times = (name) => listed.filter((check) => check?.name === name).length;
  const overall = result?.score;
  if (typeof overall !== 'number' || Number.isNaN(overall)) problems.push('The result has no overall score.');
  else if (overall < floors.minOverall) problems.push(`The overall score is ${overall}, below the floor ${floors.minOverall}.`);
  for (const [name, floor] of Object.entries(floors.checks ?? {})) {
    const score = scores.get(name);
    if (times(name) > 1) problems.push(`${name} is in the result ${times(name)} times, so which score counts is unknown, and its floor is ${floor}.`);
    else if (typeof score !== 'number' || Number.isNaN(score)) problems.push(`${name} is not in the result, and its floor is ${floor}.`);
    else if (score < 0) problems.push(`${name} could not be scored (${score}), and its floor is ${floor}.`);
    else if (score < floor) problems.push(`${name} scores ${score}, below the floor ${floor}.`);
    else if (score > floor) notices.push(`${name} scores ${score} and its floor is ${floor}. The floor can rise.`);
  }
  return { ok: problems.length === 0, problems, notices, overall: typeof overall === 'number' ? overall : null };
}

// Checks that the policy is usable before it judges anything, so a typo in the policy cannot make the gate pass by judging nothing.
export function policyProblems(policy, mode) {
  const floors = policy?.[mode];
  if (!floors || typeof floors !== 'object') return [`The policy has no "${mode}" section.`];
  const problems = [];
  if (typeof floors.minOverall !== 'number' || floors.minOverall < 0 || floors.minOverall > 10) problems.push(`"${mode}.minOverall" must be a number from 0 to 10.`);
  const names = Object.keys(floors.checks ?? {});
  if (!names.length) problems.push(`"${mode}.checks" names no check, so nothing would be judged.`);
  for (const name of names) {
    const floor = floors.checks[name];
    if (typeof floor !== 'number' || floor < 0 || floor > 10) problems.push(`"${mode}.checks.${name}" must be a number from 0 to 10.`);
  }
  return problems;
}

export async function fetchPublished(repo, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const url = `https://api.scorecard.dev/projects/github.com/${repo}`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

function runLocal(root = ROOT) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-'));
  try {
    const archive = runProgram('git', ['archive', '--format=tar', 'HEAD'], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    if (archive.status !== 0) throw new Error(`git archive failed: ${archive.stderr?.toString().trim()}`);
    const unpack = runProgram('tar', ['-x', '-C', scratch], { input: archive.stdout });
    if (unpack.status !== 0) throw new Error(`tar failed: ${unpack.stderr?.toString().trim()}`);
    const bin = process.env.SCORECARD_BIN || 'scorecard';
    const run = runProgram(bin, ['--local', scratch, '--format', 'json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (run.error?.code === 'ENOENT') throw Object.assign(new Error(`${path.basename(bin)} is not installed. Get it from github.com/ossf/scorecard/releases, or set SCORECARD_BIN.`), { plain: true });
    if (run.error) throw new Error(`${bin} could not start: ${run.error.message}`);
    if (run.status !== 0) throw new Error(`${bin} exited ${run.status}: ${run.stderr.trim().slice(-400)}`);
    return JSON.parse(run.stdout);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const FLAGS = ['--mode', '--file', '--policy'];

export function parseArgs(args) {
  const out = {};
  for (let at = 0; at < args.length; at += 2) {
    if (!FLAGS.includes(args[at])) throw new Error(`Unknown argument "${args[at]}". Flags: ${FLAGS.join(' ')}, each followed by a value.`);
    if (args[at + 1] === undefined || args[at + 1].startsWith('--')) throw new Error(`${args[at]} needs a value.`);
    out[args[at].slice(2)] = args[at + 1];
  }
  if (!['local', 'remote'].includes(out.mode)) throw new Error('--mode must be local or remote.');
  return out;
}

export const USAGE = [
  'Usage: node scripts/scorecard-gate.mjs --mode local|remote [--file <result.json>] [--policy <file>]',
  '  local   run Scorecard on a clean export of this checkout and judge it against the local floors',
  '  remote  read the result Scorecard published for this repository and judge it against the remote floors',
  '  --file    judge this result file instead of running or fetching one',
  'Exit 0 every floor met, 1 a floor missed, 2 the result could not be read, 3 bad usage, 4 remote and nothing published yet.',
].join('\n');

async function main(args) {
  if (wantsHelp(args)) {
    console.log(USAGE);
    return 0;
  }
  let flags;
  try {
    flags = parseArgs(args);
  } catch (error) {
    console.error(error.message);
    return 3;
  }
  const policy = JSON.parse(fs.readFileSync(flags.policy ?? path.join(ROOT, '.github', 'scorecard-policy.json'), 'utf8'));
  const bad = policyProblems(policy, flags.mode);
  if (bad.length) {
    for (const item of bad) console.error(`policy: ${item}`);
    return 3;
  }
  let result;
  try {
    result = flags.file ? JSON.parse(fs.readFileSync(flags.file, 'utf8')) : flags.mode === 'local' ? runLocal() : await fetchPublished(policy.repo);
  } catch (error) {
    console.error(error.plain ? error.message : `No Scorecard result could be read: ${error.message}`);
    return 2;
  }
  if (!result) {
    console.error(`NO RESULT: Scorecard has not published a result for ${policy.repo} yet. The Scorecard workflow has to run on the default branch first.`);
    return 4;
  }
  const verdict = judge(result, policy[flags.mode]);
  console.log(plain(verdict.ok
    ? `PASS: Scorecard ${flags.mode} result ${verdict.overall} meets ${Object.keys(policy[flags.mode].checks).length} floors and the overall floor ${policy[flags.mode].minOverall}.`
    : `FAIL: ${verdict.problems.length} Scorecard floor${verdict.problems.length === 1 ? '' : 's'} missed in the ${flags.mode} result.`));
  for (const item of verdict.notices) console.log(`notice: ${plain(item)}`);
  for (const item of verdict.problems) console.log(`problem: ${plain(item)}`);
  if (process.env.GITHUB_ACTIONS === 'true') for (const item of verdict.problems) console.log(`::error title=Scorecard ${flags.mode}::${plain(item)}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [`### OpenSSF Scorecard (${flags.mode})`, '', `**${verdict.ok ? 'PASS' : 'FAIL'}**, overall ${verdict.overall}, floor ${policy[flags.mode].minOverall}.`, ''];
    for (const item of verdict.problems) lines.push(`- ${plain(item)}`);
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  }
  return verdict.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
