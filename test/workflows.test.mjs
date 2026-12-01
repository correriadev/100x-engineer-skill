import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkPin, pinOnPage } from '../scripts/release-pin.mjs';
import { ROOT } from './helpers.mjs';

const DIR = path.join(ROOT, '.github', 'workflows');
const files = () => fs.readdirSync(DIR).filter((name) => name.endsWith('.yml')).sort();
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');

// A small reader for the two things these tests need from a workflow, without a YAML library: the `uses:` lines, and the `permissions:` blocks at the top and under each job.
const PINNED = /^[\w.-]+\/[\w.\/-]+@[0-9a-f]{40}$/;
const usesOf = (text) => [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((hit) => hit[1]);

function permissionsOf(text) {
  const lines = text.split('\n');
  const block = (at, indent) => {
    const inline = /^\s*permissions:\s*(\S.*?)\s*(?:#.*)?$/.exec(lines[at]);
    if (inline) return inline[1] === '{}' ? {} : inline[1];
    const found = {};
    for (let i = at + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.trim() || line.trim().startsWith('#')) continue;
      if (line.length - line.trimStart().length <= indent) break;
      const pair = /^\s*([\w-]+):\s*(\w+)/.exec(line);
      if (pair) found[pair[1]] = pair[2];
    }
    return found;
  };
  const top = lines.findIndex((line) => /^permissions:/.test(line));
  const jobsAt = lines.findIndex((line) => /^jobs:/.test(line));
  const jobs = {};
  for (let i = jobsAt + 1; i < lines.length; i += 1) {
    const job = /^ {2}([\w-]+):\s*$/.exec(lines[i]);
    if (!job) continue;
    let end = i + 1;
    while (end < lines.length && !/^ {2}[\w-]+:\s*$/.test(lines[end])) end += 1;
    const own = lines.slice(i + 1, end).findIndex((line) => /^ {4}permissions:/.test(line));
    jobs[job[1]] = own === -1 ? null : block(i + 1 + own, 4);
  }
  return { top: top === -1 ? null : block(top, 0), jobs };
}

const jobNames = (text) => {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => /^jobs:/.test(line));
  return lines.slice(at + 1).flatMap((line) => { const hit = /^ {2}([\w-]+):\s*$/.exec(line); return hit ? [hit[1]] : []; });
};
const jobBlock = (text, job) => {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line === `  ${job}:`);
  let end = at + 1;
  while (end < lines.length && !/^ {2}[\w-]+:\s*$/.test(lines[end])) end += 1;
  return lines.slice(at, end).join('\n');
};
const listOf = (text) => text.split(',').map((item) => item.trim()).filter(Boolean).sort();

const writes = (permissions) => (permissions && typeof permissions === 'object' ? Object.entries(permissions).filter(([, level]) => level === 'write').map(([name]) => name) : permissions === 'write-all' ? ['all'] : []);

// The rules, as code. A workflow that breaks one gets a line saying which.
function problemsOf(name, text) {
  const out = [];
  for (const use of usesOf(text)) if (!PINNED.test(use)) out.push(`${name}: "${use}" is not pinned to a 40 character commit`);
  for (const [, script] of text.replace(/^[ \t]*#.*\n/gm, '').matchAll(/\bnode\s+(?!-)(\S+\.(?:mjs|cjs|js))\b/g)) if (!fs.existsSync(path.join(ROOT, script))) out.push(`${name}: runs "node ${script}", which is not a file in the repository`);
  const { top, jobs } = permissionsOf(text);
  if (top === null) out.push(`${name}: no permissions at the top, so the token gets the repository's default`);
  if (writes(top).length) out.push(`${name}: the workflow level grants write (${writes(top).join(', ')})`);
  if (name === 'ci.yml') {
    for (const [job, own] of Object.entries(jobs)) if (writes(own).length) out.push(`${name}: job ${job} grants write`);
    if (!top || top.contents !== 'read') out.push('ci.yml: contents is not read at the top');
    const names = jobNames(text);
    const others = names.filter((job) => job !== 'ci-green').sort();
    if (!names.includes('ci-green')) out.push('ci.yml: no ci-green job');
    else {
      const green = jobBlock(text, 'ci-green');
      if (!/^ {4}if: always\(\)\s*$/m.test(green)) out.push('ci.yml: ci-green does not run with if: always(), so a failed job would skip it and GitHub would count it as passed');
      const needs = /^ {4}needs: \[([^\]]*)\]/m.exec(green);
      if (!needs || JSON.stringify(listOf(needs[1])) !== JSON.stringify(others)) out.push(`ci.yml: ci-green needs [${needs?.[1] ?? 'nothing'}] but the jobs are ${others.join(', ')}`);
      const expect = /--expect (\S+)/.exec(green);
      if (!expect || JSON.stringify(listOf(expect[1])) !== JSON.stringify(others)) out.push(`ci.yml: ci-green expects ${expect?.[1] ?? 'nothing'} but the jobs are ${others.join(', ')}`);
      if (!/NEEDS: \$\{\{ toJSON\(needs\) \}\}/.test(green)) out.push('ci.yml: ci-green does not read the needs context');
    }
    if (/audit-status/.test(text.replace(/^\s*#.*$/gm, ''))) out.push('ci.yml: refers to the audit-status workflow, which must not feed ci-green');
    if (names.includes('coderabbit') && jobs.coderabbit?.checks !== 'read') out.push('ci.yml: the coderabbit job does not hold checks: read');
    const code = text.replace(/^[ \t]*#.*\n/gm, '');
    if (!/^ {2}pull_request:\n {4}types: \[[^\]]*\bready_for_review\b[^\]]*\]/m.test(code)) out.push('ci.yml: pull_request does not list ready_for_review, so a draft that is marked ready would keep the run that skipped CodeRabbit');
    if (!/^concurrency:\n {2}group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.sha \}\}\n {2}cancel-in-progress: true$/m.test(code)) out.push('ci.yml: no concurrency group that cancels an older pull request run and spares every run of main');
    if (names.includes('coderabbit') && !/PR_DRAFT: \$\{\{ github\.event\.pull_request\.draft \}\}/.test(jobBlock(text, 'coderabbit'))) out.push('ci.yml: the coderabbit job does not pass whether the pull request is a draft');
    if (names.includes('scorecard') && !/sha256sum -c -/.test(jobBlock(text, 'scorecard'))) out.push('ci.yml: the scorecard job downloads the binary without checking its SHA-256');
  }
  if (name === 'scorecard.yml') {
    const names = jobNames(text);
    const code = text.replace(/^\s*#.*$/gm, '');
    if (JSON.stringify(top) !== '{}') out.push('scorecard.yml: the workflow level must be permissions: {}');
    if (/^(?:env|defaults):/m.test(code)) out.push('scorecard.yml: top level env or defaults, which Scorecard refuses to publish');
    if (names.join() !== 'analysis') out.push(`scorecard.yml: must hold exactly one job, analysis, and has ${names.join(', ')}`);
    if (JSON.stringify(Object.entries(jobs.analysis ?? {}).sort()) !== JSON.stringify([['actions', 'read'], ['contents', 'read'], ['id-token', 'write'], ['security-events', 'write']])) out.push('scorecard.yml: analysis must hold actions read, contents read, id-token write and security-events write, and nothing else');
    if (/^\s*(?:-\s+)?run:/m.test(code)) out.push('scorecard.yml: a run step in the Scorecard job, which Scorecard refuses to publish');
    if (!/runs-on: ubuntu-/.test(code)) out.push('scorecard.yml: the job is not on an Ubuntu runner');
    if (!/publish_results: true/.test(code)) out.push('scorecard.yml: does not publish the results');
    if (!/^ {2}push:\n {4}branches: \[main\]/m.test(code)) out.push('scorecard.yml: does not run on a push to main');
    for (const use of usesOf(code)) if (!/^(?:actions\/checkout|actions\/upload-artifact|github\/codeql-action\/upload-sarif|ossf\/scorecard-action)@/.test(use)) out.push(`scorecard.yml: "${use}" is not one of the actions Scorecard allows in this job`);
  }
  if (name === 'audit-status.yml') {
    const code = text.replace(/^\s*#.*$/gm, '');
    if (JSON.stringify(top) !== '{}') out.push('audit-status.yml: the workflow level must be permissions: {}');
    if (/pull_request/.test(code)) out.push('audit-status.yml: runs on a pull request, where a job with write access must not run');
    if (JSON.stringify(jobs.audit) !== JSON.stringify({ contents: 'write' })) out.push('audit-status.yml: the audit job must hold contents: write and nothing else');
    if (jobNames(text).join() !== 'audit') out.push('audit-status.yml: must hold exactly one job, audit');
    if (!/persist-credentials: false/.test(code)) out.push('audit-status.yml: the checkout keeps the token in the clone');
  }
  if (name === 'release.yml') {
    if (!/^on:\n {2}push:\n {4}tags: \['v\*'\]/m.test(text)) out.push('release.yml: does not run on a v* tag');
    if (!/^ {2}publish:/m.test(text) || !jobs.publish) out.push('release.yml: no publish job with its own permissions');
    else if (JSON.stringify(Object.entries(jobs.publish).sort()) !== JSON.stringify([['attestations', 'write'], ['contents', 'write'], ['id-token', 'write']])) out.push('release.yml: publish asks for something other than contents, id-token and attestations write');
    if (jobs.build && writes(jobs.build).length) out.push('release.yml: the build job grants write');
    if (!jobs.build || jobs.build.contents !== 'read') out.push('release.yml: the build job does not hold contents: read only');
    const attest = /uses:\s*actions\/attest-build-provenance@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+subject-path:\s*\|\n((?: {12}\S.*\n)+)/.exec(text);
    if (!attest) out.push('release.yml: no attest-build-provenance step with a subject-path');
    else if (!/\*\.tgz/.test(attest[1]) || !/SHA256SUMS/.test(attest[1])) out.push('release.yml: the attestation does not cover the file and SHA256SUMS');
    if (!/- id: attest\n\s+uses:\s*actions\/attest-build-provenance@/.test(text)) out.push('release.yml: the attestation step has no id, so nothing can publish its bundle');
    if (!/BUNDLE: \$\{\{ steps\.attest\.outputs\.bundle-path \}\}/.test(text) || !/\.intoto\.jsonl"/.test(text)) out.push('release.yml: the attestation is not copied to a *.intoto.jsonl file');
    if (!/gh release upload [^\n]*dist\/SHA256SUMS "\$provenance"\n/.test(text)) out.push('release.yml: the *.intoto.jsonl file is not uploaded with the release');
    if (!/npm pack/.test(text) || !/sha256sum/.test(text)) out.push('release.yml: does not build with npm pack and write a checksum');
    if (!/scripts\/release-pin\.mjs/.test(text)) out.push('release.yml: does not compare the build with the install page');
    if (/pull_request_target/.test(text)) out.push('release.yml: runs on pull_request_target');
  }
  if (/secrets\.(?!GITHUB_TOKEN)/.test(text)) out.push(`${name}: reads a secret other than the workflow token`);
  return out;
}

test('every workflow pins every action to a commit, and holds only the permissions its steps need', () => {
  assert.deepEqual(files(), ['audit-status.yml', 'ci.yml', 'release.yml', 'scorecard.yml']);
  for (const name of files()) assert.deepEqual(problemsOf(name, read(name)), [], name);
  for (const name of files()) assert.ok(usesOf(read(name)).length > 0, `${name} uses at least one action, so the pin check has something to read`);
});

test('the release workflow builds in one job with read access, and publishes and attests in another', () => {
  const text = read('release.yml');
  const { top, jobs } = permissionsOf(text);
  assert.deepEqual(top, {}, 'nothing by default');
  assert.deepEqual(jobs.build, { contents: 'read' });
  assert.deepEqual(jobs.publish, { contents: 'write', 'id-token': 'write', attestations: 'write' });
  assert.match(text, /publish:\n(?: {4}.*\n)*? {4}needs: build/, 'publish waits for the build');
  assert.match(text, /publish:\n(?: {4}.*\n)*? {4}if: github\.event_name == 'push' && github\.ref_type == 'tag'/, 'a run started by hand publishes nothing, on a tag as well');
  assert.match(text, /IS_TAG: \$\{\{ github\.event_name == 'push' && github\.ref_type == 'tag' \}\}/, 'a run started by hand only reports the checksum, on a tag as well');
  assert.match(text, /The tag and package\.json name the same version\n {8}if: github\.event_name == 'push' && github\.ref_type == 'tag'/, 'the tag check runs for a pushed tag');
  assert.match(text, /persist-credentials: false/, 'the checkout keeps no token in the clone');
  assert.doesNotMatch(text, /\bgh release upload [^\n]*--clobber/, 'a file already on the release is never overwritten');
});

test('planted: a tag that moves, a missing attestation and write access at the top each fail the check', () => {
  const ci = read('ci.yml');
  const release = read('release.yml');
  assert.match(problemsOf('ci.yml', ci.replace(/actions\/checkout@[0-9a-f]{40} # v4\.4\.0/, 'actions/checkout@v4')).join('\n'), /"actions\/checkout@v4" is not pinned/);
  assert.match(problemsOf('ci.yml', ci.replace(/permissions:\n {2}contents: read\n\n/, '')).join('\n'), /no permissions at the top/);
  assert.match(problemsOf('ci.yml', ci.replace('contents: read', 'contents: write')).join('\n'), /grants write/);
  const noAttest = release.replace(/ {6}- id: attest\n {8}uses: actions\/attest-build-provenance@[\s\S]*?dist\/SHA256SUMS\n/, '');
  assert.notEqual(noAttest, release, 'the plant changed the file');
  assert.match(problemsOf('release.yml', noAttest).join('\n'), /no attest-build-provenance step/);
  assert.match(problemsOf('release.yml', release.replace('permissions: {}', 'permissions:\n  contents: write')).join('\n'), /workflow level grants write \(contents\)/);
  assert.match(problemsOf('release.yml', release.replace('      - id: attest\n', '      - ')).join('\n'), /the attestation step has no id/);
  const noUpload = release.replace('dist/SHA256SUMS "$provenance"\n', 'dist/SHA256SUMS\n');
  assert.notEqual(noUpload, release, 'the plant changed the file');
  assert.match(problemsOf('release.yml', noUpload).join('\n'), /file is not uploaded with the release/);
  const wrongName = release.replaceAll('.intoto.jsonl', '.json');
  assert.notEqual(wrongName, release, 'the plant changed the file');
  assert.match(problemsOf('release.yml', wrongName).join('\n'), /not copied to a \*\.intoto\.jsonl file/);
  assert.match(problemsOf('release.yml', release.replace('dist/SHA256SUMS\n      - name: Publish', 'dist/other\n      - name: Publish')).join('\n'), /does not cover the file and SHA256SUMS/);
  assert.match(problemsOf('release.yml', release.replace('      id-token: write\n', '')).join('\n'), /publish asks for something other than/);
  assert.match(problemsOf('release.yml', `${release}\n# ${'${{ secrets.NPM_TOKEN }}'}\n`).join('\n'), /reads a secret/);
});

test('dependabot keeps the pinned actions current, at most one pull request a week', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github', 'dependabot.yml'), 'utf8');
  assert.match(text, /package-ecosystem: github-actions/);
  assert.match(text, /interval: weekly/);
  assert.match(text, /open-pull-requests-limit: 1/);
});

// ---- the pin check the workflow runs before it publishes ----

function rig(version, bytes, pin = bytes) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pin-'));
  const file = path.join(dir, `100x-engineer-skill-${version}.tgz`);
  fs.writeFileSync(file, bytes);
  const page = path.join(dir, 'install.md');
  const sha = crypto.createHash('sha256').update(pin).digest('hex');
  fs.writeFileSync(page, `# Install\n\n- Version: \`${version}\`\n- SHA-256: \`${sha}\`\n`);
  return { dir, file, page, sha, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the pin check passes the file the install page names and refuses every other one', () => {
  const same = rig('1.2.3', 'the release');
  assert.equal(checkPin(same.file, same.page).ok, true);
  assert.match(checkPin(same.file, same.page).message, new RegExp(same.sha));
  same.cleanup();

  const changed = rig('1.2.3', 'the release, one byte different', 'the release');
  const result = checkPin(changed.file, changed.page);
  assert.equal(result.ok, false);
  assert.match(result.message, /names SHA-256 [0-9a-f]{64} and this build is [0-9a-f]{64}/);
  changed.cleanup();

  const old = rig('1.2.3', 'x');
  fs.writeFileSync(old.page, fs.readFileSync(old.page, 'utf8').replace('1.2.3', '1.2.2'));
  assert.match(checkPin(old.file, old.page).message, /names version 1\.2\.2 and this file is version 1\.2\.3/);
  old.cleanup();

  const blank = rig('1.2.3', 'x');
  fs.writeFileSync(blank.page, '# nothing pinned here\n');
  assert.match(checkPin(blank.file, blank.page).message, /has no "- Version:" and "- SHA-256:" lines/);
  const odd = path.join(blank.dir, 'release.tgz');
  fs.writeFileSync(odd, 'x');
  assert.match(checkPin(odd, blank.page).message, /is not named 100x-engineer-skill-<version>\.tgz/);
  blank.cleanup();
});

test('the command exits 1 on a difference, and --report prints the checksum to pin and exits 0', () => {
  const r = rig('1.2.3', 'changed bytes', 'pinned bytes');
  const script = path.join(ROOT, 'scripts', 'release-pin.mjs');
  const refused = spawnSync(process.execPath, [script, r.file, '--page', r.page], { encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /SHA-256 of this build: [0-9a-f]{64}/);
  const reported = spawnSync(process.execPath, [script, r.file, '--page', r.page, '--report'], { encoding: 'utf8' });
  assert.equal(reported.status, 0);
  assert.match(reported.stdout, /SHA-256 of this build: [0-9a-f]{64}/);
  assert.equal(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 2, 'no file is a usage error');
  r.cleanup();
});

test('the install page pins a version and a checksum that the check can read, and npm pack names its file the way the workflow expects', () => {
  const page = pinOnPage(fs.readFileSync(path.join(ROOT, 'docs', 'install.md'), 'utf8'));
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(page.version, version.split('-workbench.')[0], 'the published upstream version is the base of the fork version');
  assert.match(page.sha256, /^[0-9a-f]{64}$/);
  const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(packed.status, 0, packed.stderr);
  const [info] = JSON.parse(packed.stdout);
  assert.equal(info.filename, `100x-engineer-skill-${version}.tgz`, 'the one file the release publishes');
  const holdsPin = info.files.filter((file) => fs.readFileSync(path.join(ROOT, file.path)).includes(page.sha256));
  assert.deepEqual(holdsPin.map((file) => file.path), [], 'no file inside the release file names the checksum of the release file, so the pin does not chase itself');
});

test('planted: ci-green that can be skipped, a job it does not wait for, and a workflow that feeds it each fail the check', () => {
  const ci = read('ci.yml');
  assert.match(problemsOf('ci.yml', ci.replace('    if: always()\n    needs: [test,', '    needs: [test,')).join('\n'), /ci-green does not run with if: always\(\)/);
  assert.match(problemsOf('ci.yml', ci.replace('needs: [test, skill-lint, scorecard, coderabbit]', 'needs: [test, skill-lint, scorecard]')).join('\n'), /ci-green needs \[test, skill-lint, scorecard\]/);
  assert.match(problemsOf('ci.yml', ci.replace('--expect test,skill-lint,scorecard,coderabbit', '--expect test,skill-lint')).join('\n'), /ci-green expects test,skill-lint/);
  assert.match(problemsOf('ci.yml', `${ci}\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: true\n`).join('\n'), /ci-green needs/);
  assert.match(problemsOf('ci.yml', ci.replace('      checks: read\n', '')).join('\n'), /coderabbit job does not hold checks: read/);
  assert.match(problemsOf('ci.yml', ci.replace('sha256sum -c -', 'cat')).join('\n'), /downloads the binary without checking its SHA-256/);
  assert.match(problemsOf('ci.yml', `${ci}\n      - run: gh workflow run audit-status.yml\n`).join('\n'), /refers to the audit-status workflow/);
});

test('planted: a Scorecard workflow that breaks the publishing rules, and an audit workflow that writes from a pull request, fail the check', () => {
  const score = read('scorecard.yml');
  assert.match(problemsOf('scorecard.yml', score.replace('permissions: {}', 'permissions:\n  contents: write')).join('\n'), /workflow level must be permissions: \{\}|grants write/);
  assert.match(problemsOf('scorecard.yml', score.replace('jobs:', 'env:\n  A: b\n\njobs:')).join('\n'), /top level env or defaults/);
  assert.match(problemsOf('scorecard.yml', score.replace('    steps:\n', '    steps:\n      - run: echo hi\n')).join('\n'), /a run step in the Scorecard job/);
  assert.match(problemsOf('scorecard.yml', score.replace('actions/upload-artifact@', 'actions/cache@')).join('\n'), /is not one of the actions Scorecard allows/);
  assert.match(problemsOf('scorecard.yml', score.replace('      actions: read\n', '')).join('\n'), /analysis must hold actions read/);
  assert.match(problemsOf('scorecard.yml', score.replace('publish_results: true', 'publish_results: false')).join('\n'), /does not publish/);
  const audit = read('audit-status.yml');
  assert.match(problemsOf('audit-status.yml', audit.replace('on:\n', 'on:\n  pull_request:\n')).join('\n'), /runs on a pull request/);
  assert.match(problemsOf('audit-status.yml', audit.replace('    permissions:\n      contents: write\n', '    permissions:\n      contents: write\n      id-token: write\n')).join('\n'), /must hold contents: write and nothing else/);
  assert.match(problemsOf('audit-status.yml', audit.replace('persist-credentials: false', 'persist-credentials: true')).join('\n'), /keeps the token/);
});

test('the only workflow jobs with write access are the release publish job, the audit-status job and the Scorecard job, each for what it must write', () => {
  const holders = [];
  for (const name of files()) for (const [job, own] of Object.entries(permissionsOf(read(name)).jobs)) if (writes(own).length) holders.push(`${name}:${job}:${writes(own).sort().join('+')}`);
  assert.deepEqual(holders.sort(), ['audit-status.yml:audit:contents', 'release.yml:publish:attestations+contents+id-token', 'scorecard.yml:analysis:id-token+security-events']);
});

test('the ci workflow starts again when a draft is marked ready, cancels an older pull request run, and tells the CodeRabbit gate about drafts', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.deepEqual(problemsOf('ci.yml', ci), []);
  assert.match(problemsOf('ci.yml', ci.replace('types: [opened, synchronize, reopened, ready_for_review]', 'types: [opened, synchronize, reopened]')).join('\n'), /does not list ready_for_review/);
  assert.match(problemsOf('ci.yml', ci.replace('cancel-in-progress: true', 'cancel-in-progress: false')).join('\n'), /no concurrency group/);
  assert.match(problemsOf('ci.yml', ci.replace('group: ci-${{ github.event.pull_request.number || github.sha }}', 'group: ci-${{ github.ref }}')).join('\n'), /no concurrency group/);
  assert.match(problemsOf('ci.yml', ci.replace('          PR_DRAFT: ${{ github.event.pull_request.draft }}\n', '')).join('\n'), /does not pass whether the pull request is a draft/);
});

test('a workflow that runs a script which does not exist is a problem, in any of the workflows', () => {
  for (const name of files()) {
    const text = read(name);
    assert.deepEqual(problemsOf(name, text), [], name);
    for (const script of [...text.matchAll(/\bnode\s+(?!-)(\S+\.mjs)\b/g)].map((hit) => hit[1])) {
      const broken = text.split(script).join(script.replace(/\.mjs$/, '-gone.mjs'));
      assert.match(problemsOf(name, broken).join('\n'), /which is not a file in the repository/, `${name}: ${script}`);
    }
  }
  assert.deepEqual(problemsOf('ci.yml', read('ci.yml').replace('jobs:\n', 'jobs:\n  # node scripts/gone.mjs\n')).filter((line) => /not a file/.test(line)), [], 'a comment is not a command');
});
