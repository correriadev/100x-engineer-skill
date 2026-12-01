import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runProgram } from '../lib/proc.mjs';
import { ROOT } from './helpers.mjs';

// The publish step of release.yml runs only on a tag, so nothing else ever runs it before a release. This runs its script, with a gh that
// writes down what it was asked, and checks that the attestation goes up as a file named for the release and ending in .intoto.jsonl, which
// is the name OpenSSF Scorecard's Signed-Releases check looks for.
const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
const script = workflow.match(/- name: Publish the release\n(?:.*\n)*?\s+run: \|\n((?: {10}.*\n| *\n)+)/)?.[1]?.replace(/^ {10}/gm, '');

test('the publish step uploads the attestation next to the file, named for the release, and copies it from the attest step output', () => {
  assert.ok(script, 'the publish step has a script');
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'provenance-'));
  try {
    fs.mkdirSync(path.join(dir, 'dist'));
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'dist', '100x-engineer-skill-9.9.9.tgz'), 'file');
    fs.writeFileSync(path.join(dir, 'dist', 'SHA256SUMS'), 'sums');
    fs.writeFileSync(path.join(dir, 'bundle.jsonl'), '{"mediaType":"application/vnd.dev.sigstore.bundle.v0.3+json"}\n');
    fs.writeFileSync(path.join(dir, 'bin', 'gh'), '#!/bin/sh\necho "$@" >> "$GH_LOG"\n[ "$1 $2" = "release view" ] && exit 1\nexit 0\n', { mode: 0o755 });
    const run = runProgram('bash', ['-e', '-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, GH_LOG: path.join(dir, 'gh.log'), TAG: 'v9.9.9', REPO: 'o/r', BUNDLE: path.join(dir, 'bundle.jsonl') },
    });
    assert.equal(run.status, 0, run.stderr);
    const calls = fs.readFileSync(path.join(dir, 'gh.log'), 'utf8').trim().split('\n');
    assert.match(calls[0], /^release view v9\.9\.9 --repo o\/r/);
    assert.match(calls[1], /^release create v9\.9\.9 --repo o\/r --verify-tag/);
    assert.equal(calls[2], 'release upload v9.9.9 --repo o/r dist/100x-engineer-skill-9.9.9.tgz dist/SHA256SUMS dist/100x-engineer-skill-9.9.9.intoto.jsonl');
    assert.equal(fs.readFileSync(path.join(dir, 'dist', '100x-engineer-skill-9.9.9.intoto.jsonl'), 'utf8'), fs.readFileSync(path.join(dir, 'bundle.jsonl'), 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the attest step has an id, and the publish step reads its bundle-path from the environment, not inside the script', () => {
  assert.match(workflow, /- id: attest\n {8}uses: actions\/attest-build-provenance@[0-9a-f]{40}/);
  assert.match(workflow, /BUNDLE: \$\{\{ steps\.attest\.outputs\.bundle-path \}\}/);
  assert.ok(script && !script.includes('${{'), 'no workflow expression is pasted into the shell script');
});
