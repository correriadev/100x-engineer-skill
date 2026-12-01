import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { ROOT } from './helpers.mjs';

// verify/lifecycle.mjs runs the real install command through every sequence of steps. The whole search takes minutes and the ledger runs it
// (`100x verify run`). These tests keep its exit codes honest on searches of one step, so a change that makes the check say yes to everything fails here.
const check = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'verify', 'lifecycle.mjs'), '--fresh', ...args], { cwd: ROOT, encoding: 'utf8' });

test('the lifecycle check passes a property that one real step can show, and exits 0', () => {
  const result = check('--steps', 'dry-npx-v2', '--depth', '1', '--property', 'dry-run-writes-nothing');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^pass {2}dry-run-writes-nothing\. judged in 1 states, 0 failures$/m);
  assert.match(result.stdout, /^BOUNDED\./m, 'a search that stops at a depth says so');
});

test('the lifecycle check exits 1 for a property no state of the search could show, instead of passing it', () => {
  const result = check('--steps', 'npx-v1', '--depth', '1', '--property', 'survives-wipe');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^FAIL {2}survives-wipe\. vacuous/m);
});

test('the lifecycle check refuses a step or a property it does not know, with exit 2', () => {
  assert.equal(check('--steps', 'nope').status, 2);
  assert.equal(check('--property', 'nope').status, 2);
});
