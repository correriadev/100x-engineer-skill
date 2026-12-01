import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { formatCheck, repoSkills, runDoctor } from '../doctor.mjs';
import { APP_NAMES, appsHere, install, uninstall } from '../install.mjs';
import { LINK_NOTES } from '../links.mjs';
import { copyDir, copyPackage, inLauncherCache, lockInstall, runsFromCopy } from '../package-copy.mjs';
import { globalDir, REPO_ROOT } from '../paths.mjs';

const usage = `
100x install [--uninstall] [--force] [--dry-run] [--copy] [--no-unslop] [--no-bin] [--json] [--also claude,codex,opencode,pi,cursor]
             [--also-dir <dir>] [--unslop-text <dir>] [--bin-dir <dir>] [--home <dir>] [--skills-dir <dir>]

Links every skill of this repository into the agent skills folder (~/.agents/skills), links the pinned copy of
unslop-text that ships in vendor/, creates ~/.100x (CLI link, config.json, profile.md) and puts \`100x\` on
PATH through ~/.local/bin. From a clone, everything is a symlink or a small file, so a git pull there updates the install.
Safe to run again. Nothing outside these paths is touched, and a real folder or file is never replaced. A link you made
to your own copy of unslop-text is kept, unless you pass --force.
--unslop-text <dir> links that checkout's skills folder instead of the pinned copy.

An install that runs from npm's npx cache, a folder npm owns and that \`rm -rf ~/.npm\` empties, first copies the
package to ~/.100x/pkg and links from there. To update, run \`100x install --copy\` from the newer release.
--copy       do that from anywhere, for a launcher that is not npx (\`pnpm dlx\`, \`bunx\`, \`yarn dlx\`), or from a clone
--uninstall  remove only what this command made, read from ~/.100x/install.json. Files you edited stay.
--no-unslop  do not link unslop-text
--no-bin     do not put \`100x\` on PATH
--json       print the result as JSON
--also       link the skills into the folders of other agent apps as well, for apps that do not read ~/.agents/skills.
             Pi and Cursor read ~/.agents/skills already, so their own folder is only for an install that skips it.
--also-dir   link the skills into this skills folder as well. Repeat it, or separate the folders with commas, for an app
             whose folder is not in the list above
--force      replace a symlink that points somewhere else, and restore it on uninstall
--dry-run    print the plan and change nothing
`;

function print(result, json) {
  if (json) return console.log(JSON.stringify(result, null, 2));
  for (const e of result.events) console.log(`${e.kind.padEnd(5)}  ${e.status.padEnd(13)}  ${e.path}${e.detail ? `  ${e.detail}` : ''}`);
  for (const how of new Set(result.events.map((e) => e.how).filter(Boolean))) console.log(`\n${LINK_NOTES[how]}`);
  return undefined;
}

const names = (apps) => apps.map((app) => APP_NAMES[app]).join(' and ');

// The copy is made, so the rest runs from it. Its own modules read it, so the doctor, the version and the closing lines see the copy and not the cache.
async function fromCopy(home, argv, copy) {
  const entry = path.join(copyDir(home), 'lib', 'commands', 'install.mjs');
  return (await import(pathToFileURL(entry).href)).default.run(argv, { copy });
}
const UNINSTALLED = 'Uninstalled. Your data in the 100x home folder (runs, gallery, edited files) stays.';

// The lines a real install ends with. A dry run prints them too, marked as a preview, so what a stranger is told to trust shows the ending.
// How to call the skill is named only for the apps that are here or that this install just linked, so nobody is told to type what cannot work for them.
function installed(options, copied = false) {
  const slash = options.also.filter((app) => ['claude', 'cursor'].includes(app));
  const ways = slash.length ? [`\`/100x\` in ${names(slash)}`] : [];
  if (options.also.includes('pi')) ways.push('`/skill:100x` in Pi');
  const lines = [`Installed. Call the 100x skill with a brief in a new thread${ways.length ? `. ${ways.join(', ')}` : ' of your agent app'}.`];
  const modes = repoSkills().filter((name) => name.startsWith('100x-'));
  if (modes.length) lines.push(`The other modes are skills of their own, called the same way: ${modes.map((name) => `\`${name}\``).join(', ')}.`);
  const unlinked = appsHere().filter((app) => !options.also.includes(app));
  if (!unlinked.length && !ways.length) lines.push(`No agent app was found here. If yours does not read ~/.agents/skills, run \`100x install --also ${Object.keys(APP_NAMES).join(',')}\` to link the skills into its folder.`);
  if (unlinked.length) lines.push(`${names(unlinked)} ${unlinked.length === 1 ? 'is' : 'are'} on this machine and ${unlinked.length === 1 ? 'reads its' : 'read their'} own skills folder, not ~/.agents/skills. Run \`100x install --also ${unlinked.join(',')}\` to link the skills there too.`);
  if (copied) lines.push('To update, run `100x install --copy` from the newer release. Remove with `100x install --uninstall`.');
  return lines;
}

// A run that left links alone has not installed them, and saying "Installed." over a list of conflicts sends a stranger in a circle.
function unfinished(events) {
  const count = (status) => events.filter((e) => e.kind === 'link' && e.status === status).length;
  const [away, real] = [count('conflict'), count('blocked')];
  const lines = ['Not finished.'];
  if (away) lines.push(`Links that point somewhere else, such as a clone or an older install: ${away}. They were left as they were. Run the same command again with \`--force\` to point them here. \`--uninstall\` gives the old ones back.`);
  if (real) lines.push(`Real files or folders in the way: ${real}. They are never replaced, even with \`--force\`. Move them aside and run again.`);
  if (!away && !real) lines.push('The lines above say why.');
  return lines;
}

export default {
  name: 'install',
  summary: 'Link the skills, bootstrap ~/.100x and put 100x on PATH (or undo it).',
  usage,
  async run(argv, { copy } = {}) {
    const { values } = parseArgs({
      args: argv,
      options: {
        uninstall: { type: 'boolean' },
        force: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        copy: { type: 'boolean' },
        'no-unslop': { type: 'boolean' },
        'no-bin': { type: 'boolean' },
        json: { type: 'boolean' },
        'unslop-text': { type: 'string' },
        'bin-dir': { type: 'string' },
        home: { type: 'string' },
        'skills-dir': { type: 'string' },
        also: { type: 'string' },
        'also-dir': { type: 'string', multiple: true },
      },
    });
    const options = {
      force: values.force,
      dryRun: values['dry-run'],
      unslop: values['no-unslop'] ? false : undefined,
      unslopText: values['unslop-text'] ?? process.env.X100_UNSLOP_TEXT_REPO,
      binDir: values['no-bin'] ? false : values['bin-dir'],
      home: values.home,
      skills: values['skills-dir'],
      also: values.also ? values.also.split(',').map((app) => app.trim()).filter(Boolean) : [],
      alsoDirs: (values['also-dir'] ?? []).flatMap((dir) => dir.split(',')).map((dir) => dir.trim()).filter(Boolean),
    };
    const home = path.resolve(values.home ?? globalDir());
    const inCopy = runsFromCopy(home);
    const copying = !values.uninstall && !inCopy && (values.copy || inLauncherCache());
    if (copying && !values['dry-run']) {
      const lock = lockInstall(home);
      try {
        return await fromCopy(home, argv, copyPackage({ home, made: lock.made }));
      } finally {
        lock.release();
      }
    }
    // A dry run has no copy to run from, so it plans the links into the folder the copy would make, reading the files from here.
    const shown = copying ? copyPackage({ home, dryRun: true }) : copy;
    const result = values.uninstall ? uninstall(options) : install({ ...options, ...(copying ? { repo: copyDir(home), from: REPO_ROOT } : { madeDirs: copy?.made }) });
    if (shown) result.events.unshift(shown.event);
    print(result, values.json);
    if (!values.json) {
      if (result.dryRun) {
        const ending = values.uninstall ? [UNINSTALLED] : installed(options, Boolean(shown) || inCopy);
        console.log(`\nDry run. Nothing changed.\nA real ${values.uninstall ? 'uninstall' : 'install'} ends with ${values.uninstall ? 'this line' : 'a check of the result (it runs after the changes, so not now) and these lines'}:\n${ending.map((line) => `  ${line}`).join('\n')}`);
      } else if (values.uninstall) {
        // Nothing recorded means nothing was removed, and saying "Uninstalled." under that line would be false.
        if (result.events.some((event) => event.kind !== 'manifest')) console.log(`\n${UNINSTALLED}`);
      } else {
        process.env.X100_HOME = result.home;
        process.env.X100_SKILLS_DIR = result.skills;
        const checks = await runDoctor();
        console.log('\nDoctor');
        for (const c of checks) if (c.status !== 'ok') console.log(formatCheck(c));
        console.log(`${checks.filter((c) => c.status === 'ok').length} of ${checks.length} checks ok`);
        if (checks.some((c) => c.status === 'fail')) process.exitCode = 1;
        console.log(`\n${(result.ok ? installed(options, Boolean(shown) || inCopy) : unfinished(result.events)).join('\n')}`);
      }
    }
    if (!result.ok) process.exitCode = 1;
    return undefined;
  },
};
