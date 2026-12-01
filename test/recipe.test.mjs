import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { NOT_SAVED, recipeLines, redactSteps, shotsRecipe, stepLabel } from '../lib/recipe.mjs';
import { parseFindings } from '../lib/review.mjs';
import { ROOT } from './helpers.mjs';

test('the recipe checks pass: no typed value is saved, what is saved still replays, and each finding keeps its own Where and Evidence', () => {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'verify', 'recipe.check.mjs')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^pass {2}redaction\./m);
  assert.match(result.stdout, /^pass {2}shape\./m);
  assert.match(result.stdout, /^pass {2}findings\./m);
  assert.doesNotMatch(result.stdout, /^FAIL/m);
});

test('a fill and a type step keep their selector and lose their value, and every other step is saved as written', () => {
  const steps = [{ click: 'text=Sign in' }, { fill: ['#email', 'me@example.com'] }, { type: 'hunter2' }, { press: 'Enter' }, { eval: 'window.seed = 1' }, { shot: 'inbox' }];
  assert.deepEqual(redactSteps(steps), [{ click: 'text=Sign in' }, { fill: ['#email', NOT_SAVED] }, { type: NOT_SAVED }, { press: 'Enter' }, { eval: 'window.seed = 1' }, { shot: 'inbox' }]);
  assert.equal(steps[1].fill[1], 'me@example.com', 'the steps the run used are not touched');
});

test('a failed step is named without the value it typed', () => {
  assert.equal(stepLabel({ fill: ['#password', 'hunter2'] }), '{"fill":["#password","<value not saved>"]}');
  assert.equal(stepLabel({ type: 'hunter2' }), '{"type":"<value not saved>"}');
  assert.equal(stepLabel({ click: 'text=Go' }), '{"click":"text=Go"}');
});

test('the init script is saved as a pointer and a hash, never as its text', () => {
  const script = "localStorage.setItem('token', 'abc123')";
  const recipe = shotsRecipe({ initScript: script, initScriptFile: 'seeds/late-game.js' });
  assert.deepEqual(recipe, { initScript: { file: 'seeds/late-game.js', sha256: crypto.createHash('sha256').update(script).digest('hex'), bytes: Buffer.byteLength(script) } });
  assert.doesNotMatch(JSON.stringify(recipe) + recipeLines(recipe).join('\n'), /abc123|localStorage/);
});

test('a run with no steps, no init script and no wait saves no recipe, and says nothing about one', () => {
  assert.equal(shotsRecipe({ steps: [] }), null);
  assert.equal(shotsRecipe({}), null);
  assert.deepEqual(recipeLines(null), []);
});

test('the recipe is written out for a reader: the steps, the init script file and the wait', () => {
  const text = recipeLines(shotsRecipe({ steps: [{ click: 'text=Upgrade' }, { fill: ['#name', 'Ada'] }], initScript: 'x', initScriptFile: 'seed.js', waitFor: '#game' })).join('\n');
  assert.match(text, /## How to reach these states/);
  assert.match(text, /\[\{"click":"text=Upgrade"\},\{"fill":\["#name","<value not saved>"\]\}\]/);
  assert.match(text, /Init script: `seed\.js`, 1 bytes, sha256 [0-9a-f]{12}\. Read the file, it is not copied here\./);
  assert.match(text, /Waited for `#game` on the first screen of each size\./);
  assert.match(recipeLines(shotsRecipe({ waitFor: '500' })).join('\n'), /Waited 500 ms on the first screen of each size\./);
});

test('a finding keeps its Where and Evidence, in bold or plain, inline or on the next line, and nothing from another section', () => {
  const { findings } = parseFindings(`## F1 [major] Row clipped
**Where:** 320x568, shop sheet, after Upgrade
**Evidence:** shots/review/phone-320.png

## F2 [minor] Dim hint
- Where: shop
- Evidence:
  contrast 3.1:1 at the hint
Fix: darken

## Notes
Where: not a finding
`);
  assert.deepEqual(findings.map((f) => [f.id, f.where, f.evidence]), [
    ['F1', '320x568, shop sheet, after Upgrade', 'shots/review/phone-320.png'],
    ['F2', 'shop', 'contrast 3.1:1 at the hint'],
  ]);
});
