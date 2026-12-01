#!/usr/bin/env node
// Install lifecycle check for `100x install` run from npm's npx cache. It runs the real command, not a model of it.
//
//   node verify/lifecycle.mjs [--depth 3] [--steps a,b,c] [--property <id>] [--fresh] [--keep]
//
// What it does. It builds two versions of this package (v1 and v2, the repo's own files plus a marker file), lays them out in a
// fake npm cache the way npx does, and runs every sequence of up to DEPTH steps from an empty home folder, each step being a real
// `100x install ...` process or the deletion of the cache. After every step it looks at the whole home folder and judges the
// properties below. A step starts from a copy of the folder left by the step before it, so no sequence is replayed from scratch.
//
// The properties. Each one is a check of a state the code leaves, never a copy of the code's own logic.
//   survives-wipe          every link the install recorded resolves after any step, and after the npx folder is deleted the linked
//                          `100x doctor` still runs and has no `fail`.
//   no-cache-links         nothing the install made (links, record, repo file) names npm's npx folder.
//   links-into-copy        after a copy install that finished, every recorded link, followed to its end, lands in <home>/pkg, and pkg is exactly the
//                          package that was installed.
//   copy-whole             pkg is, in every file, one of the two package versions, with no half made folder or lock beside it, and
//                          the install record names pkg exactly when pkg exists.
//   clone-leaves-pkg       a plain install from a clone changes nothing inside pkg.
//   dry-run-writes-nothing a dry run, of an install or of an uninstall, leaves the home folder as it was, down to every file's bytes.
//   rerun-changes-nothing  the same install run twice in a row changes nothing the second time.
//   uninstall-restores     an uninstall that finished leaves no file and no link in the home folder, except the links of an earlier
//                          install that it gives back, and it gives back every one.
//   keeps-owners-files     the owner's own files (a skill, a tool in ~/.local/bin, a note, and the runs the owner made in the home
//                          folder) are never edited or deleted by any step, uninstall included.
//   writes-only-its-roots  nothing is written outside ~/.100x, ~/.agents and ~/.local, nothing into npm's npx folder and nothing
//                          into the folder the command was run from.
//   failed-copy-leaves-old-install  a copy that fails (a file of the package cannot be read) exits 1 and leaves the home folder as it was.
//   uninstall-twice-changes-nothing  a second uninstall right after a first changes nothing and exits 0.
//   ends-honestly          every step ends within a minute with exit 0 or 1, with no message meant for the program's maker (a stack trace, a runtime error,
//                          an errno code), and says something when it exits 1.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const arg = (name, fallback) => { const at = process.argv.indexOf('--' + name); return at === -1 ? fallback : process.argv[at + 1]; };
const flag = (name) => process.argv.includes('--' + name);
const DEPTH = Number(arg('depth', 3));
const LIMIT_MS = 60_000;
// What a runtime says about its own failure. A message made for the person installing has none of these.
const MAKERS_MESSAGE = /Cannot read propert|is not a function|is not defined|is not iterable|Cannot find module|\bundefined\b|\[object Object\]|\b(TypeError|ReferenceError|RangeError|SyntaxError)\b|\bE[A-Z]{3,}\b/;
const NPM_CACHE = /[\\/]_npx[\\/]/;
const PKG = '.100x/pkg';
const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const PROPERTIES = ['survives-wipe', 'no-cache-links', 'links-into-copy', 'copy-whole', 'clone-leaves-pkg', 'dry-run-writes-nothing', 'rerun-changes-nothing', 'uninstall-restores', 'keeps-owners-files', 'writes-only-its-roots', 'failed-copy-leaves-old-install', 'uninstall-twice-changes-nothing', 'ends-honestly'];
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
// What the owner has before any install, and what the owner makes in the home folder by using it. Nothing the install does may touch these.
const OWNER = { '.agents/skills/my-own-skill/SKILL.md': 'my own skill\n', '.local/bin/my-tool': '#!/bin/sh\necho mine\n', 'notes.txt': 'owner notes\n' };
const isOwners = (name) => name in OWNER || name.startsWith('.100x/runs/') || ['.agents/skills/my-own-skill', '.local/bin', '.agents', '.agents/skills', '.local', '.100x', '.100x/runs'].includes(name);
const ASSUMES = [
  'one user on one machine, one install at a time (two at once is the lock, which a test covers)',
  'the package is this repo\'s own files in two versions, v1 and v2, and the clone is v1; both are laid out as npx lays them out',
  'no crash between the two renames of a swap (a test covers it)',
  'macOS or Linux paths, no Windows',
  'the owner changes nothing in the home folder while a step runs, and the folder run from stays empty',
];

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });

// Every entry under root as relative path -> 'd', 'l:<target>' or 'f:<sha256>'. Links are read, never followed.
// The record's own timestamp is not a change a person would call one, so it is left out of that file's hash here. A dry run is held to the record's raw bytes, which observe keeps.
function walkTree(root, base = root, map = new Map()) {
  if (!fs.existsSync(root)) return map;
  for (const name of fs.readdirSync(root).sort()) {
    const abs = path.join(root, name);
    const rel = path.relative(base, abs).split(path.sep).join('/');
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) map.set(rel, 'l:' + fs.readlinkSync(abs));
    else if (stat.isDirectory()) { map.set(rel, 'd'); walkTree(abs, base, map); }
    else if (rel === '.100x/install.json') {
      const record = JSON.parse(fs.readFileSync(abs, 'utf8'));
      delete record.installedAt;
      map.set(rel, 'f:' + sha(JSON.stringify(record)));
    } else {
      try { map.set(rel, 'f:' + sha(fs.readFileSync(abs))); } catch { map.set(rel, 'f:unreadable'); }
    }
  }
  return map;
}
const key = (map) => JSON.stringify([...map]);
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const differences = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name)).sort(byCode);
const some = (names) => names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
const under = (map, prefix) => new Map([...map].filter(([name]) => name.startsWith(prefix + '/')).map(([name, value]) => [name.slice(prefix.length + 1), value]));

function makeSource(dest, marker) {
  for (const entry of ['package.json', 'README.md', 'LICENSE', ...pkgJson.files]) {
    if (!fs.existsSync(path.join(ROOT, entry))) continue;
    fs.mkdirSync(path.dirname(path.join(dest, entry)), { recursive: true });
    copy(path.join(ROOT, entry), path.join(dest, entry));
  }
  fs.writeFileSync(path.join(dest, 'lib', `zz-${marker}-only.txt`), `${marker}\n`);
}

// ---- The steps. Each one is a real process, or the one thing the owner does to the machine. ----
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(X100_|npm_)/.test(name)));
function run(c, bin, args) {
  const started = Date.now();
  const watched = () => [walkTree(c.cache), walkTree(c.project)];
  const before = watched();
  const result = spawnSync(process.execPath, [bin, ...args], { cwd: c.project, env: { ...cleanEnv(), ...c.env }, encoding: 'utf8', timeout: LIMIT_MS, killSignal: 'SIGKILL' });
  const after = watched();
  const touched = [...differences(before[0], after[0]).map((name) => `npm cache/${name}`), ...differences(before[1], after[1]).map((name) => `the folder run from/${name}`)];
  return { code: result.status, signal: result.signal, out: result.stdout ?? '', err: result.stderr ?? '', ms: Date.now() - started, touched };
}
// npx unpacks each package version into its own hash folder of the npm cache.
function stage(c, version) {
  const dir = path.join(c.cache, '_npx', `hash-${version}`, 'node_modules', pkgJson.name);
  fs.rmSync(dir, { recursive: true, force: true });
  copy(path.join(c.fx, 'src', version), dir);
  return path.join(dir, 'bin', '100x.mjs');
}
const cloneBin = (c) => path.join(c.fx, 'clone', 'bin', '100x.mjs');
const linkedBin = (c) => [path.join(c.home, '.local', 'bin', '100x'), path.join(c.home, '.100x', 'bin', '100x')].find((file) => fs.existsSync(file));
const STEPS = {
  'npx-v1': (c) => run(c, stage(c, 'v1'), ['install']),
  'npx-v2': (c) => run(c, stage(c, 'v2'), ['install']),
  'npx-v2-force': (c) => run(c, stage(c, 'v2'), ['install', '--force']),
  clone: (c) => run(c, cloneBin(c), ['install']),
  copy: (c) => run(c, cloneBin(c), ['install', '--copy']),
  'dry-npx-v2': (c) => run(c, stage(c, 'v2'), ['install', '--dry-run']),
  'npx-v2-unreadable': (c) => {
    const bin = stage(c, 'v2');
    const file = path.join(path.dirname(path.dirname(bin)), 'lib', 'zz-v2-only.txt');
    fs.chmodSync(file, 0o000);
    try { return run(c, bin, ['install']); } finally { fs.chmodSync(file, 0o600); }
  },
  use: (c) => {
    fs.mkdirSync(path.join(c.home, '.100x', 'runs', 'r1'), { recursive: true });
    fs.writeFileSync(path.join(c.home, '.100x', 'runs', 'r1', 'notes.txt'), 'the owner made this run\n');
    return { code: 0, signal: null, out: '', err: '', ms: 0 };
  },
  wipe: (c) => { fs.rmSync(c.cache, { recursive: true, force: true }); fs.mkdirSync(c.cache, { recursive: true }); return { code: 0, signal: null, out: '', err: '', ms: 0 }; },
  uninstall: (c) => run(c, linkedBin(c) ?? cloneBin(c), ['install', '--uninstall']),
  // The owner deleted pkg by hand, or a crash lost it, and runs the install line again.
  'repair-npx-v2': (c) => {
    fs.rmSync(path.join(c.home, '.100x', 'pkg'), { recursive: true, force: true });
    return run(c, stage(c, 'v2'), ['install']);
  },
  'dry-uninstall': (c) => run(c, linkedBin(c) ?? cloneBin(c), ['install', '--uninstall', '--dry-run']),
};
const COPYING = { 'npx-v1': 'v1', 'npx-v2': 'v2', 'npx-v2-force': 'v2', 'repair-npx-v2': 'v2', copy: 'v1' };
const REPEATABLE = new Set(['npx-v1', 'npx-v2', 'npx-v2-force', 'clone', 'copy']);

function observe(c) {
  const tree = walkTree(c.home);
  const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
  const record = read(path.join(c.home, '.100x', 'install.json'));
  return { tree, record: record === null ? null : JSON.parse(record), recordText: record, repo: read(path.join(c.home, '.100x', 'repo')) };
}

// ---- The judging. ----
function newTally() {
  return Object.fromEntries(PROPERTIES.map((id) => [id, { count: 0, fails: [], more: 0, doctors: 0 }]));
}
function judge(c, tally, at, prev, now, step, result, before) {
  const count = (id) => { tally[id].count += 1; };
  const fail = (id, message) => { if (tally[id].fails.length < 3) tally[id].fails.push({ at, message }); else tally[id].more += 1; };
  const pkgAbs = path.join(c.home, '.100x', 'pkg');
  const pkgNow = under(now.tree, PKG);
  const which = ['v1', 'v2'].find((version) => key(pkgNow) === key(c.sources[version])) ?? null;
  const pkgExists = now.tree.has(PKG);
  const said = result.out + result.err;

  count('keeps-owners-files');
  for (const name of Object.keys(OWNER)) if (now.tree.get(name) !== c.ownerHash[name]) fail('keeps-owners-files', `${step} changed or removed the owner's ${name}`);
  for (const [name, value] of prev.tree) if (name.startsWith('.100x/runs/') && value.startsWith('f:') && now.tree.get(name) !== value) fail('keeps-owners-files', `${step} changed or removed the owner's run file ${name}`);

  count('writes-only-its-roots');
  const outside = [...now.tree.keys()].filter((name) => !/^(\.100x|\.agents|\.local)(\/|$)/.test(name) && !(name in OWNER));
  if (outside.length || result.touched?.length) fail('writes-only-its-roots', `${step} wrote ${some([...outside, ...(result.touched ?? [])])}, which is outside the install's folders`);

  if (step === 'npx-v2-unreadable') {
    count('failed-copy-leaves-old-install');
    const changed = differences(prev.tree, now.tree);
    if (result.code === 0) fail('failed-copy-leaves-old-install', 'the install said it finished and a file of the package could not be read');
    else if (result.code !== 1) fail('failed-copy-leaves-old-install', `a copy that failed exited ${result.code}, not 1`);
    else if (changed.length) fail('failed-copy-leaves-old-install', `a copy that failed changed ${some(changed)}`);
  }

  if (step === 'uninstall' && before.step === 'uninstall' && before.code === 0) {
    count('uninstall-twice-changes-nothing');
    const changed = differences(prev.tree, now.tree);
    if (result.code !== 0) fail('uninstall-twice-changes-nothing', `the second uninstall exited ${result.code}: ${said.trim().split('\n')[0]}`);
    else if (changed.length) fail('uninstall-twice-changes-nothing', `the second uninstall changed ${some(changed)}`);
  }

  count('ends-honestly');
  if (result.signal || result.code === null) fail('ends-honestly', `${step} did not end within ${LIMIT_MS / 1000} s`);
  else if (result.code !== 0 && result.code !== 1) fail('ends-honestly', `${step} exited ${result.code}`);
  // The command prints `100x: <message>` for any error, so a message the runtime wrote for the program's maker is told by its shape.
  const lines = said.split('\n');
  const trace = lines.find((line) => /^\s+at /.test(line) && /file:\/\/|node:internal/.test(line)) ?? lines.find((line) => MAKERS_MESSAGE.test(line));
  if (trace) fail('ends-honestly', `${step} printed what is meant for the program's maker: ${trace.trim().slice(0, 140)}`);
  if (result.code === 1 && !said.trim()) fail('ends-honestly', `${step} exited 1 and said nothing`);

  count('no-cache-links');
  const named = [...now.tree].filter(([, value]) => value.startsWith('l:') && NPM_CACHE.test(value)).map(([name, value]) => `${name} -> ${value.slice(2)}`);
  if (now.record && NPM_CACHE.test(JSON.stringify(now.record))) named.push('install.json');
  if (now.repo && NPM_CACHE.test(now.repo)) named.push('repo file');
  if (named.length) fail('no-cache-links', `${some(named)} name npm's npx folder`);

  if (now.record) {
    count('survives-wipe');
    const dangling = (now.record.links ?? []).filter((link) => !fs.existsSync(link.path)).map((link) => link.path.replace(c.home, '~'));
    if (dangling.length) fail('survives-wipe', `${dangling.length} recorded links do not resolve: ${some(dangling)}`);
    if (step === 'wipe' && linkedBin(c)) {
      tally['survives-wipe'].doctors += 1;
      const doctor = run(c, linkedBin(c), ['doctor', '--json']);
      let checks = null;
      try { checks = JSON.parse(doctor.out); } catch { /* reported below */ }
      if (!checks) fail('survives-wipe', `the linked 100x doctor printed no result (exit ${doctor.code}): ${(doctor.out + doctor.err).trim().slice(0, 140)}`);
      else if (checks.some((check) => check.status === 'fail')) fail('survives-wipe', `doctor from the linked command has fail rows after the wipe: ${some(checks.filter((check) => check.status === 'fail').map((check) => check.name))}`);
    }
  }

  if (step.startsWith('dry-')) {
    count('dry-run-writes-nothing');
    const changed = differences(prev.tree, now.tree);
    if (prev.recordText !== now.recordText) changed.push('.100x/install.json (its bytes)');
    if (changed.length) fail('dry-run-writes-nothing', `a dry run changed ${some(changed)}`);
  }

  if (step === before.step && REPEATABLE.has(step) && before.code === 0) {
    count('rerun-changes-nothing');
    const changed = differences(prev.tree, now.tree);
    if (changed.length) fail('rerun-changes-nothing', `the second ${step} changed ${some(changed)}`);
  }

  count('copy-whole');
  const stray = [...now.tree.keys()].filter((name) => /^\.100x\/(pkg\.(new|old)-|install\.lock)/.test(name));
  if (stray.length) fail('copy-whole', `${some(stray)} was left beside pkg`);
  if (pkgExists) {
    if (!which) fail('copy-whole', `pkg is not a whole copy of v1 or of v2: ${some(differences(pkgNow, c.sources.v2))} differ from v2`);
    if (!now.record) fail('copy-whole', 'pkg is there and there is no install record that names it');
    else if (now.record.package !== pkgAbs) fail('copy-whole', `pkg is there and the install record says package is ${now.record.package ?? 'nothing'}`);
  } else if (now.record?.package) fail('copy-whole', `the install record names ${now.record.package} and it is not there`);

  if (step in COPYING && result.code === 0) {
    count('links-into-copy');
    const ends = (link) => { try { return fs.realpathSync(link.path); } catch { return ''; } };
    const outside = (now.record?.links ?? []).filter((link) => !ends(link).startsWith(fs.realpathSync(c.home) + path.sep + path.join('.100x', 'pkg') + path.sep)).map((link) => link.path.replace(c.home, '~'));
    if (!now.record) fail('links-into-copy', `${step} finished and left no install record`);
    else if (outside.length) fail('links-into-copy', `${step} finished and ${outside.length} links do not point into pkg: ${some(outside)}`);
    if (which !== COPYING[step]) fail('links-into-copy', `${step} finished and pkg is ${which ?? 'not a whole package'}, not ${COPYING[step]}`);
  }

  if (step === 'clone') {
    count('clone-leaves-pkg');
    const changed = differences(under(prev.tree, PKG), pkgNow);
    if (pkgExists !== prev.tree.has(PKG) || changed.length) fail('clone-leaves-pkg', `a plain clone install changed pkg: ${some(changed.length ? changed : ['pkg itself'])}`);
  }

  if (step === 'uninstall') {
    count('uninstall-restores');
    // The one thing uninstall may leave is a link it gives back: the link the owner had before the install replaced it.
    const given = new Map((prev.record?.links ?? []).filter((link) => link.replaced && fs.existsSync(link.replaced)).map((link) => [path.relative(c.home, link.path).split(path.sep).join('/'), 'l:' + link.replaced]));
    const left = [...now.tree].filter(([name, value]) => value !== 'd' && given.get(name) !== value && !isOwners(name)).map(([name]) => name);
    const notGiven = [...given].filter(([name, value]) => now.tree.get(name) !== value).map(([name]) => name);
    if (result.code !== 0) fail('uninstall-restores', `uninstall did not finish (exit ${result.code}): ${said.trim().split('\n')[0]}`);
    else if (left.length) fail('uninstall-restores', `uninstall finished and left ${left.length} files or links that are not its to give back: ${some(left)}`);
    else if (notGiven.length) fail('uninstall-restores', `uninstall finished and did not give back ${notGiven.length} links the owner had before: ${some(notGiven)}`);
  }
}

// ---- The search. Depth first, with the folder saved before each step and put back after its subtree. ----
function explore(c, tally, names, prev, path_, before, depth, counters, only) {
  if (depth === DEPTH) return;
  const saved = path.join(c.work, `saved-${depth}`);
  fs.rmSync(saved, { recursive: true, force: true });
  copy(c.box, saved);
  for (const step of only ?? names) {
    const result = STEPS[step](c);
    counters.steps += 1;
    const now = observe(c);
    const at = [...path_, step].join(' > ');
    judge(c, tally, at, prev, now, step, result, before);
    explore(c, tally, names, now, [...path_, step], { step, code: result.code }, depth + 1, counters, null);
    fs.rmSync(c.box, { recursive: true, force: true });
    copy(saved, c.box);
  }
  fs.rmSync(saved, { recursive: true, force: true });
}

function worker() {
  const fx = arg('fixture');
  const first = arg('worker');
  const names = arg('steps').split(',');
  const work = path.join(fx, `work-${first}`);
  const box = path.join(work, 'box');
  const home = path.join(box, 'home');
  const c = {
    fx, work, box, home,
    cache: path.join(box, 'npm-cache'),
    project: path.join(work, 'project'),
    env: { HOME: home, USERPROFILE: home, X100_HOME: path.join(home, '.100x'), X100_SKILLS_DIR: path.join(home, '.agents', 'skills') },
    sources: { v1: walkTree(path.join(fx, 'src', 'v1')), v2: walkTree(path.join(fx, 'src', 'v2')) },
  };
  for (const dir of [home, c.cache, c.project]) fs.mkdirSync(dir, { recursive: true });
  c.ownerHash = {};
  for (const [name, text] of Object.entries(OWNER)) {
    fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    fs.writeFileSync(path.join(home, name), text);
    c.ownerHash[name] = 'f:' + sha(text);
  }
  const tally = newTally();
  const counters = { steps: 0 };
  explore(c, tally, names, observe(c), [], { step: null, code: null }, 0, counters, [first]);
  process.stdout.write(JSON.stringify({ tally, steps: counters.steps }));
}

// The search takes minutes, and every property of the ledger is judged by the same search. So the result is kept in verify/.cache
// (not tracked), one file for each key, where the key is a hash of everything the search can see: the package files and this script. Any edit to either one
// runs the search again, and --fresh runs it again on request.
function cacheKey(names) {
  const hash = crypto.createHash('sha256');
  for (const entry of ['package.json', 'README.md', 'LICENSE', ...pkgJson.files, 'verify/lifecycle.mjs']) {
    const abs = path.join(ROOT, entry);
    if (!fs.existsSync(abs)) continue;
    if (fs.statSync(abs).isFile()) hash.update(`${entry}\0${fs.readFileSync(abs).toString('base64')}\0`);
    else for (const [name, value] of walkTree(abs)) hash.update(`${entry}/${name}\0${value}\0`);
  }
  return sha(hash.digest('hex') + `\0${DEPTH}\0${names.join(',')}`);
}

async function search(names) {
  const fx = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), '100x-lifecycle-'));
  const started = Date.now();
  try {
    makeSource(path.join(fx, 'src', 'v1'), 'v1');
    makeSource(path.join(fx, 'src', 'v2'), 'v2');
    copy(path.join(fx, 'src', 'v1'), path.join(fx, 'clone'));
    // A clone has more than the package: tests, a .git folder, installed modules, a .DS_Store. None of it may reach the copy.
    for (const [name, text] of [['test/a.test.mjs', 'x'], ['.git/HEAD', 'ref'], ['node_modules/x/index.js', 'x'], ['lib/node_modules/y/index.js', 'y'], ['lib/.DS_Store', 'z'], ['skills/.DS_Store', 'z'], ['benchmarks/big.txt', 'b']]) {
      fs.mkdirSync(path.dirname(path.join(fx, 'clone', name)), { recursive: true });
      fs.writeFileSync(path.join(fx, 'clone', name), text);
    }
    const total = newTally();
    let steps = 0;
    const parts = await Promise.all(names.map((name) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [SELF, '--worker', name, '--fixture', fx, '--steps', names.join(','), '--depth', String(DEPTH)], { stdio: ['ignore', 'pipe', 'inherit'] });
      let text = '';
      child.stdout.on('data', (chunk) => { text += chunk; });
      child.on('close', (code) => (code === 0 ? resolve(JSON.parse(text)) : reject(new Error(`the worker for ${name} stopped with exit ${code}`))));
    })));
    for (const part of parts) {
      steps += part.steps;
      for (const id of PROPERTIES) {
        const into = total[id];
        const from = part.tally[id];
        into.count += from.count;
        into.doctors += from.doctors;
        into.more += from.more + Math.max(0, from.fails.length + into.fails.length - 3);
        into.fails.push(...from.fails);
        into.fails = into.fails.slice(0, 3);
      }
    }
    return { total, steps, seconds: Math.round((Date.now() - started) / 100) / 10 };
  } finally {
    if (!flag('keep')) fs.rmSync(fx, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    else console.error(`kept ${fx}`);
  }
}

async function main() {
  const names = (arg('steps', Object.keys(STEPS).filter((name) => !(IS_ROOT && name === 'npx-v2-unreadable')).join(','))).split(',');
  for (const name of names) if (!STEPS[name]) { console.error(`no step called ${name}. The steps are ${Object.keys(STEPS).join(', ')}`); process.exit(2); }
  const only = arg('property');
  if (only && !PROPERTIES.includes(only)) { console.error(`no property called ${only}. The properties are ${PROPERTIES.join(', ')}`); process.exit(2); }
  const key = cacheKey(names);
  const file = path.join(ROOT, 'verify', '.cache', `lifecycle-${key.slice(0, 16)}.json`);
  let kept = null;
  try { kept = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* no kept result */ }
  const fresh = !flag('fresh') && kept?.key === key ? null : await search(names);
  if (fresh) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ key, at: new Date().toISOString(), ...fresh }));
  }
  const { total, steps, seconds, at } = fresh ?? kept;
  console.log(`Install lifecycle. ${names.length} steps (${names.join(', ')}), every sequence of up to ${DEPTH}, ${steps} real steps run in ${seconds} s${fresh ? '' : `, the result kept from ${at} for these exact files (--fresh runs the search again)`}.`);
  console.log(`BOUNDED. Sequences stop at ${DEPTH} steps, so a pass means no property broke in any of them, not that none can break in a longer one.`);
  for (const line of ASSUMES) console.log('  assumes ' + line);
  let bad = false;
  for (const id of PROPERTIES) {
    if (only && id !== only) continue;
    const t = total[id];
    const detail = id === 'survives-wipe' ? `${t.count} states with an install record, doctor run from the linked command in ${t.doctors} after a wipe` : `judged in ${t.count} states`;
    if (t.fails.length) {
      bad = true;
      const first = t.fails[0];
      console.log(`FAIL  ${id}. ${first.message}. After: ${first.at}.${t.fails.length + t.more > 1 ? ` ${t.fails.length + t.more - 1} more.` : ''}`);
    } else if (t.count === 0 && id === 'failed-copy-leaves-old-install' && IS_ROOT) {
      console.log(`skip  ${id}. running as root, where a file cannot be made unreadable, so this was not checked`);
    } else if (t.count === 0 || (id === 'survives-wipe' && t.doctors === 0)) {
      bad = true;
      console.log(`FAIL  ${id}. vacuous: no state in the search could show it, so nothing was checked`);
    } else console.log(`pass  ${id}. ${detail}, 0 failures`);
  }
  process.exitCode = bad ? 1 : 0;
}

if (arg('worker') !== undefined) worker();
else await main();
