import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { judge } from '../scripts/ci-green.mjs';
import { wantsHelp } from '../scripts/plain.mjs';
import { publish } from '../scripts/publish-badges.mjs';
import { ROOT } from './helpers.mjs';

const GREEN = path.join(ROOT, 'scripts', 'ci-green.mjs');
const PUBLISH = path.join(ROOT, 'scripts', 'publish-badges.mjs');
const need = (result) => ({ result, outputs: {} });
const green = (needs, expect, extra = {}) => spawnSync(process.execPath, [GREEN, '--expect', expect], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '', NEEDS: JSON.stringify(needs), ...extra } });

test('ci-green passes only when every expected job succeeded', () => {
  assert.equal(judge({ a: need('success'), b: need('success') }, ['a', 'b']).ok, true);
});

test('ci-green fails on failure, cancelled and skipped, because GitHub counts a skipped required check as passed', () => {
  for (const result of ['failure', 'cancelled', 'skipped']) {
    const verdict = judge({ a: need('success'), b: need(result) }, ['a', 'b']);
    assert.equal(verdict.ok, false, result);
    assert.deepEqual(verdict.problems, [`b is ${result}, and only success counts.`]);
  }
});

test('ci-green fails when a job it expects is missing, when one is not on the list, and when nothing is expected', () => {
  assert.match(judge({ a: need('success') }, ['a', 'b']).problems[0], /b is missing/);
  assert.match(judge({ a: need('success'), c: need('success') }, ['a']).problems[0], /c is in needs but not in the list/);
  assert.match(judge({}, []).problems[0], /expected list is empty/);
  assert.equal(judge(null, ['a']).ok, false);
  assert.equal(judge([need('success')], ['a']).ok, false);
});

test('the ci-green command: 0 on a pass, 1 on a failed job or bad JSON, 3 on bad usage, and a summary file is written', () => {
  const summary = path.join(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'green-')), 'summary.md');
  const ok = green({ a: need('success'), b: need('success') }, 'a,b', { GITHUB_STEP_SUMMARY: summary });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^PASS: all 2 jobs succeeded\./);
  assert.match(fs.readFileSync(summary, 'utf8'), /\*\*PASS\*\*/);
  const bad = green({ a: need('success'), b: need('skipped') }, 'a,b', { GITHUB_ACTIONS: 'true' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /::error title=ci-green::b is skipped/);
  assert.equal(spawnSync(process.execPath, [GREEN, '--expect', 'a'], { encoding: 'utf8', env: { ...process.env, NEEDS: 'nope' } }).status, 1);
  assert.equal(spawnSync(process.execPath, [GREEN], { encoding: 'utf8' }).status, 3);
  fs.rmSync(path.dirname(summary), { recursive: true, force: true });
});

test('ci-green waits for exactly the jobs that ci.yml has, so the two lists cannot drift', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const jobs = [...ci.slice(ci.indexOf('\njobs:')).matchAll(/^ {2}([\w-]+):\s*$/gm)].map((hit) => hit[1]).filter((job) => job !== 'ci-green');
  assert.deepEqual(jobs.sort(), ['coderabbit', 'scorecard', 'skill-lint', 'test']);
  assert.match(ci, new RegExp(`--expect ${['test', 'skill-lint', 'scorecard', 'coderabbit'].join(',')}`));
});

// ---- publish-badges ----

const sh = (cwd, ...args) => { const run = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(run.status, 0, run.stderr); return run.stdout.trim(); };
function rig() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'badges-'));
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  const files = path.join(root, 'files');
  fs.mkdirSync(files);
  sh(root, 'init', '-q', '--bare', remote);
  sh(root, 'init', '-q', work);
  sh(work, 'remote', 'add', 'origin', remote);
  const write = (message) => { for (const name of ['ath', 'socket', 'snyk']) fs.writeFileSync(path.join(files, `${name}.json`), `${JSON.stringify({ schemaVersion: 1, label: name, message, color: 'blue' })}\n`); };
  return { root, remote, work, files, write, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('publish-badges creates the badges branch with only the badge files, and pushes again only when a file changed', () => {
  const r = rig();
  try {
    r.write('pending');
    const first = publish(r.files, { cwd: r.work });
    assert.deepEqual([first.pushed, first.reason], [true, 'created']);
    assert.deepEqual(sh(r.remote, 'ls-tree', '--name-only', 'badges').split('\n'), ['ath.json', 'snyk.json', 'socket.json']);
    assert.equal(sh(r.remote, 'rev-list', '--count', 'badges'), '1');
    const same = publish(r.files, { cwd: r.work });
    assert.deepEqual([same.pushed, same.reason], [false, 'the badge files did not change']);
    assert.equal(sh(r.remote, 'rev-list', '--count', 'badges'), '1', 'an unchanged status makes no commit');
    r.write('Pass');
    const next = publish(r.files, { cwd: r.work });
    assert.deepEqual([next.pushed, next.reason], [true, 'updated']);
    assert.equal(sh(r.remote, 'rev-list', '--count', 'badges'), '2');
    assert.equal(JSON.parse(sh(r.remote, 'show', 'badges:ath.json')).message, 'Pass');
    assert.equal(sh(r.work, 'branch', '--list').length, 0, 'the working repository gets no branch of its own');
  } finally {
    r.cleanup();
  }
});

test('publish-badges refuses a folder without badge files and a file that is not a shields.io endpoint, and changes nothing with --dry-run', () => {
  const r = rig();
  try {
    assert.throws(() => publish(r.files, { cwd: r.work }), /holds no badge files/);
    fs.writeFileSync(path.join(r.files, 'ath.json'), '{"label":"x"}');
    assert.throws(() => publish(r.files, { cwd: r.work }), /is not a shields\.io endpoint badge/);
    r.write('pending');
    const dry = publish(r.files, { cwd: r.work, dryRun: true });
    assert.deepEqual([dry.pushed, dry.reason], [false, 'dry run']);
    assert.equal(spawnSync('git', ['ls-remote', '--heads', r.remote, 'badges'], { encoding: 'utf8' }).stdout.trim(), '', 'nothing was pushed');
    assert.equal(spawnSync(process.execPath, [PUBLISH], { encoding: 'utf8' }).status, 3);
    assert.equal(spawnSync(process.execPath, [PUBLISH, r.files, '--bogus'], { encoding: 'utf8' }).status, 3);
  } finally {
    r.cleanup();
  }
});

test('text from outside cannot start a workflow command or fake a line: plain() removes line breaks and control characters', async () => {
  const { plain } = await import('../scripts/plain.mjs');
  assert.equal(plain('a\n::error::x\r\nb'), 'a ::error::x b');
  assert.equal(plain('x\u0000y\u001b[31mz\ttab'), 'x y [31mz tab');
  assert.equal(plain(42), '42');
  for (const file of ['scorecard-gate', 'audit-status', 'coderabbit-gate']) {
    const source = fs.readFileSync(path.join(ROOT, 'scripts', `${file}.mjs`), 'utf8');
    assert.match(source, /import \{ plain(?:, wantsHelp)? \} from '\.\/plain\.mjs'/, `${file} prints text from outside and has to clean it`);
    for (const [, value] of source.matchAll(/::(?:error|warning|notice)[^`]*::\$\{([^}]+)\}/g)) {
      assert.ok(value.startsWith('plain(') || value === 'result.problems.length - shown.length', `${file} prints a workflow command with ${value}, which was not cleaned`);
    }
  }
});

test('the scripts start git and tar through lib/proc.mjs, as the rest of the repository does, and not by a bare spawnSync', () => {
  for (const file of ['scorecard-gate', 'audit-status', 'publish-badges']) {
    const source = fs.readFileSync(path.join(ROOT, 'scripts', `${file}.mjs`), 'utf8');
    assert.match(source, /from '\.\.\/lib\/proc\.mjs'/, file);
    assert.doesNotMatch(source, /\bspawnSync\(/, `${file} starts a program by itself`);
  }
});

test('the gate property checks in verify/gates.check.mjs hold, and a planted defect makes one of them fail', () => {
  const run = (cwd) => spawnSync(process.execPath, [path.join(cwd, 'verify', 'gates.check.mjs')], { cwd, encoding: 'utf8' });
  const clean = run(ROOT);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /holds ci-green-all-jobs-or-nothing: 256 cases/);
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-red-'));
  try {
    for (const dir of ['scripts', 'lib', 'verify']) fs.cpSync(path.join(ROOT, dir), path.join(copy, dir), { recursive: true });
    const file = path.join(copy, 'scripts', 'ci-green.mjs');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace("if (result !== 'success')", "if (result !== 'success' && result !== 'skipped')"));
    const red = run(copy);
    assert.equal(red.status, 1, red.stdout);
    assert.match(red.stdout, /^FAIL ci-green-all-jobs-or-nothing/m);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test('every gate script answers --help and -h with its usage and exit 0, and writes nothing to stderr', () => {
  for (const name of ['skill-lint', 'scorecard-gate', 'audit-status', 'coderabbit-gate', 'ci-green', 'publish-badges', 'trust', 'trust-badges']) {
    for (const flag of ['--help', '-h']) {
      const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', `${name}.mjs`), flag], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: '', NEEDS: '' } });
      assert.equal(run.status, 0, `${name} ${flag}`);
      assert.match(run.stdout, /^Usage: /, `${name} ${flag} starts with Usage:`);
      assert.match(run.stdout, /Exit 0|no flag/, `${name} says what its exit codes mean`);
      assert.equal(run.stderr, '', `${name} ${flag}`);
    }
  }
  assert.equal(wantsHelp(['--sha', 'abc', '--help']), true);
  assert.equal(wantsHelp(['--sha', 'help']), false);
});
