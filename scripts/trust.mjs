#!/usr/bin/env node
// `npm run trust`: the trust checks that CI runs, on this checkout, in one command, so a contributor sees the result before pushing.
//
//   node scripts/trust.mjs                      all three checks, one short line each
//   node scripts/trust.mjs --only <step>        one check, with everything its script printed
//   node scripts/trust.mjs --help
//
// Each step is the same script CI runs, and this file judges nothing itself. A step that cannot run here (no network for the live audit
// read, no `scorecard` command) is reported as SKIPPED. A skipped step, and an audit read that says NOT VERIFIED, are not a pass, and the headline says how many there were.
// CodeRabbit is not a step: it reviews a pull request, so it exists only there.
//
// Exit 0: every step that ran passed. Exit 1: one failed, or a script exited in a way that means a broken setup. Exit 3: bad usage.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// `unreadable` is the exit code that script uses for "I could not get what I judge" (offline, command missing), as its header says.
// `show` is the line of its output that sums it up: the first for the two gates (their headline), the last for skill-lint, whose first
// line is the reminder that it is a guard and not a scanner.
export const STEPS = [
  { name: 'skill-lint', script: 'skill-lint.mjs', args: [], unreadable: null, show: 'last' },
  { name: 'audit-status', script: 'audit-status.mjs', args: [], unreadable: 2, show: 'first' },
  { name: 'scorecard', script: 'scorecard-gate.mjs', args: ['--mode', 'local'], unreadable: 2, show: 'first' },
];
const WIDTH = 110;

export const WHY_OPEN = 'Not confirmed means it could not run here, or its audits wait for skills.sh. It is not a pass.';
export const NOT_HERE = 'CodeRabbit reviews pull requests, so it runs only there.';

// Pure. `outcome` is { status, stdout, stderr, error } of one run. Returns { state: 'pass' | 'fail' | 'skipped' | 'unverified', line }.
// `unverified` is a script that exited 0 and said NOT VERIFIED on its first line: its audits are still waiting for skills.sh, so the exit
// code is not the answer and nothing here may call it a pass.
export function classify(step, outcome) {
  const lines = (text) => String(text ?? '').split('\n').filter((line) => line.trim());
  const first = lines(outcome.stdout)[0] ?? '';
  const complaint = lines(outcome.stderr)[0] ?? '';
  if (outcome.error) return { state: 'fail', line: `could not start: ${outcome.error}` };
  const summary = (step.show === 'last' ? lines(outcome.stdout).at(-1) : first) ?? '';
  if (outcome.status === 0) return /^NOT VERIFIED\b/.test(first) ? { state: 'unverified', line: first } : { state: 'pass', line: summary || 'exit 0' };
  if (step.unreadable !== null && outcome.status === step.unreadable) return { state: 'skipped', line: complaint || 'could not be read here' };
  return { state: 'fail', line: first || complaint || `exit ${outcome.status}` };
}

// Pure. A row's line, cut to one screen line at the last space that leaves most of the room used, so that no word is cut in half.
// The whole text is one `--only <step>` away.
export function shorten(text, width = WIDTH) {
  if (text.length <= width) return text;
  const room = width - 3;
  const space = text.lastIndexOf(' ', room);
  return `${text.slice(0, space > room * 0.6 ? space : room).trimEnd()}...`;
}

// Pure. One row of the list, cut so that it fits `columns` characters (the width of the terminal, 120 when it is not a terminal).
export function rowOf(row, columns = 120) {
  const prefix = `- ${row.name} [${row.state}] `;
  return prefix + shorten(row.line, Math.max(24, columns - prefix.length));
}

// Pure. `rows` is [{ name, state, line }]. The headline says PASS only when every check ran and passed.
export function headlineOf(rows) {
  const failed = rows.filter((row) => row.state === 'fail').length;
  const open = rows.filter((row) => row.state === 'skipped' || row.state === 'unverified').length;
  if (failed) return `FAIL: ${failed} of ${rows.length} checks failed.`;
  if (open) return `NOT COMPLETE: ${rows.length - open} of ${rows.length} passed, ${open} not confirmed.`;
  return `PASS: ${rows.length} of ${rows.length} checks passed.`;
}

export function runSteps(steps, { spawn = spawnSync, node = process.execPath, cwd = ROOT, env = process.env } = {}) {
  return steps.map((step) => {
    const run = spawn(node, [path.join(cwd, 'scripts', step.script), ...step.args], { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { name: step.name, full: String(run.stdout ?? '').trimEnd(), ...classify(step, { status: run.status, stdout: run.stdout, stderr: run.stderr, error: run.error?.message }) };
  });
}

export const USAGE = 'Usage: node scripts/trust.mjs [--only <step>]\n  no flag      all checks, one short line each\n  --only <step>  one check, in full. Steps: skill-lint, audit-status, scorecard\n  --help       this text\nExample: node scripts/trust.mjs --only audit-status';

export function parseArgs(args) {
  if (!args.length) return {};
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) return { help: true };
  if (args.length !== 2 || args[0] !== '--only') throw new Error(USAGE);
  if (!STEPS.some((step) => step.name === args[1])) throw new Error(`Unknown step "${args[1]}". Steps: ${STEPS.map((step) => step.name).join(', ')}.`);
  return { only: args[1] };
}

function main(args) {
  let flags;
  try {
    flags = parseArgs(args);
  } catch (error) {
    console.error(error.message);
    return 3;
  }
  if (flags.help) {
    console.log(USAGE);
    return 0;
  }
  const rows = runSteps(flags.only ? STEPS.filter((step) => step.name === flags.only) : STEPS);
  const headline = headlineOf(rows);
  console.log(headline);
  if (headline.startsWith('NOT COMPLETE')) console.log(WHY_OPEN);
  if (flags.only) {
    const [row] = rows;
    console.log(`\n${row.name} [${row.state}]\n${row.full || row.line}`);
    return row.state === 'fail' ? 1 : 0;
  }
  for (const row of rows) console.log(rowOf(row, process.stdout.columns || 120));
  console.log(`- coderabbit: ${NOT_HERE}`);
  console.log('A check in full: node scripts/trust.mjs --only <step>');
  return rows.some((row) => row.state === 'fail') ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
