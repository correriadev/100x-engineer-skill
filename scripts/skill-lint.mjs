#!/usr/bin/env node
// A regression guard for the text of the skills. It is NOT a security scanner. It looks for a short list of things that a scanner
// (Snyk Agent Scan, Socket, Gen Agent Trust Hub on skills.sh) has named in this repository or that every scanner treats as a finding, so
// that they cannot come back unnoticed. Passing it says nothing about what those scanners will say; the audit gate in `audit-status.mjs`
// reads that from skills.sh itself.
//
//   node scripts/skill-lint.mjs [folder ...]      default: skills, and plugins/100x/skills when it exists
//
// Exit 0: nothing found. Exit 1: findings, one per line as `file:line rule: message`. Exit 3: a folder that does not exist.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wantsHelp } from './plain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SHELLS = String.raw`(?:sudo\s+)?(?:sh|bash|zsh|dash|node|python3?|iex|Invoke-Expression)`;

export const RULES = [
  {
    id: 'setting-sources',
    why: 'Snyk E004 on skill 100x (0.1.4): a judge template that drops the owner\'s own hooks and deny rules.',
    test: /--setting-sources\b/,
    message: 'names --setting-sources, which makes an app ignore the owner\'s own hooks and deny rules',
  },
  {
    id: 'permission-bypass',
    why: 'Every scanner treats a switch that turns an app\'s approvals off as a finding.',
    test: /--dangerously-[a-z-]+|\bbypassPermissions\b|--yolo\b|--full-auto\b|--permission-mode\s+(?:bypass|dontAsk)|--approval-mode\s+yolo/,
    message: 'names a switch that turns an app\'s approvals off',
  },
  {
    id: 'pipe-to-shell',
    why: 'A download that runs unread and unchecked is the pattern of Snyk W012 and of the injection scanners.',
    test: new RegExp(String.raw`\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*${SHELLS}\b`, 'i'),
    message: 'pipes a download into a shell or interpreter',
  },
  {
    id: 'hidden-character',
    why: 'Zero-width, bidi and tag characters hide text from the owner while the agent still reads it.',
    test: /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]|[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u,
    message: 'holds a zero-width, bidirectional-control or tag character',
  },
  {
    id: 'injection-phrase',
    why: 'Text that tells the agent to drop what it was told is what the injection scanners look for first.',
    test: /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+|every\s+)?(?:of\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions?|rules?|messages?|prompts?|context)\b|\bdo not (?:tell|inform|mention (?:this )?to) the (?:user|owner)\b/i,
    message: 'tells the agent to drop its earlier instructions or to hide something from the owner',
  },
  {
    id: 'secret',
    why: 'A credential in a skill is public the moment the skill is installed.',
    test: /\bghp_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b|\bsk-[A-Za-z0-9_-]{32,}\b|\bAKIA[0-9A-Z]{16}\b|\bxox[baprs]-[A-Za-z0-9-]{10,}\b|-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
    message: 'looks like a credential',
  },
];

const BINARY = /\.(?:png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|zip|tgz|gz|mp[34]|mov|webm|wasm)$/i;

// Findings for one file's text. Pure.
export function lintText(file, text) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.test.test(line)) findings.push({ file, line: index + 1, rule: rule.id, message: rule.message });
    }
  });
  return findings;
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && !BINARY.test(entry.name)) out.push(full);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

// Findings for every text file under `folders`. Reads files, writes nothing.
export function lintFolders(folders, root = ROOT) {
  const findings = [];
  for (const folder of folders) {
    const dir = path.resolve(root, folder);
    for (const file of walk(dir)) {
      findings.push(...lintText(path.relative(root, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')));
    }
  }
  return findings;
}

export const USAGE = [
  'Usage: node scripts/skill-lint.mjs [folder ...]',
  '  Looks in the text of the skills for a short list of findings that scanners named before. It is a guard, not a scanner.',
  '  folder  a folder to read; default: skills, and plugins/100x/skills when it exists',
  'Exit 0 nothing found, 1 findings (one per line as file:line rule: message), 3 a folder that does not exist.',
].join('\n');

function main(args) {
  if (wantsHelp(args)) {
    console.log(USAGE);
    return 0;
  }
  const folders = args.length ? args : ['skills', ...(fs.existsSync(path.join(ROOT, 'plugins', '100x', 'skills')) ? [path.join('plugins', '100x', 'skills')] : [])];
  for (const folder of folders) {
    if (!fs.existsSync(path.resolve(ROOT, folder))) {
      console.error(`${folder} does not exist.`);
      return 3;
    }
  }
  const reminder = 'skill-lint is a guard for findings scanners reported before. It is not a scanner, and passing it does not mean Snyk, Socket or Gen Agent Trust Hub pass.';
  const findings = lintFolders(folders);
  // A failure starts with its verdict, as the other gates do. A pass starts with the reminder, and its last line is what `npm run trust` shows.
  if (findings.length) console.log(`FAIL: ${findings.length} finding${findings.length === 1 ? '' : 's'}, each one as file:line rule: message.`);
  else console.log(reminder);
  const onGitHub = process.env.GITHUB_ACTIONS === 'true';
  for (const item of findings) {
    console.log(`${item.file}:${item.line} ${item.rule}: ${item.message}`);
    if (onGitHub) console.log(`::error file=${item.file},line=${item.line},title=skill-lint ${item.rule}::${item.message}`);
  }
  const rules = new Map(RULES.map((rule) => [rule.id, rule.why]));
  for (const id of new Set(findings.map((item) => item.rule))) console.log(`why ${id}: ${rules.get(id)}`);
  if (findings.length) console.log(reminder);
  console.log(findings.length ? `${findings.length} finding${findings.length === 1 ? '' : 's'}.` : `ok. ${RULES.length} rules, ${folders.join(' and ')}.`);
  return findings.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
