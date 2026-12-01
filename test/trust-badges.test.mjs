import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ANCHOR, BADGES, COPIES, SLUG, holds, withBadges } from '../scripts/trust-badges.mjs';
import { ROOT } from './helpers.mjs';

const CI = `${ANCHOR}https://github.com/${SLUG}/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/${SLUG}/actions/workflows/ci.yml)`;
const PAGE = ['# title', '', CI, '[![release](x.svg)](y)', '', 'text'].join('\n');

test('the README and each of its 19 translations carry the trust badges, in order, right under the ci badge', () => {
  assert.ok(COPIES.length >= 20, 'the README and the 19 translations');
  for (const file of COPIES) {
    const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
    const at = lines.findIndex((line) => line.startsWith(ANCHOR));
    assert.ok(at >= 0, `${file} has the ci badge`);
    assert.deepEqual(lines.slice(at + 1, at + 1 + BADGES.length), BADGES.map((badge) => badge.markdown), `${file} lacks the trust badges. Run node scripts/trust-badges.mjs`);
  }
});

test('every trust badge identifies the audited upstream repository', () => {
  const policy = JSON.parse(fs.readFileSync(path.join(ROOT, '.github', 'skills-audit-policy.json'), 'utf8'));
  assert.equal(policy.source, SLUG.toLowerCase());
  for (const badge of BADGES) {
    assert.ok(badge.markdown.includes(SLUG), `${badge.alt} points at ${SLUG}`);
    assert.ok(badge.markdown.startsWith(`[![${badge.alt}](https://`), `${badge.alt} is a linked image from https`);
  }
  assert.equal(new Set(BADGES.map((badge) => badge.alt)).size, BADGES.length, 'no two badges share alt text');
});

test('the Scorecard badge reads the result the Scorecard gate reads', () => {
  const gate = fs.readFileSync(path.join(ROOT, 'scripts', 'scorecard-gate.mjs'), 'utf8');
  const scorecard = BADGES.find((badge) => badge.alt === 'Upstream OpenSSF Scorecard');
  assert.ok(scorecard, 'there is a Scorecard badge');
  assert.ok(gate.includes('api.scorecard.dev/projects/github.com/'), 'the gate reads api.scorecard.dev');
  assert.ok(scorecard.markdown.includes(`https://api.scorecard.dev/projects/github.com/${SLUG}/badge`));
});

test('withBadges puts the badges under the ci badge, and a second run changes nothing', () => {
  const once = withBadges(PAGE);
  const lines = once.split('\n');
  assert.deepEqual(lines.slice(3, 3 + BADGES.length), BADGES.map((badge) => badge.markdown));
  assert.equal(lines[2], CI);
  assert.equal(lines[3 + BADGES.length], '[![release](x.svg)](y)');
  assert.equal(withBadges(once), once);
  assert.equal(holds(once), true);
  assert.equal(holds(PAGE), false);
});

test('withBadges replaces an old copy of a badge wherever it is, and keeps every other line', () => {
  const stale = ['# title', '', '[![CodeRabbit reviews](https://old.example/badge)](https://old.example)', CI, 'text', '[![OpenSSF Scorecard](https://old.example/s)](https://old.example)'].join('\n');
  const fixed = withBadges(stale);
  assert.equal(holds(fixed), true);
  assert.ok(!fixed.includes('old.example'), 'the old lines are gone');
  assert.ok(fixed.includes('\ntext'), 'the other lines stay');
  assert.equal(fixed.split('\n').filter((line) => line.startsWith('[![Upstream CodeRabbit reviews](')).length, 1);
});

test('withBadges refuses a page with no ci badge, naming the line it looked for', () => {
  assert.throws(() => withBadges('# title\n\ntext'), (error) => error.message.includes(ANCHOR));
});
