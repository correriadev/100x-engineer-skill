// The trust badges under the `ci` badge of the README and of its 19 translations. Each badge here stands for a gate somebody has seen green
// on the upstream repository, so a badge is added in the change that shows the gate green, and never before. The copies are written from this list
// and never by hand, and test/trust-badges.test.mjs fails when one of them differs.
//
//   node scripts/trust-badges.mjs            write the badges into every copy
//   node scripts/trust-badges.mjs --check    say which copies differ, and exit 1 when one does
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wantsHelp } from './plain.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SLUG = 'DeadInternetStudios/100x-engineer-skill';

export const USAGE = `Usage: node scripts/trust-badges.mjs [--check]

Writes the trust badges under the ci badge of README.md and of every translation in i18n/.
With --check it changes nothing and prints the files that differ.
Exit 0: every copy has the badges, or they were just written. Exit 1: --check found a copy without them.`;

// The line the badges go under, the same line in every copy. A copy without it is a README this script does not know.
export const ANCHOR = '[![ci](';

// `alt` is the text a reader and a screen reader get. A line of a copy that starts with `[![<alt>](` is this badge, whatever the rest says.
export const BADGES = [
  {
    alt: 'Upstream OpenSSF Scorecard',
    markdown: `[![Upstream OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/${SLUG}/badge)](https://scorecard.dev/viewer/?uri=github.com/${SLUG})`,
  },
  {
    alt: 'Upstream CodeRabbit reviews',
    markdown: `[![Upstream CodeRabbit reviews](https://img.shields.io/coderabbit/prs/github/${SLUG}?labelColor=171717&color=FF570A&label=CodeRabbit+reviews)](https://coderabbit.ai)`,
  },
];

export const COPIES = [
  'README.md',
  ...fs.readdirSync(path.join(ROOT, 'i18n')).filter((name) => name.endsWith('.md')).sort().map((name) => path.join('i18n', name)),
];

const isBadge = (line, badge) => [badge.alt, badge.alt.replace(/^Upstream /, '')].some((alt) => line.startsWith(`[![${alt}](`));

// The text with exactly these badges, in this order, as the lines right under the ci badge. A badge that is somewhere else in the text
// moves there, so running it twice changes nothing. Throws when the text has no ci badge. Pure.
export function withBadges(text, badges = BADGES) {
  const kept = text.split('\n').filter((line) => !badges.some((badge) => isBadge(line, badge)));
  const at = kept.findIndex((line) => line.startsWith(ANCHOR));
  if (at < 0) throw new Error(`there is no line that starts with ${ANCHOR}, so there is nothing to put the badges under`);
  kept.splice(at + 1, 0, ...badges.map((badge) => badge.markdown));
  return kept.join('\n');
}

// Whether the text already has them. Pure.
export const holds = (text, badges = BADGES) => withBadges(text, badges) === text;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (wantsHelp(args)) {
    console.log(USAGE);
  } else {
    const stale = COPIES.filter((file) => !holds(fs.readFileSync(path.join(ROOT, file), 'utf8')));
    if (args.includes('--check')) {
      for (const file of stale) console.log(`${file} has not got the trust badges. Run node scripts/trust-badges.mjs`);
      process.exitCode = stale.length ? 1 : 0;
    } else {
      for (const file of stale) fs.writeFileSync(path.join(ROOT, file), withBadges(fs.readFileSync(path.join(ROOT, file), 'utf8')));
      console.log(`wrote the trust badges into ${stale.length} of ${COPIES.length} files`);
    }
  }
}
