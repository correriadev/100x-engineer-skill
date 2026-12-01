import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CliError, plainMessage } from './errors.mjs';
import { posix, REPO_ROOT } from './paths.mjs';

// `npx` unpacks a package into <npm cache>/_npx/<hash>/node_modules/<name> for one run. That folder is npm's private cache. `rm -rf ~/.npm`,
// a cleaner app or a fresh container removes it, and every link into it dangles. A clone and `npm install -g` are not there, and `pnpm dlx`
// runs the code from pnpm's own store, so those keep linking to where they are and `--copy` covers the other launchers.
const LAUNCHER_CACHE = /[\\/]_npx[\\/][^\\/]+[\\/]node_modules[\\/]/;
export const inLauncherCache = (root = REPO_ROOT) => LAUNCHER_CACHE.test(root);

// Where the copy lives: in the 100x home folder, which `X100_HOME` moves.
export const copyDir = (home) => path.join(home, 'pkg');

const SKIP = new Set(['.DS_Store', 'node_modules', '.git']);

const lstat = (p) => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};

function walk(root, rel, out) {
  if (!fs.statSync(path.join(root, rel)).isDirectory()) {
    out.push(rel);
    return;
  }
  for (const name of fs.readdirSync(path.join(root, rel)).sort()) if (!SKIP.has(name)) walk(root, path.join(rel, name), out);
}

// What npm would publish from this folder: package.json, the README, the LICENSE and each path of `files`. The same list is copied and hashed,
// so a copy from a clone is the package and not the clone's tests, benchmarks and pictures.
export function packageFiles(root) {
  const { files = [] } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const found = [];
  for (const entry of ['package.json', 'README.md', 'LICENSE', ...files]) if (fs.existsSync(path.join(root, entry))) walk(root, entry, found);
  return [...new Set(found)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function packageHash(root) {
  const hash = crypto.createHash('sha256');
  for (const rel of packageFiles(root)) hash.update(`${posix(rel)}\0`).update(fs.readFileSync(path.join(root, rel))).update('\0');
  return hash.digest('hex');
}

function sameFolder(a, b) {
  try {
    return fs.realpathSync.native(a) === fs.realpathSync.native(b);
  } catch {
    return false;
  }
}

// True when this code is the copy in that home folder, so there is nothing to copy and the install can run as it is.
export const runsFromCopy = (home, root = REPO_ROOT) => sameFolder(copyDir(home), root);

function sameFiles(a, b) {
  try {
    return packageHash(a) === packageHash(b);
  } catch {
    return false;
  }
}

// A run that stopped between the two renames of a swap leaves no `pkg` and the old one beside it. Put it back, and drop what a copy left half made.
function recover(home) {
  const dir = copyDir(home);
  for (const name of fs.readdirSync(home).filter((entry) => /^pkg\.(new|old)-/.test(entry)).sort()) {
    const leftover = path.join(home, name);
    if (name.startsWith('pkg.old-') && !fs.existsSync(dir)) fs.renameSync(leftover, dir);
    else fs.rmSync(leftover, { recursive: true, force: true });
  }
}

// The hash folder of npm's cache says nothing to the person reading the line, so it is not printed.
const named = (from) => (inLauncherCache(from) ? "the package in npm's npx cache" : from);

// Where the 100x home folder is meant to be must not be a file.
function assertHome(home) {
  if (lstat(home) && !fs.statSync(home).isDirectory()) throw new CliError(`${home} is a file, so the 100x home folder cannot be made there. Move it aside, or name another folder with --home.`);
}

const failure = (dir, error) => new CliError(`could not copy the package to ${dir}: ${plainMessage(error).replace(/\.?$/, '.')} The install that was there is untouched.`);

// Copies the package into <home>/pkg, as a new folder that is swapped in so `pkg` is the old package or the new one and never half of either.
// Returns the event to show and the folders this made, which the install record keeps so that uninstall gives them back.
export function copyPackage({ home, from = REPO_ROOT, dryRun = false, made: madeBefore = [] }) {
  const dir = copyDir(home);
  const event = (status, detail) => ({ kind: 'copy', status, path: dir, detail });
  assertHome(home);
  if (!dryRun && fs.existsSync(home)) recover(home);
  const state = lstat(dir);
  if (state?.isSymbolicLink()) throw new CliError(`${dir} is a symbolic link, so the package would be copied through it. Remove the link and run again.`);
  if (state && !state.isDirectory()) throw new CliError(`${dir} is a file, so the package cannot be copied there. Move it aside and run again.`);
  if (state && sameFolder(dir, from)) return { event: event('unchanged', 'this is the copy that is running'), made: madeBefore };
  if (state && sameFiles(dir, from)) return { event: event('unchanged', `the same files as ${named(from)}`), made: madeBefore };
  if (dryRun) return { event: event(state ? 'would update' : 'would create', `a copy of ${named(from)}, so the links do not depend on it`), made: [] };

  const made = [...madeBefore];
  if (!fs.existsSync(home)) {
    fs.mkdirSync(home, { recursive: true });
    made.push(home);
  }
  const fresh = `${dir}.new-${process.pid}`;
  try {
    for (const rel of packageFiles(from)) {
      fs.mkdirSync(path.dirname(path.join(fresh, rel)), { recursive: true });
      fs.copyFileSync(path.join(from, rel), path.join(fresh, rel));
    }
  } catch (error) {
    fs.rmSync(fresh, { recursive: true, force: true });
    throw failure(dir, error);
  }
  const old = `${dir}.old-${process.pid}`;
  const replacing = fs.existsSync(dir);
  try {
    if (replacing) fs.renameSync(dir, old);
    try {
      fs.renameSync(fresh, dir);
    } catch (error) {
      if (replacing) fs.renameSync(old, dir);
      throw error;
    }
  } catch (error) {
    fs.rmSync(fresh, { recursive: true, force: true });
    throw failure(dir, error);
  }
  if (replacing) fs.rmSync(old, { recursive: true, force: true });
  return { event: event(replacing ? 'updated' : 'created', `a copy of ${named(from)}, so the links do not depend on it`), made };
}

const LOCK = 'install.lock';
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Who holds the lock, and whether that is over: its process is gone, or it never wrote its number and has been there for ten seconds.
// Only a missing number says that the holder has not written it yet. A number that cannot be read says nothing, so that lock is waited for and not taken.
function holder(lock) {
  let pid = null;
  let unreadable = false;
  try {
    pid = Number.parseInt(fs.readFileSync(path.join(lock, 'pid'), 'utf8'), 10) || null;
  } catch (error) {
    // ENOENT: made a moment ago and not written yet, or left by a crash before it was
    unreadable = error.code !== 'ENOENT';
  }
  const age = Date.now() - (lstat(lock)?.mtimeMs ?? Date.now());
  return { pid, stale: pid ? !alive(pid) : !unreadable && age > 10_000 };
}

// Two installs at once would each clear the other's half made copy, and one would import from a folder that the other was swapping. So the copy and the install
// that follows it run one at a time. The lock is a folder, because only one process can make it. Returns what the lock made (the home folder, when it was not there)
// and how to give it up. A holder that is gone is taken over, so a crash or Ctrl-C costs the next run nothing.
export function lockInstall(home, { waitMs = 120_000 } = {}) {
  assertHome(home);
  const made = [];
  if (!fs.existsSync(home)) {
    fs.mkdirSync(home, { recursive: true });
    made.push(home);
  }
  const lock = path.join(home, LOCK);
  const started = Date.now();
  let said = false;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      return {
        made,
        release: () => {
          fs.rmSync(lock, { recursive: true, force: true });
          // A home folder that this made and that nothing came into, because the copy failed, is not left behind. rmdir takes an empty folder and nothing else.
          for (const dir of made) {
            try {
              fs.rmdirSync(dir);
            } catch {
              // it has the install in it
            }
          }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw new CliError(`could not start the install in ${home}: ${plainMessage(error).replace(/\.?$/, '.')} Nothing was changed. Name another folder with --home.`);
    }
    const owner = holder(lock);
    if (owner.stale) {
      // Renamed away first, so of two runs that find the same dead lock only one removes it.
      const away = `${lock}.stale-${process.pid}`;
      try {
        fs.renameSync(lock, away);
        fs.rmSync(away, { recursive: true, force: true });
      } catch {
        // the other run took it
      }
      continue;
    }
    if (Date.now() - started > waitMs) throw new CliError(`another 100x install has held ${lock} for ${Math.round(waitMs / 1000)} seconds (process ${owner.pid ?? 'unknown'}). If none is running, remove that folder and run again.`);
    if (!said) {
      console.error(`Another 100x install is running${owner.pid ? ` (process ${owner.pid})` : ''}. Waiting for it to finish.`);
      said = true;
    }
    sleep(200);
  }
}

// Uninstall takes the copy away when this install made it. The record is a file the owner can edit, so it is only believed for the one path this makes.
export function removeCopy({ recorded, home, dryRun = false }) {
  const dir = copyDir(home);
  const event = (status, detail = '') => ({ kind: 'copy', status, path: recorded, detail });
  if (path.resolve(recorded) !== path.resolve(dir)) return event('kept', `the record names it, but this install only makes ${dir}`);
  const state = lstat(dir);
  if (!state) return event('gone');
  if (state.isSymbolicLink() || !state.isDirectory()) return event('kept', 'is not a folder this install made');
  if (!dryRun) fs.rmSync(dir, { recursive: true, force: true });
  return event(dryRun ? 'would remove' : 'removed');
}
