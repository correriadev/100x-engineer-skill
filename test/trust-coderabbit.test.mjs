import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { gate, judge, parseArgs } from '../scripts/coderabbit-gate.mjs';
import { ROOT } from './helpers.mjs';

const SCRIPT = path.join(ROOT, 'scripts', 'coderabbit-gate.mjs');
const SHA = 'a'.repeat(40);

const finished = (extra = {}) => ({ id: 2, name: 'CodeRabbit', status: 'completed', conclusion: 'success', app: { slug: 'coderabbitai' }, output: { title: 'Finished' }, ...extra });
const review = (state, login = 'coderabbitai[bot]') => ({ state, user: { login } });

test('a finished CodeRabbit review of the commit passes', () => {
  assert.deepEqual(judge({ checkRuns: [finished()] }), { state: 'passed', reason: 'CodeRabbit finished its review of this commit' });
});

test('no check, a running check and a check that another app made are waiting, never a pass', () => {
  assert.equal(judge({ checkRuns: [] }).state, 'waiting');
  assert.equal(judge({ checkRuns: [{ name: 'test', status: 'completed', conclusion: 'success' }] }).state, 'waiting');
  assert.match(judge({ checkRuns: [finished({ status: 'in_progress', conclusion: null })] }).reason, /is in_progress/);
  const spoof = judge({ checkRuns: [finished({ app: { slug: 'github-actions' } })] });
  assert.equal(spoof.state, 'waiting');
  assert.match(spoof.reason, /did not make it, so it does not count/);
});

test('a failed, cancelled or errored review fails, and so does a success that did not say Finished', () => {
  assert.match(judge({ checkRuns: [finished({ conclusion: 'cancelled', output: { title: 'Review cancelled' } })] }).reason, /ended cancelled \("Review cancelled"\)/);
  assert.equal(judge({ checkRuns: [finished({ conclusion: 'neutral' })] }).state, 'failed');
  assert.equal(judge({ checkRuns: [finished({ conclusion: 'failure' })] }).state, 'failed');
  const skipped = judge({ checkRuns: [finished({ output: { title: 'Review skipped' } })] });
  assert.equal(skipped.state, 'failed');
  assert.match(skipped.reason, /A skipped or rate-limited review is not a pass/);
  assert.equal(judge({ checkRuns: [finished({ output: {} })] }).state, 'failed');
});

test('the newest CodeRabbit check of the commit is the one that counts', () => {
  const older = finished({ id: 1, conclusion: 'cancelled', output: { title: 'Review cancelled' } });
  assert.equal(judge({ checkRuns: [older, finished({ id: 2 })] }).state, 'passed');
  assert.equal(judge({ checkRuns: [finished({ id: 1 }), finished({ id: 2, status: 'in_progress', conclusion: null })] }).state, 'waiting');
});

test('an open "changes requested" review by the bot fails until it approves or is dismissed, and a comment does not clear it', () => {
  const runs = [finished()];
  assert.equal(judge({ checkRuns: runs, reviews: [review('COMMENTED')] }).state, 'passed');
  assert.equal(judge({ checkRuns: runs, reviews: [review('CHANGES_REQUESTED')] }).state, 'failed');
  assert.equal(judge({ checkRuns: runs, reviews: [review('CHANGES_REQUESTED'), review('COMMENTED')] }).state, 'failed');
  assert.equal(judge({ checkRuns: runs, reviews: [review('CHANGES_REQUESTED'), review('APPROVED')] }).state, 'passed');
  assert.equal(judge({ checkRuns: runs, reviews: [review('CHANGES_REQUESTED'), review('DISMISSED')] }).state, 'passed');
  assert.equal(judge({ checkRuns: runs, reviews: [review('CHANGES_REQUESTED', 'someone-else')] }).state, 'passed', 'a person asking for changes is for branch protection, not for this gate');
});

function rig(replies) {
  const clock = { at: 0, slept: 0 };
  const urls = [];
  let call = 0;
  return {
    clock, urls,
    options: {
      repo: 'o/r', sha: SHA, pr: '7', token: 't', intervalMs: 1000, timeoutMs: 5000,
      now: () => clock.at,
      sleep: async (ms) => { clock.at += ms; clock.slept += 1; },
      fetchImpl: async (url) => {
        urls.push(url);
        const reply = replies[Math.min(call, replies.length - 1)];
        if (url.includes('/check-runs')) call += 1;
        if (reply instanceof Error) throw reply;
        if (typeof reply === 'number') return { ok: false, status: reply, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => (url.includes('/reviews') ? reply.reviews ?? [] : { check_runs: reply.runs }) };
      },
    },
  };
}

test('the gate waits through "no check yet" and "running", and passes when CodeRabbit finishes', async () => {
  const r = rig([{ runs: [] }, { runs: [finished({ status: 'in_progress', conclusion: null })] }, { runs: [finished()] }]);
  assert.equal((await gate(r.options)).state, 'passed');
  assert.equal(r.clock.slept, 2);
  assert.ok(r.urls[0].endsWith(`/repos/o/r/commits/${SHA}/check-runs?per_page=100&page=1`));
  assert.ok(r.urls.some((url) => url.endsWith('/repos/o/r/pulls/7/reviews?per_page=100&page=1')));
});

test('the gate fails on a timeout when CodeRabbit never shows up, says what it was waiting for, and prints a line for every poll', async () => {
  const r = rig([{ runs: [] }]);
  const lines = [];
  const verdict = await gate({ ...r.options, log: (line) => lines.push(line) });
  assert.equal(lines.length, 5, 'one line each time it waits');
  assert.ok(lines.every((line) => line === 'waiting: no CodeRabbit check on this commit yet'));
  assert.equal(verdict.state, 'failed');
  assert.match(verdict.reason, /timed out waiting: no CodeRabbit check on this commit yet/);
  assert.ok(r.clock.at <= 5000, 'it stops before the deadline');
});

test('the gate fails at once on a failed review, and reports an unreadable GitHub as that, not as a pass', async () => {
  const bad = rig([{ runs: [finished({ conclusion: 'failure' })] }]);
  assert.equal((await gate(bad.options)).state, 'failed');
  assert.equal(bad.clock.slept, 0);
  const down = rig([503]);
  const verdict = await gate(down.options);
  assert.equal(verdict.state, 'failed');
  assert.match(verdict.reason, /GitHub could not be read: .*answered 503/);
  const flaky = rig([new Error('reset'), { runs: [finished()] }]);
  assert.equal((await gate(flaky.options)).state, 'passed', 'one failed read does not end the wait');
});

test('the command line: a push is skipped in words, a pull request needs a repo and a full sha, and flags are strict', () => {
  const push = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '' } });
  assert.equal(push.status, 0);
  assert.match(push.stdout, /^SKIPPED: CodeRabbit reviews pull requests, and this run is a "push", so there is nothing to wait for\. This is not a pass\./);
  assert.throws(() => parseArgs(['--sha', 'abc'], { GITHUB_REPOSITORY: 'o/r' }), /40-character/);
  assert.throws(() => parseArgs(['--sha', SHA], {}), /--repo must be owner\/name/);
  assert.throws(() => parseArgs(['--shaa', SHA], { GITHUB_REPOSITORY: 'o/r' }), /Unknown argument/);
  assert.throws(() => parseArgs(['--sha'], { GITHUB_REPOSITORY: 'o/r' }), /needs a value/);
  assert.throws(() => parseArgs(['--sha', SHA, '--timeout', 'soon'], { GITHUB_REPOSITORY: 'o/r' }), /number of seconds/);
  assert.deepEqual(parseArgs(['--sha', SHA, '--pr', '7', '--timeout', '30', '--interval', '2'], { GITHUB_REPOSITORY: 'o/r' }), { repo: 'o/r', event: 'pull_request', draft: false, sha: SHA, pr: '7', timeoutMs: 30000, intervalMs: 2000 });
  const noToken = spawnSync(process.execPath, [SCRIPT, '--repo', 'o/r', '--sha', SHA], { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: '', GITHUB_EVENT_NAME: 'pull_request' } });
  assert.equal(noToken.status, 3);
  assert.match(noToken.stderr, /GITHUB_TOKEN is not set/);
});

// ---- .coderabbit.yaml ----

// Reads the small subset of YAML that .coderabbit.yaml uses: nested maps in two-space steps, scalars, and flow lists written as JSON.
function readYaml(text) {
  const root = {};
  const stack = [{ indent: -1, node: root }];
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const hit = /^([\w-]+):\s*(.*)$/.exec(raw.trim());
    assert.ok(hit, `not a key line: ${raw}`);
    while (stack.at(-1).indent >= indent) stack.pop();
    const [, key, rest] = hit;
    if (rest === '') { const child = {}; stack.at(-1).node[key] = child; stack.push({ indent, node: child }); }
    else stack.at(-1).node[key] = /^(true|false|\d+|\[.*\])$/.test(rest) ? JSON.parse(rest) : rest.replace(/^["']|["']$/g, '');
  }
  return root;
}

const flat = (node, prefix = '') => Object.entries(node).flatMap(([key, value]) => (value && typeof value === 'object' && !Array.isArray(value) ? [[`${prefix}${key}`, value], ...flat(value, `${prefix}${key}.`)] : [[`${prefix}${key}`, value]]));
const config = readYaml(fs.readFileSync(path.join(ROOT, '.coderabbit.yaml'), 'utf8'));
const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'trust', 'coderabbit-schema-keys.json'), 'utf8')).keys;

test('every key in .coderabbit.yaml is in the CodeRabbit schema, with the right type, because CodeRabbit ignores a key it does not know', () => {
  for (const [keyPath, value] of flat(config)) {
    const spec = schema[keyPath];
    assert.ok(spec, `${keyPath} is not in schema.v2.json`);
    const type = Array.isArray(value) ? 'array' : value && typeof value === 'object' ? 'object' : Number.isInteger(value) ? 'integer' : typeof value;
    assert.equal(type, spec.type, `${keyPath} is a ${type} here and a ${spec.type} in the schema`);
    if (spec.enum) assert.ok(spec.enum.includes(value), `${keyPath}: ${value} is not one of ${spec.enum.slice(0, 5).join(', ')}`);
  }
});

test('the settings the gate relies on are set: errors fail the check, reviews never pause, and they run on the pull requests', () => {
  assert.equal(config.reviews.fail_commit_status, true, 'an error is a failed check, not a neutral one');
  assert.equal(config.reviews.auto_review.auto_pause_after_reviewed_commits, 0, 'the default pauses after 5 reviewed commits, and a paused pull request gets no check');
  assert.equal(config.reviews.auto_review.enabled, true);
  assert.equal(config.reviews.auto_review.drafts, false);
  assert.equal(config.reviews.auto_approvals, undefined, 'CodeRabbit does not approve its own review, which would make the pass cheaper than the review');
  assert.equal(config.reviews.request_changes_workflow, undefined);
});

test('a key CodeRabbit does not know, or a wrong type, would be caught by the schema check', () => {
  const planted = readYaml('reviews:\n  fail_comit_status: true\n  poem: "yes"\n');
  const problems = flat(planted).filter(([keyPath, value]) => !schema[keyPath] || (schema[keyPath].type === 'boolean' && typeof value !== 'boolean'));
  assert.deepEqual(problems.map(([keyPath]) => keyPath), ['reviews.fail_comit_status', 'reviews.poem']);
});

test('the gate reads every page of reviews, so a changes-requested review after the first hundred still fails it', async () => {
  const review = (state) => ({ user: { login: 'coderabbitai[bot]' }, state });
  const reviews = Array.from({ length: 250 }, (_, at) => review(at === 249 ? 'CHANGES_REQUESTED' : 'COMMENTED'));
  const run = { id: 1, name: 'CodeRabbit', app: { slug: 'coderabbitai' }, status: 'completed', conclusion: 'success', output: { title: 'Finished' } };
  const pages = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    const page = Number(parsed.searchParams.get('page'));
    pages.push(`${parsed.pathname.split('/').pop()}:${page}`);
    const body = parsed.pathname.endsWith('/check-runs') ? { check_runs: page === 1 ? [run] : [] } : reviews.slice((page - 1) * 100, page * 100);
    return { ok: true, status: 200, json: async () => body };
  };
  const verdict = await gate({ repo: 'o/r', sha: 'abc', pr: '1', token: 't', fetchImpl, sleep: async () => {}, timeoutMs: 0, intervalMs: 1 });
  assert.equal(verdict.state, 'failed');
  assert.match(verdict.reason, /changes requested/);
  assert.deepEqual(pages, ['check-runs:1', 'reviews:1', 'reviews:2', 'reviews:3']);
});

test('a list that never ends is unreadable, which fails the gate and never passes it', async () => {
  const fetchImpl = async (url) => {
    const body = new URL(url).pathname.endsWith('/check-runs') ? { check_runs: Array.from({ length: 100 }, (_, id) => ({ id, name: 'x' })) } : [];
    return { ok: true, status: 200, json: async () => body };
  };
  const verdict = await gate({ repo: 'o/r', sha: 'abc', pr: '', token: 't', fetchImpl, sleep: async () => {}, timeoutMs: 0, intervalMs: 1 });
  assert.equal(verdict.state, 'failed');
  assert.match(verdict.reason, /more than 2000 entries/);
});

test('a draft pull request is skipped with a notice that says it is not a pass, and the config agrees that drafts are not reviewed', () => {
  const run = (env, extra = []) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'coderabbit-gate.mjs'), '--sha', 'a'.repeat(40), '--repo', 'o/r', '--pr', '5', ...extra], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: '', GITHUB_EVENT_NAME: 'pull_request', ...env } });
  const draft = run({ PR_DRAFT: 'true' });
  assert.equal(draft.status, 0);
  assert.match(draft.stdout, /^SKIPPED: this pull request is a draft, and \.coderabbit\.yaml does not review drafts.*This is not a pass\./);
  assert.equal(run({ PR_DRAFT: 'true' }, ['--draft', 'false']).status, 3, 'with no token a pull request that is not a draft goes on to read GitHub');
  assert.equal(run({ PR_DRAFT: 'maybe' }).status, 3);
  assert.match(fs.readFileSync(path.join(ROOT, '.coderabbit.yaml'), 'utf8'), /^\s+drafts: false$/m);
  assert.equal(parseArgs(['--sha', 'b'.repeat(40), '--repo', 'o/r', '--draft', 'true'], {}).draft, true);
  assert.equal(parseArgs(['--sha', 'b'.repeat(40), '--repo', 'o/r'], {}).draft, false);
});

test('a commit that GitHub does not know is said to be unpushed, not blamed on GitHub being unreadable', async () => {
  const fetchImpl = async () => ({ ok: false, status: 422, json: async () => ({}) });
  const verdict = await gate({ repo: 'o/r', sha: '604a22f775f6ef248d3af5a9f7d6b38dccfdd089', pr: '1', token: 't', fetchImpl, sleep: async () => {}, timeoutMs: 0, intervalMs: 1 });
  assert.equal(verdict.state, 'failed');
  assert.match(verdict.reason, /commit 604a22f is not on GitHub \(it answered 422\)\. Has it been pushed\?/);
  const other = await gate({ repo: 'o/r', sha: 'abc', pr: '1', token: 't', fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }), sleep: async () => {}, timeoutMs: 0, intervalMs: 1 });
  assert.match(other.reason, /answered 503/);
});
