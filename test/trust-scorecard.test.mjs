import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fetchPublished, judge, parseArgs, policyProblems } from '../scripts/scorecard-gate.mjs';
import { ROOT } from './helpers.mjs';

const SCRIPT = path.join(ROOT, 'scripts', 'scorecard-gate.mjs');
const fixture = (name) => path.join(ROOT, 'test', 'fixtures', 'trust', name);
const json = (name) => JSON.parse(fs.readFileSync(fixture(name), 'utf8'));
const POLICY = JSON.parse(fs.readFileSync(path.join(ROOT, '.github', 'scorecard-policy.json'), 'utf8'));
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: ROOT });

const result = (score, checks) => ({ score, checks: Object.entries(checks).map(([name, value]) => ({ name, score: value })) });

test('a result that meets every floor passes, and the recorded runs of this repository meet theirs', () => {
  assert.equal(judge(result(9, { A: 10, B: 8 }), { minOverall: 8, checks: { A: 10, B: 8 } }).ok, true);
  assert.equal(judge(json('scorecard-remote.json'), POLICY.remote).ok, true);
  assert.equal(judge(json('scorecard-local.json'), POLICY.local).ok, true);
});

test('a score below its floor, an overall score below its floor and a floored check that is missing each fail', () => {
  const floors = { minOverall: 8, checks: { A: 10, B: 8 } };
  assert.deepEqual(judge(result(9, { A: 9, B: 8 }), floors).problems, ['A scores 9, below the floor 10.']);
  assert.deepEqual(judge(result(7.9, { A: 10, B: 8 }), floors).problems, ['The overall score is 7.9, below the floor 8.']);
  assert.deepEqual(judge(result(9, { A: 10 }), floors).problems, ['B is not in the result, and its floor is 8.']);
});

test('unknown is never a pass: -1 on a floored check, no overall score and no checks at all fail', () => {
  const floors = { minOverall: 0, checks: { A: 0 } };
  assert.match(judge(result(9, { A: -1 }), floors).problems[0], /A could not be scored \(-1\)/);
  assert.match(judge({ checks: [{ name: 'A', score: 10 }] }, floors).problems[0], /no overall score/);
  assert.equal(judge({}, floors).ok, false);
  assert.equal(judge(null, floors).ok, false);
  assert.match(judge(result(9, { A: 'ten' }), floors).problems[0], /A is not in the result/);
  assert.equal(judge(result(9, { A: 10 }), { minOverall: 8, checks: {} }).ok, true, 'a policy without checks judges only the overall score, which policyProblems refuses');
});

test('a check that scores above its floor is a notice that the floor can rise, not a problem', () => {
  const verdict = judge(result(9, { A: 10 }), { minOverall: 8, checks: { A: 7 } });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.notices, ['A scores 10 and its floor is 7. The floor can rise.']);
});

test('the policy is checked before it judges, so a typo cannot make the gate judge nothing', () => {
  assert.deepEqual(policyProblems(POLICY, 'local'), []);
  assert.deepEqual(policyProblems(POLICY, 'remote'), []);
  assert.match(policyProblems({}, 'local')[0], /no "local" section/);
  assert.match(policyProblems({ local: { minOverall: 11, checks: { A: 1 } } }, 'local')[0], /minOverall/);
  assert.match(policyProblems({ local: { minOverall: 5, checks: {} } }, 'local')[0], /names no check/);
  assert.match(policyProblems({ local: { minOverall: 5, checks: { A: '10' } } }, 'local')[0], /local\.checks\.A/);
});

test('the real policy keeps the floors the plan promised: ten remote checks at 10, and local mode names only what it can score', () => {
  const remote = Object.entries(POLICY.remote.checks);
  assert.equal(remote.length, 10);
  assert.ok(remote.every(([, floor]) => floor === 10));
  const local = new Set(json('scorecard-local.json').checks.map((check) => check.name));
  for (const name of Object.keys(POLICY.local.checks)) assert.ok(local.has(name), `${name} is scored in local mode, so a floor on it can be judged`);
  assert.equal(Object.keys(POLICY.local.checks).includes('SAST'), false, 'local mode cannot see a SAST tool, so SAST has no local floor');
});

test('a result judged against the other mode fails, so the two sets cannot be swapped', () => {
  assert.equal(judge(json('scorecard-remote.json'), POLICY.local).ok, false);
  assert.equal(judge(json('scorecard-local.json'), POLICY.remote).ok, false);
});

test('the published result is read from api.scorecard.dev, a 404 is "nothing yet" and any other failure throws', async () => {
  let seen;
  const reply = (status, body) => async (url) => { seen = url; return { status, ok: status === 200, json: async () => body }; };
  assert.deepEqual(await fetchPublished('o/r', { fetchImpl: reply(200, { score: 9 }) }), { score: 9 });
  assert.equal(seen, 'https://api.scorecard.dev/projects/github.com/o/r');
  assert.equal(await fetchPublished('o/r', { fetchImpl: reply(404, null) }), null);
  await assert.rejects(fetchPublished('o/r', { fetchImpl: reply(503, null) }), /answered 503/);
});

test('the command: exit 0 on a pass, 1 on a miss, 2 on an unreadable file, 3 on bad flags or policy', () => {
  assert.equal(run('--mode', 'local', '--file', fixture('scorecard-local.json')).status, 0);
  const miss = run('--mode', 'local', '--file', fixture('scorecard-remote.json'));
  assert.equal(miss.status, 1);
  assert.match(miss.stdout, /^FAIL: 1 Scorecard floor missed in the local result\./);
  assert.equal(run('--mode', 'remote', '--file', fixture('missing.json')).status, 2);
  assert.equal(run('--mode', 'sideways').status, 3);
  assert.equal(run('--mode', 'local', '--polcy', 'x').status, 3);
  assert.throws(() => parseArgs(['--mode', 'local', '--file']), /--file needs a value/);
  const bad = path.join(path.dirname(fixture('x')), 'bad-policy.tmp.json');
  fs.writeFileSync(bad, JSON.stringify({ repo: 'o/r', local: { minOverall: 5, checks: {} } }));
  try {
    const refused = run('--mode', 'local', '--file', fixture('scorecard-local.json'), '--policy', bad);
    assert.equal(refused.status, 3);
    assert.match(refused.stderr, /names no check/);
  } finally {
    fs.rmSync(bad, { force: true });
  }
});

test('a floored check listed twice is a problem, because a later passing entry must not hide an earlier failing one', () => {
  const floors = { minOverall: 8, checks: { A: 10 } };
  assert.equal(judge({ score: 9, checks: [{ name: 'A', score: 10 }] }, floors).ok, true);
  for (const checks of [[{ name: 'A', score: 0 }, { name: 'A', score: 10 }], [{ name: 'A', score: 10 }, { name: 'A', score: 0 }], [{ name: 'A', score: 10 }, { name: 'A', score: 10 }]]) {
    const verdict = judge({ score: 9, checks }, floors);
    assert.equal(verdict.ok, false);
    assert.match(verdict.problems[0], /A is in the result 2 times, so which score counts is unknown/);
  }
});

test('with no scorecard command the gate says what to install, and exits 2 so that npm run trust shows it as not confirmed', () => {
  const out = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scorecard-gate.mjs'), '--mode', 'local'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, SCORECARD_BIN: path.join(os.tmpdir(), 'no-such-scorecard') } });
  assert.equal(out.status, 2);
  assert.match(out.stderr, /^no-such-scorecard is not installed\. Get it from github\.com\/ossf\/scorecard\/releases, or set SCORECARD_BIN\.\n$/);
});
