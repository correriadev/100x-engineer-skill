#!/usr/bin/env node
// Reads what skills.sh says about this repository's skills (the audits of Gen Agent Trust Hub, Socket and Snyk), judges it against
// .github/skills-audit-policy.json, and can write the three badge files that the README reads.
//
//   node scripts/audit-status.mjs [--policy <file>] [--fixture <audits.json>] [--badges <dir>] [--now <iso time>]
//
// Exit 0: every required audit passes (or is pending, see below) and no skill is worse than its ceiling.
// Exit 1: a problem, listed one per line. Exit 2: the audits could not be read, which is not a verdict, so nothing is written to --badges.
// Exit 3: the command line was wrong. The first line printed is a headline (PASS, NOT VERIFIED, FAIL or OK) so that exit 0 is never read as "checked".
//
// Three rules keep the verdict honest.
//   1. Unknown is never a pass. A risk this script does not know, an audit that is missing and an entry it cannot read are all "unknown".
//   2. An audit older than the last commit that touched the skill says nothing about the skill as it is now. It is "pending", not pass and
//      not fail, shown as such on the badge, and it turns into a problem after `maxPendingDays` (skills.sh would then not be scanning us).
//   3. A skill is only held to what the policy says: `required` pairs must pass, every other pair must be no worse than its recorded ceiling.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from '../lib/proc.mjs';
import { plain, wantsHelp } from './plain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUDIT_URL = 'https://add-skill.vercel.sh/audit';
const DAY = 24 * 60 * 60 * 1000;

export const PARTNERS = { ath: 'Gen Agent Trust Hub', socket: 'Socket', snyk: 'Snyk' };
const POLICY_KEYS = ['source', 'maxPendingDays', 'required', 'ceiling'];
const VERDICT_RANK = { pass: 0, warn: 1, fail: 2, unknown: 3 };
const STATUS_RANK = { pass: 0, pending: 1, warn: 2, fail: 3, unknown: 4 };
const COLORS = { pass: 'brightgreen', pending: 'blue', warn: 'yellow', fail: 'red', unknown: 'lightgrey' };
const WORDS = { pass: 'Pass', pending: 'pending', warn: 'Warn', fail: 'Fail', unknown: 'unknown' };

// What skills.sh shows for each risk: safe and low are Pass, medium is Warn, high and critical are Fail.
export function verdictOf(risk) {
  switch (typeof risk === 'string' ? risk.trim().toLowerCase() : '') {
    case 'safe':
    case 'low':
      return 'pass';
    case 'medium':
      return 'warn';
    case 'high':
    case 'critical':
      return 'fail';
    default:
      return 'unknown';
  }
}

// Socket is judged by its alert count, not by `risk`. The page for a skill with one MEDIUM alert says Warn while the same entry carries
// risk "critical" (checked against the live page of 100x-bakeoff). The API gives no severity per alert, so any alert is a Warn here, and a
// Socket Fail can only be seen on the page itself. Alerts at 0 with a risk that is not safe or low contradict each other, so that is unknown.
export function verdictOfEntry(partner, entry) {
  const verdict = verdictOf(entry?.risk);
  if (partner !== 'socket' || verdict === 'unknown') return verdict;
  const alerts = entry.alerts;
  if (typeof alerts !== 'number' || !Number.isInteger(alerts) || alerts < 0) return 'unknown';
  if (alerts > 0) return 'warn';
  return verdict === 'pass' ? 'pass' : 'unknown';
}

// The status of one audit entry. `changedAt` is the time (ms) of the last commit that touched the skill, or null when that cannot be told.
export function statusOf(entry, changedAt, partner = 'ath') {
  const verdict = verdictOfEntry(partner, entry);
  if (verdict === 'unknown') return { status: 'unknown', verdict, analyzedAt: null };
  const analyzed = typeof entry.analyzedAt === 'string' ? Date.parse(entry.analyzedAt) : Number.NaN;
  if (Number.isNaN(analyzed)) return { status: 'unknown', verdict: 'unknown', analyzedAt: null };
  if (typeof changedAt !== 'number' || Number.isNaN(changedAt)) return { status: 'pending', verdict, analyzedAt: analyzed, why: 'the time of the last change to the skill is not known' };
  if (analyzed < changedAt) return { status: 'pending', verdict, analyzedAt: analyzed, why: 'the skill changed after this audit ran' };
  return { status: verdict, verdict, analyzedAt: analyzed };
}

const worst = (statuses) => statuses.reduce((a, b) => (STATUS_RANK[b] > STATUS_RANK[a] ? b : a), 'pass');

// Judges the audits of every skill in `skills` ([{ slug, changedAt }]) against the policy. Pure: it reads nothing and writes nothing.
export function evaluate({ audits, skills, policy, now = Date.now() }) {
  const required = policy.required ?? {};
  const ceiling = policy.ceiling ?? {};
  const maxPending = (policy.maxPendingDays ?? 7) * DAY;
  const rows = [];
  const problems = [];
  const notices = [];
  const waiting = new Map();
  // A policy that names nothing real would judge nothing and still say OK, so what it names has to exist.
  const present = new Set(skills.map((skill) => skill.slug));
  for (const key of Object.keys(policy)) if (!POLICY_KEYS.includes(key)) problems.push(`The policy has a key "${key}" that nothing reads. Keys: ${POLICY_KEYS.join(', ')}.`);
  for (const [slug, partners] of Object.entries(required)) {
    if (!present.has(slug)) problems.push(`${slug} is required by the policy, but there is no skill of that name, so nothing about it was judged.`);
    if (!Array.isArray(partners) || !partners.length) problems.push(`The policy requires nothing for ${slug}: its list of audits must hold at least one of ${Object.keys(PARTNERS).join(', ')}.`);
    else for (const partner of partners) if (!Object.hasOwn(PARTNERS, partner)) problems.push(`The policy requires "${partner}" for ${slug}, which is not one of ${Object.keys(PARTNERS).join(', ')}.`);
  }
  for (const { slug, changedAt } of skills) {
    // A commit dated in the future would keep every audit "pending" without ever reaching the pending limit, so it is a problem of its own.
    if (typeof changedAt === 'number' && changedAt > now + DAY) problems.push(`${slug}: its last commit is dated ${new Date(changedAt).toISOString().slice(0, 10)}, which is in the future, so no audit can be judged against it. Fix the date of the commit.`);
    for (const partner of Object.keys(PARTNERS)) {
      const entry = audits?.[slug]?.[partner];
      const seen = statusOf(entry, changedAt, partner);
      const must = Array.isArray(required[slug]) && required[slug].includes(partner);
      const allowed = ceiling[slug]?.[partner] ?? null;
      const name = `${slug} / ${PARTNERS[partner]}`;
      const risk = typeof entry?.risk === 'string' ? entry.risk : null;
      const detail = partner === 'socket' && Number.isInteger(entry?.alerts) ? `${entry.alerts} alert${entry.alerts === 1 ? '' : 's'}` : risk ? `risk ${risk}` : null;
      const row = { skill: slug, partner, risk, detail, status: seen.status, analyzedAt: entry?.analyzedAt ?? null, required: must, ceiling: allowed };
      rows.push(row);
      if (seen.status === 'pending') {
        const key = `${slug}: ${seen.why}`;
        (waiting.get(key) ?? waiting.set(key, []).get(key)).push(`${PARTNERS[partner]} (${seen.verdict} when it ran)`);
        if (typeof changedAt === 'number' && now - changedAt > maxPending) problems.push(`${name} has been pending for ${Math.floor((now - changedAt) / DAY)} days. skills.sh has not scanned this skill since it changed.`);
      }
      if (must) {
        if (seen.status === 'warn' || seen.status === 'fail' || seen.status === 'unknown') problems.push(`${name} is required to pass and is ${seen.status}${row.detail ? ` (${row.detail})` : ' (no usable audit)'}.`);
        continue;
      }
      if (allowed === null) {
        problems.push(`${name} has no ceiling in the policy. Record the worst verdict this skill may have.`);
        continue;
      }
      if (!(allowed in VERDICT_RANK)) {
        problems.push(`${name} has the ceiling "${allowed}", which is not pass, warn, fail or unknown.`);
        continue;
      }
      const seenVerdict = seen.status === 'pending' ? seen.verdict : seen.status;
      if (VERDICT_RANK[seenVerdict] > VERDICT_RANK[allowed]) problems.push(`${name} is ${seenVerdict}, worse than its ceiling ${allowed}.`);
      else if (VERDICT_RANK[seenVerdict] < VERDICT_RANK[allowed] && seen.status !== 'pending') notices.push(`${name} is ${seenVerdict} and its ceiling is ${allowed}. The ceiling can drop.`);
    }
  }
  notices.unshift(...[...waiting].map(([key, partners]) => `${key.replace(': ', ' is pending: ')}. Audits: ${partners.join(', ')}.`));
  return { ok: problems.length === 0, rows, problems, notices, maxPendingDays: policy.maxPendingDays ?? 7 };
}

// The status a badge shows for one partner: the worst over the skills the policy requires, or over all skills when it requires none.
export function badgeStatus(rows, partner, policy) {
  const named = Object.keys(policy.required ?? {});
  const mine = rows.filter((row) => row.partner === partner && (named.length ? named.includes(row.skill) : true));
  return mine.length ? worst(mine.map((row) => row.status)) : 'unknown';
}

// The JSON that shields.io reads as an endpoint badge (https://shields.io/badges/endpoint-badge).
export function badgeOf(partner, status) {
  return { schemaVersion: 1, label: PARTNERS[partner], message: WORDS[status] ?? 'unknown', color: COLORS[status] ?? 'lightgrey', cacheSeconds: 3600 };
}

export async function fetchAudits(source, slugs, { fetchImpl = fetch, timeoutMs = 15000, maxBytes = 1_000_000, retries = 1 } = {}) {
  const url = `${AUDIT_URL}?${new URLSearchParams({ source, skills: slugs.join(',') })}`;
  let last;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      const text = await response.text();
      if (text.length > maxBytes) throw new Error(`${url} answered more than ${maxBytes} bytes`);
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error(`${url} did not answer JSON`); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${url} did not answer a JSON object`);
      return parsed;
    } catch (error) {
      last = error;
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw last;
}

// The time (ms) of the last commit that touched skills/<slug>, or null when git cannot say (no history, or a shallow clone that would lie).
export function changedAtOf(slug, cwd = ROOT) {
  const git = (...args) => runProgram('git', args, { cwd, encoding: 'utf8' });
  if (git('rev-parse', '--is-shallow-repository').stdout.trim() !== 'false') return null;
  const out = git('log', '-1', '--format=%ct', '--', `skills/${slug}`).stdout.trim();
  return /^\d+$/.test(out) ? Number(out) * 1000 : null;
}

export function listSkills(root = ROOT) {
  const dir = path.join(root, 'skills');
  // This policy tracks audits of the upstream 100x suite. Workbench skills have their own source and verification.
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && (entry.name === '100x' || entry.name.startsWith('100x-'))
      && fs.existsSync(path.join(dir, entry.name, 'SKILL.md')))
    .map((entry) => entry.name).sort();
}

export function tableOf(rows) {
  const slugs = [...new Set(rows.map((row) => row.skill))];
  const cell = (slug, partner) => {
    const row = rows.find((candidate) => candidate.skill === slug && candidate.partner === partner);
    return `${WORDS[row.status]}${row.required ? '*' : ''}`;
  };
  const width = Math.max(...slugs.map((slug) => slug.length), 5);
  const head = `${'skill'.padEnd(width)}  ${Object.values(PARTNERS).map((name) => name.padEnd(21)).join('')}`;
  const body = slugs.map((slug) => `${slug.padEnd(width)}  ${Object.keys(PARTNERS).map((partner) => cell(slug, partner).padEnd(21)).join('')}`);
  return [head, ...body, '', '* required to pass'].join('\n');
}

// The one sentence the owner reads first. "Exit 0" alone cannot tell "passes" from "nothing has been checked yet", this can.
export function headlineOf(result) {
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  if (!result.ok) return `FAIL: ${plural(result.problems.length, 'problem')}. First: ${result.problems[0]}`;
  const required = result.rows.filter((row) => row.required);
  if (!required.length) return 'OK: the policy requires no audit to pass, and no skill is worse than its ceiling.';
  const pending = required.filter((row) => row.status === 'pending').length;
  if (pending) return `NOT VERIFIED: ${pending} of ${plural(required.length, 'required audit')} wait for skills.sh to scan the skill again, so nothing says it passes as it is today. skills.sh scans again by itself and the audit-status workflow reads the result each day. After ${plural(result.maxPendingDays ?? 7, 'day')} this turns into a failure.`;
  return `PASS: all ${plural(required.length, 'required audit')} pass, and no skill is worse than its ceiling.`;
}

function markdownOf(result, source) {
  const slugs = [...new Set(result.rows.map((row) => row.skill))];
  const line = (cells) => `| ${cells.join(' | ')} |`;
  const table = [line(['skill', ...Object.values(PARTNERS)]), line(['---', ...Object.keys(PARTNERS).map(() => '---')])];
  for (const slug of slugs) table.push(line([`\`${slug}\``, ...Object.keys(PARTNERS).map((partner) => {
    const row = result.rows.find((candidate) => candidate.skill === slug && candidate.partner === partner);
    return `${WORDS[row.status]}${row.required ? ' (required)' : ''}`;
  })]));
  const list = (title, items) => (items.length ? [`**${title}**`, '', ...items.map((item) => `- ${item}`), ''] : []);
  return [`### skills.sh audits of ${source}`, '', `**${headlineOf(result)}**`, '', ...table, '', ...list('Problems', result.problems), ...list('Notices', result.notices)].join('\n');
}

const FLAGS = ['--policy', '--fixture', '--badges', '--now'];

// Every flag takes a value, and a flag this script does not know is an error: a mistyped `--polcy` must not quietly run on the defaults.
export function parseArgs(args) {
  const out = {};
  for (let at = 0; at < args.length; at += 2) {
    if (!FLAGS.includes(args[at])) throw new Error(`Unknown argument "${args[at]}". Flags: ${FLAGS.join(' ')}, each followed by a value.`);
    if (args[at + 1] === undefined || args[at + 1].startsWith('--')) throw new Error(`${args[at]} needs a value.`);
    out[args[at].slice(2)] = args[at + 1];
  }
  if (out.now !== undefined && Number.isNaN(Date.parse(out.now))) throw new Error(`--now "${out.now}" is not a time.`);
  return out;
}

export const USAGE = [
  'Usage: node scripts/audit-status.mjs [--policy <file>] [--fixture <audits.json>] [--badges <dir>] [--now <iso time>]',
  '  Reads the audits skills.sh published for Gen Agent Trust Hub, Socket and Snyk, and judges them against .github/skills-audit-policy.json.',
  '  --fixture  judge this file instead of asking skills.sh',
  '  --badges   write the three badge files to this folder',
  'Exit 0 nothing is wrong (the first line says PASS, NOT VERIFIED or OK), 1 a problem, 2 the audits could not be read, 3 bad usage.',
].join('\n');

async function main(args) {
  if (wantsHelp(args)) {
    console.log(USAGE);
    return 0;
  }
  let flags;
  try {
    flags = parseArgs(args);
  } catch (error) {
    console.error(error.message);
    return 3;
  }
  const policyFile = flags.policy ?? path.join(ROOT, '.github', 'skills-audit-policy.json');
  const policy = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
  const slugs = listSkills();
  let audits;
  try {
    audits = flags.fixture ? JSON.parse(fs.readFileSync(flags.fixture, 'utf8')) : await fetchAudits(policy.source, slugs);
  } catch (error) {
    console.error(`The audits could not be read: ${error.message}`);
    return 2;
  }
  const now = flags.now ? Date.parse(flags.now) : Date.now();
  const result = evaluate({ audits, skills: slugs.map((slug) => ({ slug, changedAt: changedAtOf(slug) })), policy, now });
  console.log(headlineOf(result));
  console.log('');
  console.log(tableOf(result.rows).split('\n').map(plain).join('\n'));
  for (const item of result.notices) console.log(`notice: ${plain(item)}`);
  for (const item of result.problems) console.log(`problem: ${plain(item)}`);
  const onGitHub = process.env.GITHUB_ACTIONS === 'true';
  if (onGitHub) {
    // GitHub shows at most 10 annotations of each kind per step and drops the rest without saying so, so the notices stay in the log and
    // the summary, the headline carries the warning, and problems beyond the ninth are folded into one line that points at the summary.
    const shown = result.problems.slice(0, 9);
    for (const item of shown) console.log(`::error title=skills.sh audit::${plain(item)}`);
    if (result.problems.length > shown.length) console.log(`::error title=skills.sh audit::${result.problems.length - shown.length} more problems. They are listed in the job summary.`);
    if (result.ok && headlineOf(result).startsWith('NOT VERIFIED')) console.log(`::warning title=skills.sh audit::${plain(headlineOf(result))}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdownOf(result, policy.source)}\n`);
  if (flags.badges) {
    fs.mkdirSync(flags.badges, { recursive: true });
    for (const partner of Object.keys(PARTNERS)) fs.writeFileSync(path.join(flags.badges, `${partner}.json`), `${JSON.stringify(badgeOf(partner, badgeStatus(result.rows, partner, policy)), null, 2)}\n`);
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
