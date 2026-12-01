import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { badgeOf, badgeStatus, evaluate, fetchAudits, headlineOf, listSkills, parseArgs, statusOf, tableOf, verdictOf, verdictOfEntry } from '../scripts/audit-status.mjs';
import { ROOT } from './helpers.mjs';

const SCRIPT = path.join(ROOT, 'scripts', 'audit-status.mjs');
const fixture = (name) => path.join(ROOT, 'test', 'fixtures', 'trust', name);
const json = (name) => JSON.parse(fs.readFileSync(fixture(name), 'utf8'));
const POLICY = JSON.parse(fs.readFileSync(path.join(ROOT, '.github', 'skills-audit-policy.json'), 'utf8'));

const T0 = Date.parse('2026-11-01T00:00:00Z');
const FRESH = '2026-11-30T10:00:00Z';
const NOW = Date.parse('2026-12-01T00:00:00Z');
const entry = (risk, extra = {}) => ({ risk, analyzedAt: FRESH, ...extra });
const skills = (list) => list.map((slug) => ({ slug, changedAt: T0 }));
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: ROOT });

test('skills.sh risks map the way the site shows them, and anything else is unknown', () => {
  assert.deepEqual(['safe', 'low', 'medium', 'high', 'critical'].map(verdictOf), ['pass', 'pass', 'warn', 'fail', 'fail']);
  assert.equal(verdictOf(' Safe '), 'pass');
  for (const odd of [undefined, null, {}, [], 7, '', 'fine', 'unknown']) assert.equal(verdictOf(odd), 'unknown', String(odd));
});

test('Socket is judged by its alert count, because the page for one MEDIUM alert says Warn while the entry says critical', () => {
  assert.equal(verdictOfEntry('socket', entry('safe', { alerts: 0 })), 'pass');
  assert.equal(verdictOfEntry('socket', entry('critical', { alerts: 1 })), 'warn');
  for (const bad of [entry('safe'), entry('safe', { alerts: -1 }), entry('safe', { alerts: '0' }), entry('safe', { alerts: 0.5 }), entry('critical', { alerts: 0 })]) assert.equal(verdictOfEntry('socket', bad), 'unknown');
  assert.equal(verdictOfEntry('snyk', entry('critical')), 'fail');
});

test('an entry that cannot be read is unknown, and an audit older than the skill is pending and never pass', () => {
  for (const bad of [undefined, null, { risk: 'safe' }, { risk: 'safe', analyzedAt: 12345 }, { risk: 'safe', analyzedAt: 'soon' }, { risk: {}, analyzedAt: FRESH }]) assert.equal(statusOf(bad, T0).status, 'unknown');
  assert.equal(statusOf(entry('safe'), T0).status, 'pass');
  assert.equal(statusOf(entry('safe'), Date.parse(FRESH) + 1).status, 'pending');
  assert.equal(statusOf(entry('safe'), null).status, 'pending');
  assert.equal(statusOf(entry('safe'), undefined).status, 'pending');
  assert.equal(statusOf(entry('critical'), Date.parse(FRESH) + 1).verdict, 'fail', 'the old verdict stays visible');
});

test('a required audit must pass: warn, fail and unknown are each a problem', () => {
  const policy = { required: { a: ['ath', 'socket', 'snyk'] }, ceiling: {} };
  const audits = { a: { ath: entry('medium'), socket: entry('safe', { alerts: 0 }), snyk: entry('critical') } };
  const result = evaluate({ audits, skills: skills(['a']), policy, now: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 2);
  assert.match(result.problems.join('\n'), /a \/ Gen Agent Trust Hub is required to pass and is warn \(risk medium\)/);
  assert.match(result.problems.join('\n'), /a \/ Snyk is required to pass and is fail/);
  const missing = evaluate({ audits: {}, skills: skills(['a']), policy, now: NOW });
  assert.equal(missing.problems.length, 3);
  assert.match(missing.problems[0], /is unknown \(no usable audit\)/);
});

test('a skill that is not required is held to its recorded ceiling, and a missing ceiling is a problem', () => {
  const audits = { b: { ath: entry('safe'), socket: entry('safe', { alerts: 2 }), snyk: entry('critical') } };
  const policy = { required: {}, ceiling: { b: { ath: 'pass', socket: 'warn', snyk: 'warn' } } };
  const result = evaluate({ audits, skills: skills(['b']), policy, now: NOW });
  assert.deepEqual(result.problems, ['b / Snyk is fail, worse than its ceiling warn.']);
  const none = evaluate({ audits, skills: skills(['c']), policy, now: NOW });
  assert.equal(none.problems.length, 3);
  assert.match(none.problems[0], /has no ceiling in the policy/);
  const wrong = evaluate({ audits, skills: skills(['b']), policy: { ceiling: { b: { ath: 'great', socket: 'warn', snyk: 'fail' } } }, now: NOW });
  assert.match(wrong.problems.join('\n'), /the ceiling "great"/);
  const better = evaluate({ audits: { b: { ath: entry('safe'), socket: entry('safe', { alerts: 0 }), snyk: entry('safe') } }, skills: skills(['b']), policy, now: NOW });
  assert.equal(better.ok, true);
  assert.match(better.notices.join('\n'), /The ceiling can drop/);
});

test('pending is a warning for 7 days and then a problem, and the notices are one line per skill', () => {
  const policy = { maxPendingDays: 7, required: {}, ceiling: { a: { ath: 'pass', socket: 'pass', snyk: 'pass' } } };
  const audits = { a: { ath: entry('safe'), socket: entry('safe', { alerts: 0 }), snyk: entry('safe') } };
  const late = [{ slug: 'a', changedAt: Date.parse(FRESH) + 1000 }];
  const soon = evaluate({ audits, skills: late, policy, now: Date.parse(FRESH) + 3 * 86_400_000 });
  assert.equal(soon.ok, true);
  assert.equal(soon.notices.length, 1);
  assert.match(soon.notices[0], /a is pending: the skill changed after this audit ran\. Audits: Gen Agent Trust Hub \(pass when it ran\), Socket/);
  const old = evaluate({ audits, skills: late, policy, now: Date.parse(FRESH) + 9 * 86_400_000 });
  assert.equal(old.ok, false);
  assert.match(old.problems[0], /has been pending for 8 days/);
});

test('the headline says PASS only when every required audit passes, and NOT VERIFIED while any is pending', () => {
  const policy = { required: { a: ['ath', 'socket', 'snyk'] }, ceiling: {} };
  const good = { a: { ath: entry('safe'), socket: entry('safe', { alerts: 0 }), snyk: entry('safe') } };
  assert.match(headlineOf(evaluate({ audits: good, skills: skills(['a']), policy, now: NOW })), /^PASS: all 3 required audits pass/);
  assert.match(headlineOf(evaluate({ audits: good, skills: [{ slug: 'a', changedAt: Date.parse(FRESH) + 1 }], policy, now: NOW })), /^NOT VERIFIED: 3 of 3 required audits wait for skills\.sh.*skills\.sh scans again by itself and the audit-status workflow reads the result each day\. After 7 days this turns into a failure\.$/);
  assert.match(headlineOf(evaluate({ audits: good, skills: [{ slug: 'a', changedAt: Date.parse(FRESH) + 1 }], policy: { ...policy, maxPendingDays: 1 }, now: NOW })), /After 1 day this turns into a failure\.$/);
  assert.match(headlineOf(evaluate({ audits: { a: { ...good.a, snyk: entry('critical') } }, skills: skills(['a']), policy, now: NOW })), /^FAIL: 1 problem\. First: a \/ Snyk/);
  assert.match(headlineOf(evaluate({ audits: good, skills: skills(['a']), policy: { required: {}, ceiling: { a: { ath: 'pass', socket: 'pass', snyk: 'pass' } } }, now: NOW })), /^OK: the policy requires no audit/);
});

test('a badge shows the worst status over the skills the policy requires, as shields.io endpoint JSON', () => {
  const rows = [
    { skill: '100x', partner: 'ath', status: 'pass' }, { skill: '100x', partner: 'socket', status: 'pending' },
    { skill: 'other', partner: 'ath', status: 'fail' }, { skill: 'other', partner: 'socket', status: 'pass' },
  ];
  const policy = { required: { '100x': ['ath', 'socket'] } };
  assert.equal(badgeStatus(rows, 'ath', policy), 'pass', 'a skill the policy does not require does not colour the badge');
  assert.equal(badgeStatus(rows, 'socket', policy), 'pending');
  assert.equal(badgeStatus(rows, 'snyk', policy), 'unknown');
  assert.equal(badgeStatus(rows, 'ath', { required: {} }), 'fail', 'with nothing required it is the worst of all');
  assert.deepEqual(badgeOf('snyk', 'warn'), { schemaVersion: 1, label: 'Snyk', message: 'Warn', color: 'yellow', cacheSeconds: 3600 });
  assert.deepEqual(['pass', 'pending', 'fail', 'unknown'].map((status) => badgeOf('ath', status).color), ['brightgreen', 'blue', 'red', 'lightgrey']);
  assert.equal(badgeOf('ath', 'nonsense').message, 'unknown');
});

test('the flags are strict: an unknown flag, a missing value and a bad time are errors', () => {
  assert.deepEqual(parseArgs(['--fixture', 'f.json', '--now', '2026-12-01']), { fixture: 'f.json', now: '2026-12-01' });
  assert.throws(() => parseArgs(['--polcy', 'x']), /Unknown argument "--polcy"/);
  assert.throws(() => parseArgs(['--fixture']), /--fixture needs a value/);
  assert.throws(() => parseArgs(['--fixture', '--badges']), /--fixture needs a value/);
  assert.throws(() => parseArgs(['--now', 'soon']), /is not a time/);
});

test('the audit request is bounded: a bad status, a huge body and a non-object are each refused, and one retry is made', async () => {
  const reply = (status, body) => async () => ({ ok: status === 200, status, text: async () => body });
  assert.deepEqual(await fetchAudits('o/r', ['a'], { fetchImpl: reply(200, '{"a":{}}'), retries: 0 }), { a: {} });
  await assert.rejects(fetchAudits('o/r', ['a'], { fetchImpl: reply(500, ''), retries: 0 }), /answered 500/);
  await assert.rejects(fetchAudits('o/r', ['a'], { fetchImpl: reply(200, 'x'.repeat(50)), maxBytes: 10, retries: 0 }), /more than 10 bytes/);
  await assert.rejects(fetchAudits('o/r', ['a'], { fetchImpl: reply(200, '[1]'), retries: 0 }), /did not answer a JSON object/);
  await assert.rejects(fetchAudits('o/r', ['a'], { fetchImpl: reply(200, 'not json'), retries: 0 }));
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls === 1) throw new Error('reset'); return { ok: true, status: 200, text: async () => '{"a":1}' }; };
  assert.deepEqual(await fetchAudits('o/r', ['a'], { fetchImpl: flaky, retries: 1 }), { a: 1 });
  assert.equal(calls, 2);
});

test('the policy names every skill in the repository, and its ceilings match the recorded audits', () => {
  const slugs = listSkills();
  for (const slug of slugs) assert.ok(POLICY.required?.[slug] || POLICY.ceiling?.[slug], `${slug} is in the policy`);
  assert.deepEqual(POLICY.required['100x'].sort(), ['ath', 'socket'], 'the flagship must pass Gen Agent Trust Hub and Socket');
  assert.equal(POLICY.ceiling['100x']?.snyk, 'warn', 'the flagship may be no worse than Warn at Snyk, until a rescan says Pass');
  const live = json('audits-live.json');
  for (const [slug, ceilings] of Object.entries(POLICY.ceiling)) for (const [partner, ceiling] of Object.entries(ceilings)) {
    const seen = verdictOfEntry(partner, live[slug][partner]);
    assert.equal(seen, ceiling, `${slug} / ${partner}: the recorded audit says ${seen}, the ceiling says ${ceiling}`);
  }
});

test('the table prints every skill and marks the required ones', () => {
  const result = evaluate({ audits: json('audits-live.json'), skills: skills(listSkills()), policy: POLICY, now: NOW });
  const table = tableOf(result.rows);
  assert.match(table, /^skill +Gen Agent Trust Hub +Socket +Snyk/);
  assert.match(table, /\n100x +Pass\* +Pass\* +Warn +\n/);
  assert.match(table, /\* required to pass$/);
});

test('the command: a bad flag is exit 3, an unreadable fixture is exit 2, and the first line is the headline', () => {
  const bad = run('--polcy', 'x');
  assert.equal(bad.status, 3);
  assert.match(bad.stderr, /Unknown argument "--polcy"/);
  const gone = run('--fixture', fixture('does-not-exist.json'));
  assert.equal(gone.status, 2);
  assert.match(gone.stderr, /The audits could not be read/);
  const out = run('--fixture', fixture('audits-live.json'), '--now', '2026-12-01T00:00:00Z');
  assert.equal(out.status, 0, out.stdout);
  assert.match(out.stdout.split('\n')[0], /^NOT VERIFIED: [12] of 2 required audits/);
  const planted = run('--fixture', fixture('audits-live.json'), '--now', '2027-06-01T00:00:00Z');
  if (planted.stdout.includes('has been pending for')) assert.equal(planted.status, 1, 'a full clone judges a long pending run as a problem');
});

test('the command writes three badge files only when the audits could be read', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'badges-'));
  try {
    const read = run('--fixture', fixture('audits-live.json'), '--badges', path.join(dir, 'ok'), '--now', '2026-12-01T00:00:00Z');
    assert.equal(read.status, 0);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'ok')).sort(), ['ath.json', 'snyk.json', 'socket.json']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'ok', 'ath.json'), 'utf8')).schemaVersion, 1);
    const unread = run('--fixture', fixture('nothing.json'), '--badges', path.join(dir, 'none'));
    assert.equal(unread.status, 2);
    assert.equal(fs.existsSync(path.join(dir, 'none')), false, 'nothing is written when the audits could not be read');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a policy that names something that is not there is a problem, never an OK that judged nothing', () => {
  const good = { risk: 'safe', alerts: 0, analyzedAt: FRESH };
  const audits = { other: { ath: good, socket: good, snyk: good } };
  const skills = [{ slug: 'other', changedAt: Date.parse(FRESH) - 1 }];
  const ceiling = { other: { ath: 'warn', socket: 'warn', snyk: 'warn' } };
  const run = (policy) => evaluate({ audits, skills, policy: { maxPendingDays: 7, ceiling, ...policy }, now: NOW });
  assert.equal(run({ required: { other: ['ath', 'socket', 'snyk'] } }).ok, true);
  const cases = [
    [{ required: { '100x': ['ath'] } }, /100x is required by the policy, but there is no skill of that name/],
    [{ required: { other: 'ath' } }, /requires nothing for other/],
    [{ required: { other: [] } }, /requires nothing for other/],
    [{ required: { other: ['snik'] } }, /requires "snik" for other, which is not one of ath, socket, snyk/],
    [{ required: { other: ['ath'] }, requird: {} }, /key "requird" that nothing reads/],
  ];
  for (const [policy, message] of cases) {
    const result = run(policy);
    assert.equal(result.ok, false, JSON.stringify(policy));
    assert.ok(result.problems.some((line) => message.test(line)), `${JSON.stringify(policy)} gave ${JSON.stringify(result.problems)}`);
    assert.match(headlineOf(result), /^FAIL: /);
  }
});

test('the committed policy still requires the Gen Agent Trust Hub and Socket audits of the skill named 100x, and every key in it is one the script reads', () => {
  assert.deepEqual(Object.keys(POLICY.required), ['100x']);
  assert.deepEqual([...POLICY.required['100x']].sort(), ['ath', 'socket']);
  assert.deepEqual(Object.keys(POLICY).sort(), ['ceiling', 'maxPendingDays', 'required', 'source']);
  assert.ok(fs.existsSync(path.join(ROOT, 'skills', '100x', 'SKILL.md')));
});

test('a skill whose last commit is dated in the future is a problem, because its audits would stay pending and never time out', () => {
  const good = { risk: 'safe', alerts: 0, analyzedAt: FRESH };
  const policy = { maxPendingDays: 7, required: { x: ['ath', 'socket', 'snyk'] }, ceiling: {} };
  const audits = { x: { ath: good, socket: good, snyk: good } };
  const future = NOW + 30 * 24 * 60 * 60 * 1000;
  const result = evaluate({ audits, skills: [{ slug: 'x', changedAt: future }], policy, now: NOW });
  assert.equal(result.ok, false);
  assert.match(result.problems[0], /^x: its last commit is dated \d{4}-\d\d-\d\d, which is in the future/);
  const skew = evaluate({ audits, skills: [{ slug: 'x', changedAt: NOW + 60 * 60 * 1000 }], policy, now: NOW });
  assert.equal(skew.ok, true, 'an hour of clock skew is allowed');
});

test('an answer that is not JSON says which request it came from', async () => {
  const answer = (text) => async () => ({ ok: true, status: 200, text: async () => text });
  await assert.rejects(fetchAudits('o/r', ['a'], { fetchImpl: answer('<html>'), retries: 0 }), /^Error: https:\/\/add-skill\.vercel\.sh\/audit\?source=o%2Fr&skills=a did not answer JSON$/);
  await assert.rejects(fetchAudits('o/r', ['a'], { fetchImpl: answer('[]'), retries: 0 }), /did not answer a JSON object/);
  assert.deepEqual(await fetchAudits('o/r', ['a'], { fetchImpl: answer('{"a":{}}'), retries: 0 }), { a: {} });
});
