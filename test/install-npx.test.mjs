import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test, { mock } from 'node:test';
import { copyPackage, lockInstall } from '../lib/package-copy.mjs';
import { runProgram } from '../lib/proc.mjs';
import { BASH, cli, noFileLinks, ROOT, sandbox, symlink } from './helpers.mjs';

const WINDOWS = process.platform === 'win32';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const SKILLS = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', d.name, 'SKILL.md'))).map((d) => d.name).sort();

// npx unpacks a package into <npm cache>/_npx/<hash>/node_modules/<name> and runs it there. This is a copy of the package laid out the same
// way, made without the code under test: the entries of `files`, and the three files npm always ships.
function npxCopy(box, hash = 'a1b2c3d4e5f60718') {
  const dir = path.join(box.dir, 'npm-cache', '_npx', hash, 'node_modules', pkg.name);
  for (const entry of ['package.json', 'README.md', 'LICENSE', ...pkg.files]) {
    if (!fs.existsSync(path.join(ROOT, entry))) continue;
    fs.mkdirSync(path.dirname(path.join(dir, entry)), { recursive: true });
    fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
  }
  return { dir, bin: path.join(dir, 'bin', '100x.mjs'), cache: path.join(box.dir, 'npm-cache') };
}

const where = (box) => ({ home: path.join(box.home, '.100x'), copy: path.join(box.home, '.100x', 'pkg'), skills: path.join(box.home, '.agents', 'skills'), bin: path.join(box.home, '.local', 'bin') });
const run = (box, npx, ...args) => cli(['install', ...args], { env: box.env, bin: npx.bin });
const events = (result) => JSON.parse(result.out).events;
const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
const inside = (child, parent) => !path.relative(fs.realpathSync.native(parent), fs.realpathSync.native(child)).startsWith('..');

test('out of the npx folder, install copies the package into the home folder and links from the copy, and the install outlives that folder', () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  const result = run(box, npx);
  assert.equal(result.code, 0, result.out + result.err);
  assert.match(result.out, /^copy {3}created {8}\S+pkg {2}a copy of the package in npm's npx cache, so the links do not depend on it$/m, 'the line names the cache, not its hash folder');
  assert.doesNotMatch(result.out, /_npx/, 'the first minute does not print the hash folder of npm\'s cache');
  assert.match(result.out, /^To update, run `100x install --copy` from the newer release\. Remove with `100x install --uninstall`\.$/m, 'a copy install ends by saying how to update and remove it');
  assert.deepEqual(list(w.copy).filter((name) => ['node_modules', '.git', 'test'].includes(name)), [], 'the copy is the package and nothing else');
  assert.ok(fs.existsSync(path.join(w.copy, 'skills', '100x', 'SKILL.md')));
  if (!WINDOWS) assert.ok(fs.statSync(path.join(w.copy, 'bin', '100x.mjs')).mode & 0o100, 'the command keeps its executable bit');
  for (const name of [...SKILLS, 'unslop-text']) {
    assert.ok(fs.existsSync(path.join(w.skills, name, 'SKILL.md')), `${name} is linked`);
    assert.ok(inside(path.join(w.skills, name), w.copy), `${name} points into the copy`);
  }
  if (!WINDOWS) assert.ok(inside(path.join(w.bin, '100x'), w.copy), 'the command points into the copy');
  assert.equal(fs.readFileSync(path.join(w.home, 'repo'), 'utf8').trim(), fs.realpathSync.native(w.copy));
  const record = JSON.parse(fs.readFileSync(path.join(w.home, 'install.json'), 'utf8'));
  assert.equal(record.package, w.copy);
  assert.ok(record.dirs.includes(w.home), 'the copy made the home folder, so the record says the install did');
  assert.equal(record.links.filter((l) => l.target.includes('_npx')).length, 0, 'nothing is linked into the npx folder');

  // The folder npx used is gone, as it is after `rm -rf ~/.npm`. Every link still resolves and the linked command still works.
  fs.rmSync(path.join(npx.cache, '_npx'), { recursive: true, force: true });
  for (const name of [...SKILLS, 'unslop-text']) assert.ok(fs.existsSync(path.join(w.skills, name, 'SKILL.md')), `${name} still resolves`);
  const linked = runProgram(path.join(w.bin, WINDOWS ? '100x.cmd' : '100x'), ['doctor', '--json'], { encoding: 'utf8', env: { ...process.env, ...box.env } });
  assert.equal(linked.status, 0, linked.stdout + linked.stderr);
  const checks = JSON.parse(linked.stdout);
  assert.deepEqual(checks.filter((c) => c.status === 'fail'), []);
  assert.equal(checks.find((c) => c.name === 'skill 100x-status').status, 'ok');
  box.cleanup();
});

test('run again, the copy and every link are unchanged, and a changed package replaces the copy in place', () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  run(box, npx);
  const linkOf = () => fs.readlinkSync(path.join(w.skills, '100x-status'));
  const before = WINDOWS ? null : linkOf();
  const same = run(box, npx, '--json');
  assert.equal(same.code, 0, same.err);
  assert.deepEqual([...new Set(events(same).filter((e) => e.kind !== 'path').map((e) => e.status))], ['unchanged']);

  // A newer package, laid out as npx would in another folder, because a newer run of npx is another cache entry.
  const newer = npxCopy(box, 'b2c3d4e5f6071829');
  fs.appendFileSync(path.join(newer.dir, 'skills', '100x-status', 'SKILL.md'), '\nA line from the newer package.\n');
  fs.writeFileSync(path.join(w.copy, 'lib', 'dropped-in-the-newer-package.mjs'), '// a file the older package had\n');
  fs.appendFileSync(path.join(w.copy, 'skills', '100x-status', 'SKILL.md'), '\nan edit inside the copy\n');
  fs.appendFileSync(path.join(w.home, 'profile.md'), '\nMy own line.\n');
  const updated = run(box, newer, '--json');
  assert.equal(updated.code, 0, updated.err);
  assert.equal(events(updated)[0].kind, 'copy');
  assert.equal(events(updated)[0].status, 'updated');
  assert.deepEqual([...new Set(events(updated).filter((e) => e.kind === 'link').map((e) => e.status))], ['unchanged'], 'no link had to change');
  assert.match(fs.readFileSync(path.join(w.skills, '100x-status', 'SKILL.md'), 'utf8'), /A line from the newer package\./, 'the skills read the new copy');
  if (!WINDOWS) assert.equal(linkOf(), before);
  assert.deepEqual(list(w.home).filter((name) => /^pkg\./.test(name)), [], 'no half made copy is left beside it');
  assert.ok(!fs.existsSync(path.join(w.copy, 'lib', 'dropped-in-the-newer-package.mjs')), 'the copy is replaced as a whole, so a file the new package dropped is gone');
  assert.doesNotMatch(fs.readFileSync(path.join(w.copy, 'skills', '100x-status', 'SKILL.md'), 'utf8'), /an edit inside the copy/, 'an update replaces what was edited inside pkg, as docs/install.md says');
  assert.match(fs.readFileSync(path.join(w.home, 'profile.md'), 'utf8'), /My own line\./, 'an update leaves profile.md alone, as docs/install.md says');
  box.cleanup();
});

test('a dry run out of the npx folder writes nothing and plans the links into the copy', () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  const before = list(box.home);
  const dry = run(box, npx, '--dry-run', '--json');
  assert.equal(dry.code, 0, dry.err);
  assert.deepEqual(list(box.home), before, 'not even the copy is made');
  const plan = events(dry);
  assert.equal(plan[0].kind, 'copy');
  assert.equal(plan[0].status, 'would create');
  assert.equal(plan[0].path, w.copy);
  const links = plan.filter((e) => e.kind === 'link' && e.status === 'would link');
  assert.ok(links.length >= SKILLS.length + 1);
  for (const e of links.filter((l) => l.path.startsWith(w.skills))) assert.ok(e.detail.startsWith(w.copy), `${e.path} would point into the copy, not ${e.detail}`);
  assert.equal(links.filter((e) => e.detail.includes('_npx')).length, 0, 'no planned link points into the npx folder');
  box.cleanup();
});

test('--copy copies from a clone too, copies the package and not the clone, and does nothing when already running from the copy', () => {
  const box = sandbox();
  const w = where(box);
  const first = cli(['install', '--copy', '--no-unslop', '--json'], { env: box.env });
  assert.equal(first.code, 0, first.err);
  assert.equal(events(first)[0].status, 'created');
  assert.deepEqual(list(w.copy).filter((name) => ['test', 'bench', 'docs', 'i18n', '.git', '.100x', 'node_modules'].includes(name)), [], 'the clone is not in the copy');
  assert.ok(inside(path.join(w.skills, '100x'), w.copy));
  const again = cli(['install', '--copy', '--no-unslop', '--json'], { env: box.env });
  assert.equal(events(again)[0].status, 'unchanged');
  const fromCopy = cli(['install', '--copy', '--no-unslop', '--json'], { env: box.env, bin: path.join(w.copy, 'bin', '100x.mjs') });
  assert.equal(fromCopy.code, 0, fromCopy.err);
  assert.ok(!events(fromCopy).some((e) => e.kind === 'copy'), 'the copy is not copied onto itself');
  box.cleanup();
});

test('scripts/install.sh from a clone links to the clone and makes no copy', () => {
  const box = sandbox();
  const w = where(box);
  const script = path.join(ROOT, 'scripts', 'install.sh').replaceAll('\\', '/');
  const spawned = spawnSync(BASH, [script, '--no-unslop', '--json'], { encoding: 'utf8', env: { ...process.env, ...box.env } });
  const result = { code: spawned.status, out: spawned.stdout, err: spawned.stderr };
  assert.equal(result.code, 0, result.err);
  assert.ok(!events(result).some((e) => e.kind === 'copy'));
  assert.ok(!fs.existsSync(w.copy));
  assert.equal(fs.realpathSync(path.join(w.skills, '100x')), fs.realpathSync(path.join(ROOT, 'skills', '100x')));
  const record = JSON.parse(fs.readFileSync(path.join(w.home, 'install.json'), 'utf8'));
  assert.equal(record.package, undefined);
  box.cleanup();
});

test('npx after a clone install is not finished and says to use --force, and --force makes it whole and uninstall gives the clone back', () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  assert.equal(cli(['install', '--no-unslop'], { env: box.env }).code, 0);
  const clone = fs.realpathSync(path.join(ROOT, 'skills', '100x-status'));
  const refused = run(box, npx, '--no-unslop');
  assert.equal(refused.code, 1);
  assert.match(refused.out, /Not finished\.\nLinks that point somewhere else, such as a clone or an older install: \d+\./);
  assert.doesNotMatch(refused.out, /Installed\./);
  assert.match(refused.out, /fix: Run `100x install --force`\./, 'the doctor names the command that works, not the one just run');
  assert.equal(fs.realpathSync(path.join(w.skills, '100x-status')), clone, 'the link was left as it was');

  const forced = run(box, npx, '--no-unslop', '--force');
  assert.equal(forced.code, 0, forced.out + forced.err);
  assert.match(forced.out, /^Installed\./m);
  assert.ok(inside(path.join(w.skills, '100x-status'), w.copy));

  const gone = cli(['install', '--uninstall'], { env: box.env, bin: path.join(w.copy, 'bin', '100x.mjs') });
  assert.equal(gone.code, 0, gone.err);
  assert.equal(fs.realpathSync(path.join(w.skills, '100x-status')), clone, 'the link that was there before comes back');
  box.cleanup();
});

test('an install an older npx run made links into npm\'s cache: doctor says so, --force moves it to the copy, and uninstall gives no dead link back', { skip: WINDOWS ? 'the launchers Windows makes are not read by this test' : false }, () => {
  const box = sandbox();
  const w = where(box);
  const older = npxCopy(box, 'aaaaaaaaaaaaaaaa');
  fs.mkdirSync(w.skills, { recursive: true });
  fs.mkdirSync(path.join(w.home, 'bin'), { recursive: true });
  for (const name of SKILLS) symlink(path.join(older.dir, 'skills', name), path.join(w.skills, name));
  symlink(older.bin, path.join(w.home, 'bin', '100x'));
  const row = (bin) => JSON.parse(cli(['doctor', '--json'], { cwd: box.project, env: box.env, bin }).out).find((c) => c.name === 'npx cache');

  const alive = row(older.bin);
  assert.equal(alive.status, 'warn');
  assert.match(alive.detail, new RegExp(`^${SKILLS.length + 1} links of this install point into npm's npx cache, which \`rm -rf ~/\\.npm\` empties: `));
  assert.equal(alive.fix, 'Run `100x install --copy --force`. It copies the package to ~/.100x/pkg and links from there.');
  fs.rmSync(path.join(older.cache, '_npx'), { recursive: true, force: true });
  assert.equal(row()?.status, 'warn', 'the cache is gone and the links dangle, and the doctor still names the cause');

  const newer = npxCopy(box, 'bbbbbbbbbbbbbbbb');
  const plain = run(box, newer, '--no-unslop');
  assert.equal(plain.code, 1, 'a link that points elsewhere waits for --force');
  const forced = run(box, newer, '--no-unslop', '--force');
  assert.equal(forced.code, 0, forced.out + forced.err);
  assert.ok(inside(path.join(w.skills, '100x-status'), w.copy));
  assert.equal(row(path.join(w.copy, 'bin', '100x.mjs')), undefined, 'the copy has nothing to warn about');

  const gone = cli(['install', '--uninstall'], { env: box.env, bin: path.join(w.copy, 'bin', '100x.mjs') });
  assert.equal(gone.code, 0, gone.err);
  for (const name of SKILLS) assert.equal(fs.lstatSync(path.join(w.skills, name), { throwIfNoEntry: false }), undefined, `${name} is not given back as a link into a cache that is gone`);
  box.cleanup();
});

test('uninstall, from the copy itself, takes the copy and the home folder away and leaves what it did not make', () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  run(box, npx);
  const gone = cli(['install', '--uninstall', '--json'], { env: box.env, bin: path.join(w.copy, 'bin', '100x.mjs') });
  assert.equal(gone.code, 0, gone.err);
  assert.ok(events(gone).some((e) => e.kind === 'copy' && e.status === 'removed' && e.path === w.copy));
  assert.ok(!fs.existsSync(w.home), 'the home folder the install made is gone');

  // A `pkg` that the install did not make is not its to remove, and neither is a path that an edited record names.
  const other = sandbox();
  const o = where(other);
  fs.mkdirSync(o.copy, { recursive: true });
  fs.writeFileSync(path.join(o.copy, 'mine.txt'), 'not made by the install\n');
  assert.equal(cli(['install', '--no-unslop'], { env: other.env }).code, 0);
  const undone = cli(['install', '--uninstall', '--json'], { env: other.env });
  assert.equal(undone.code, 0, undone.err);
  assert.equal(fs.readFileSync(path.join(o.copy, 'mine.txt'), 'utf8'), 'not made by the install\n');
  assert.ok(!events(undone).some((e) => e.kind === 'copy'), 'nothing is recorded, so nothing is said');

  const edited = sandbox();
  const e = where(edited);
  const precious = path.join(edited.dir, 'precious');
  fs.mkdirSync(precious);
  fs.writeFileSync(path.join(precious, 'keep.txt'), 'keep\n');
  assert.equal(cli(['install', '--no-unslop'], { env: edited.env }).code, 0);
  const file = path.join(e.home, 'install.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), package: precious }));
  const refused = cli(['install', '--uninstall', '--json'], { env: edited.env });
  assert.equal(refused.code, 0, refused.err);
  assert.ok(events(refused).some((ev) => ev.kind === 'copy' && ev.status === 'kept'));
  assert.equal(fs.readFileSync(path.join(precious, 'keep.txt'), 'utf8'), 'keep\n');
  for (const b of [box, other, edited]) b.cleanup();
});

test('a copy that cannot be made says why and leaves what was there', { skip: noFileLinks }, () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  fs.mkdirSync(w.home, { recursive: true });
  const elsewhere = path.join(box.dir, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, w.copy, 'dir');
  const linked = run(box, npx);
  assert.equal(linked.code, 1);
  assert.match(linked.err, /pkg is a symbolic link, so the package would be copied through it\. Remove the link and run again\./);
  assert.deepEqual(list(elsewhere), [], 'nothing was written through the link');
  fs.unlinkSync(w.copy);
  fs.writeFileSync(w.copy, 'a file\n');
  const file = run(box, npx);
  assert.equal(file.code, 1);
  assert.match(file.err, /pkg is a file, so the package cannot be copied there\./);
  fs.unlinkSync(w.copy);
  fs.rmSync(w.home, { recursive: true });
  fs.writeFileSync(w.home, 'a file\n');
  const home = run(box, npx);
  assert.equal(home.code, 1);
  assert.match(home.err, /is a file, so the 100x home folder cannot be made there\./);
  box.cleanup();
});

const NO_MODE_BITS = WINDOWS || process.getuid?.() === 0 ? 'a read-only file does not stop an administrator, and Windows has no mode bits' : false;

test('a home folder that cannot be written is said so, and nothing is changed', { skip: NO_MODE_BITS }, () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  run(box, npx);
  const old = fs.readFileSync(path.join(w.copy, 'README.md'), 'utf8');
  fs.chmodSync(w.home, 0o555);
  try {
    const failed = run(box, npx);
    assert.equal(failed.code, 1, failed.out);
    assert.match(failed.err, /^100x: could not start the install in \S+\.100x: .* Nothing was changed\. Name another folder with --home\.$/m);
    assert.doesNotMatch(failed.err, /writable/, 'the way out is said once');
  } finally {
    fs.chmodSync(w.home, 0o755);
  }
  assert.equal(fs.readFileSync(path.join(w.copy, 'README.md'), 'utf8'), old);
  assert.deepEqual(list(w.home).filter((name) => /^pkg\.|\.lock/.test(name)), []);
  box.cleanup();
});

test('a copy that fails half way leaves the old copy whole and no half made one', { skip: NO_MODE_BITS }, () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  run(box, npx);
  const newer = npxCopy(box, 'b2c3d4e5f6071829');
  const unreadable = path.join(newer.dir, 'skills', '100x-status', 'SKILL.md');
  fs.appendFileSync(unreadable, '\nA newer line.\n');
  fs.chmodSync(unreadable, 0o000);
  const old = fs.readFileSync(path.join(w.copy, 'skills', '100x-status', 'SKILL.md'), 'utf8');
  const failed = run(box, newer);
  fs.chmodSync(unreadable, 0o644);
  assert.equal(failed.code, 1, failed.out);
  assert.match(failed.err, /^100x: could not copy the package to \S+pkg: /);
  assert.match(failed.err, /The install that was there is untouched\./);
  assert.equal(fs.readFileSync(path.join(w.copy, 'skills', '100x-status', 'SKILL.md'), 'utf8'), old);
  assert.deepEqual(list(w.home).filter((name) => /^pkg\.|\.lock/.test(name)), [], 'no staging folder and no lock is left');
  box.cleanup();
});

test('a swap that fails on its second rename puts the old copy back', () => {
  const box = sandbox();
  const home = path.join(box.home, 'elsewhere');
  const source = (text) => {
    const dir = path.join(box.dir, `source-${text}`);
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', files: ['lib'] }));
    fs.writeFileSync(path.join(dir, 'lib', 'a.mjs'), text);
    return dir;
  };
  assert.equal(copyPackage({ home, from: source('old') }).event.status, 'created');
  const rename = fs.renameSync;
  const failing = mock.method(fs, 'renameSync', (from, to) => {
    if (String(from).includes('.new-')) throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    return rename(from, to);
  });
  try {
    assert.throws(() => copyPackage({ home, from: source('new') }), /could not copy the package to \S+pkg: .*The install that was there is untouched\./);
  } finally {
    failing.mock.restore();
  }
  assert.equal(fs.readFileSync(path.join(home, 'pkg', 'lib', 'a.mjs'), 'utf8'), 'old', 'the old copy is back, whole');
  assert.deepEqual(list(home), ['pkg'], 'no half made copy and no moved-aside copy is left');
  box.cleanup();
});

const done = (child) => new Promise((resolve) => {
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { err += chunk; });
  child.on('close', (code) => resolve({ code, out, err }));
});

test('two installs started at once, from two npm caches, leave one whole install', async () => {
  for (let round = 1; round <= 2; round += 1) {
    const box = sandbox();
    const w = where(box);
    const copies = [npxCopy(box, 'aaaaaaaaaaaaaaaa'), npxCopy(box, 'bbbbbbbbbbbbbbbb')];
    const results = await Promise.all(copies.map((npx) => done(spawn(process.execPath, [npx.bin, 'install', '--no-unslop'], { env: { ...process.env, ...box.env }, cwd: box.project }))));
    for (const result of results) assert.equal(result.code, 0, `round ${round}: ${result.out}${result.err}`);
    assert.deepEqual(list(w.home).filter((name) => /^pkg\.|\.lock/.test(name)), [], 'no half made copy and no lock is left');
    assert.ok(fs.existsSync(path.join(w.copy, 'lib', 'commands', 'install.mjs')));
    const checks = JSON.parse(cli(['doctor', '--json'], { env: box.env, bin: path.join(w.copy, 'bin', '100x.mjs') }).out);
    assert.deepEqual(checks.filter((c) => c.status === 'fail'), []);
    box.cleanup();
  }
});

test('the install lock waits for a run that is there, takes over one that is gone, and gives up the home it made when nothing came into it', () => {
  const box = sandbox();
  const home = path.join(box.home, 'made-here', '.100x');
  const said = mock.method(console, 'error', () => {});
  try {
    const first = lockInstall(home);
    assert.deepEqual(first.made, [home], 'the lock made the home folder, so the copy records it');
    assert.equal(fs.readFileSync(path.join(home, 'install.lock', 'pid'), 'utf8'), String(process.pid));
    assert.throws(() => lockInstall(home, { waitMs: 600 }), /another 100x install has held \S+install\.lock for \d+ seconds \(process \d+\)\. If none is running, remove that folder and run again\./);
    assert.match(said.mock.calls[0].arguments[0], /^Another 100x install is running \(process \d+\)\. Waiting for it to finish\.$/);
    first.release();
    assert.ok(!fs.existsSync(home), 'a home that the lock made and the copy did not use is not left empty');

    // A process that has ended, the way a crash or Ctrl-C leaves its lock.
    const ended = spawnSync(process.execPath, ['-e', '']);
    fs.mkdirSync(path.join(home, 'install.lock'), { recursive: true });
    fs.writeFileSync(path.join(home, 'install.lock', 'pid'), String(ended.pid));
    const second = lockInstall(home, { waitMs: 600 });
    assert.deepEqual(second.made, [], 'the home was there already');
    assert.equal(fs.readFileSync(path.join(home, 'install.lock', 'pid'), 'utf8'), String(process.pid));
    second.release();
    assert.deepEqual(list(home), [], 'the lock folder is gone');

    // A lock whose number cannot be read is not known to be over, however old it is, so it is waited for and left where it is.
    const old = new Date(Date.now() - 60_000);
    fs.mkdirSync(path.join(home, 'install.lock', 'pid'), { recursive: true });
    fs.utimesSync(path.join(home, 'install.lock'), old, old);
    assert.throws(() => lockInstall(home, { waitMs: 600 }), /remove that folder and run again/);
    assert.ok(fs.existsSync(path.join(home, 'install.lock', 'pid')), 'the lock was not taken over');
    fs.rmSync(path.join(home, 'install.lock'), { recursive: true });

    // A lock that has no number and is old is one a crash left, and is taken.
    fs.mkdirSync(path.join(home, 'install.lock'), { recursive: true });
    fs.utimesSync(path.join(home, 'install.lock'), old, old);
    lockInstall(home, { waitMs: 600 }).release();
    assert.deepEqual(list(home), [], 'the lock folder is gone');
  } finally {
    said.mock.restore();
  }
  box.cleanup();
});

test('a run that stopped between the two renames is put right by the next one', () => {
  const box = sandbox();
  const npx = npxCopy(box);
  const w = where(box);
  run(box, npx);
  fs.renameSync(w.copy, `${w.copy}.old-4242`);
  fs.mkdirSync(`${w.copy}.new-4242`);
  fs.writeFileSync(path.join(`${w.copy}.new-4242`, 'half.txt'), 'half a copy\n');
  const next = run(box, npx, '--json');
  assert.equal(next.code, 0, next.err);
  assert.equal(events(next)[0].status, 'unchanged', 'the old copy was put back, and it is the same package');
  assert.deepEqual(list(w.home).filter((name) => /^pkg/.test(name)), ['pkg']);
  box.cleanup();
});

test('a real npm exec of the packed package installs it, and the install outlives npm\'s cache', { skip: WINDOWS ? 'npm exec unpacks differently on Windows, which was not measured' : false }, () => {
  const box = sandbox();
  const packed = runProgram('npm', ['pack', '--pack-destination', box.dir, '--ignore-scripts', '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const tarball = path.join(box.dir, JSON.parse(packed.stdout)[0].filename);
  const cache = path.join(box.dir, 'npm-cache');
  const env = { ...process.env, ...box.env, npm_config_cache: cache, npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };
  const w = where(box);
  const exec = runProgram('npm', ['exec', '--offline', '--yes', `--package=${tarball}`, '--', '100x', 'install'], { encoding: 'utf8', env, cwd: box.project });
  assert.equal(exec.status, 0, exec.stdout + exec.stderr);
  assert.match(exec.stdout, /^copy {3}created /m);
  assert.ok(fs.readdirSync(path.join(cache, '_npx')).length >= 1, 'npm did unpack the package into its npx folder');
  for (const name of SKILLS) assert.ok(inside(path.join(w.skills, name), w.copy), `${name} points into the copy`);

  fs.rmSync(path.join(cache, '_npx'), { recursive: true, force: true });
  for (const name of SKILLS) assert.ok(fs.existsSync(path.join(w.skills, name, 'SKILL.md')), `${name} resolves once npm's cache is gone`);
  const version = runProgram(path.join(w.bin, '100x'), ['version'], { encoding: 'utf8', env: { ...process.env, ...box.env } });
  assert.equal(version.status, 0, version.stderr);
  assert.ok(version.stdout.trim().startsWith(pkg.version));
  const doctor = runProgram(path.join(w.bin, '100x'), ['doctor', '--json'], { encoding: 'utf8', env: { ...process.env, ...box.env } });
  assert.deepEqual(JSON.parse(doctor.stdout).filter((c) => c.status === 'fail'), []);

  // A second npx run, in an npm cache of its own as a newer npx run would use, changes nothing.
  const second = runProgram('npm', ['exec', '--offline', '--yes', `--package=${tarball}`, '--', '100x', 'install', '--json'], { encoding: 'utf8', env: { ...env, npm_config_cache: path.join(box.dir, 'npm-cache-2') }, cwd: box.project });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.deepEqual([...new Set(JSON.parse(second.stdout).events.filter((e) => e.kind !== 'path').map((e) => e.status))], ['unchanged']);
  box.cleanup();
});
