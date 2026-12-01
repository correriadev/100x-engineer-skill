#!/usr/bin/env node
// Property checker for the SVG check in skills/100x/assets/asset-check.mjs. A `.svg` file opens when its first element, after the prolog, is named svg.
// The model builds every file the grammar below can write, runs the real script over them, and reads the `opens` line it prints.
//
//   node verify/svg-root.check.mjs opens | refuses | hostile | readonly | all
//
//   state          a file is a prolog and a root. The prolog is a byte-order mark, white space, an XML declaration, a comment, a doctype and a second comment, each one
//                  taken from the lists below, and the lists hold the cases that fooled earlier versions: the tag named inside a comment, a `>` inside a comment or a quoted
//                  entity, `]>` inside a comment in the subset, a processing instruction, and a quote mark inside a processing instruction in the subset. Each svg file is also
//                  written in UTF-16 with a byte order mark, in both byte orders. The root is one of 5 elements named svg, with or without a prefix, or one of 11 that are not.
//   preconditions  `opens`. Whatever the prolog holds, a file whose first element is named svg opens.
//                  `refuses`. Whatever the prolog holds, a file whose first element is not named svg does not open, even when svg is named
//                  inside it, around it, before it, in a comment, or as the start of a longer name.
//   invariants     `hostile`. 8 inputs built to make a scanner slow or confused (unterminated doctypes, comments, quotes and brackets, 200 KB of each) get an answer
//                  in 10 seconds and never a crash. This one is sampled: it does not say how long any other input takes.
//   transitions    `readonly`. Run over every file of the `opens` set, the script leaves the folder exactly as it found it: the same names and the same bytes, and nothing new.
//   liveness       none.
//   assumptions    the first 16 KB of the file (the script's own window), UTF-8 text or UTF-16 with a byte order mark, one file at a time. Real browsers and the scanners of other tools are not modelled.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'skills', '100x', 'assets', 'asset-check.mjs');

const BOMS = ['', '\uFEFF'];
const LEADS = ['', ' \n'];
const DECLS = ['', '<?xml version="1.0"?>', '<?xml version="1.0" encoding="UTF-8" standalone="no"?>', '<?xml-stylesheet href="a.css"?>'];
const COMMENTS = ['', '<!-- a -->', '<!-- <svg width="1"> -->', '<!-- > -->', '<!-- ]> <!DOCTYPE x> -->'];
const DOCTYPES = [
  '',
  '<!DOCTYPE svg>',
  '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
  '<!DOCTYPE svg [<!ENTITY a "b>c">]>',
  "<!DOCTYPE svg [<!-- ]> --><!ENTITY a 'b'>]>",
  "<!DOCTYPE svg [<?pi it's?>]>",
  '<!DOCTYPE svg [<?pi "?>]>',
];
const COMMENTS_AFTER = ['', '<!-- <svg> -->'];
const OPENING = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>',
  '<svg/>',
  "<svg:svg xmlns:svg='http://www.w3.org/2000/svg'></svg:svg>",
  '<svg\n  viewBox="0 0 1 1"/>',
  '<a:svg xmlns:a="http://www.w3.org/2000/svg"/>',
];
const REFUSED = [
  '<html><body><svg width="20" height="20"></svg></body></html>',
  '<svgx/>',
  '<svg-ish/>',
  '<g><svg/></g>',
  '<x:svgx/>',
  'The <svg> element is the root.',
  '',
  ' ',
  '<!-- only a comment <svg> -->',
  '<![CDATA[<svg/>]]>',
  '<SVG/>',
];

const utf16 = (text, big) => {
  const body = Buffer.from(text.replace(/^\uFEFF/, ''), 'utf16le');
  return Buffer.concat([Buffer.from(big ? [0xfe, 0xff] : [0xff, 0xfe]), big ? Buffer.from(body).swap16() : body]);
};

function files(roots) {
  const seen = new Set();
  for (const bom of BOMS) for (const lead of LEADS) for (const decl of DECLS) for (const c1 of COMMENTS) for (const dt of DOCTYPES) for (const c2 of COMMENTS_AFTER) for (const root of roots) {
    seen.add(`${bom}${lead}${decl}${c1}${dt}${c2}${lead}${root}`);
  }
  return [...seen];
}

function runOver(dir) {
  const result = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 26 });
  const line = /^(pass|FAIL)\s+opens\.\s*(.*)$/m.exec(result.stdout ?? '');
  return { line, result };
}

function write(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x100-svg-model-'));
  contents.forEach((content, n) => fs.writeFileSync(path.join(dir, `f${n}.svg`), content));
  return dir;
}

const failures = [];
const lines = [];

function opens() {
  const text = files(OPENING);
  const set = [...text, ...text.filter((s) => !s.startsWith('\uFEFF')).flatMap((s) => [utf16(s, false), utf16(s, true)])];
  const dir = write(set);
  const { line, result } = runOver(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  if (!line) failures.push(`FAIL opens. the script printed no opens line (exit ${result.status}): ${(result.stderr ?? '').slice(0, 120)}`);
  else if (line[1] !== 'pass') failures.push(`FAIL opens. a file whose first element is named svg was refused: ${line[2].slice(0, 220)}`);
  else lines.push(`ok opens. ${set.length} files with an svg root and every prolog, in UTF-8 and in UTF-16 of both orders, all open. EXHAUSTIVE over the grammar`);
}

function refuses() {
  const set = [...files(REFUSED), ...REFUSED.slice(0, 2).flatMap((root) => [utf16(root, false), utf16(root, true)])];
  const dir = write(set);
  const { line, result } = runOver(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  if (!line) failures.push(`FAIL refuses. the script printed no opens line (exit ${result.status}): ${(result.stderr ?? '').slice(0, 120)}`);
  else {
    const count = /^(\d+) of (\d+)\./.exec(line[2]);
    if (line[1] === 'pass') failures.push(`FAIL refuses. ${set.length} files whose first element is not named svg, and every one of them opened`);
    else if (!count || Number(count[1]) !== set.length || Number(count[2]) !== set.length) failures.push(`FAIL refuses. ${count ? `${set.length - Number(count[1])} of ${set.length}` : 'some'} files whose first element is not named svg opened: ${line[2].slice(0, 160)}`);
    else lines.push(`ok refuses. ${set.length} files with a root that is not svg and every prolog, none opens. EXHAUSTIVE over the grammar`);
  }
}

function hostile() {
  const big = 200 * 1024;
  const cases = {
    'unterminated doctype': '<!DOCTYPE svg [ <svg/>',
    'comments that never end': '<!--'.repeat(big / 4),
    'open brackets': `<!DOCTYPE svg ${'['.repeat(big)}`,
    'processing instructions': '<?'.repeat(big / 2),
    'doctypes inside doctypes': '<!DOCTYPE x ['.repeat(big / 13),
    'quotes that never close': `<!DOCTYPE svg "${'a'.repeat(big)}`,
    'white space, then the root past the window': `${' '.repeat(big)}<svg/>`,
    'a very long name': `<${'a'.repeat(big)}/>`,
  };
  const slow = [];
  for (const [label, content] of Object.entries(cases)) {
    const dir = write([content]);
    const started = Date.now();
    const result = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', timeout: 10000, maxBuffer: 1 << 26 });
    const took = Date.now() - started;
    fs.rmSync(dir, { recursive: true, force: true });
    if (result.error || (result.status !== 0 && result.status !== 1) || !/^(pass|FAIL)\s+opens\./m.test(result.stdout ?? '')) slow.push(`${label}: no answer in 10 s or a crash (exit ${result.status}, ${took} ms)`);
  }
  if (slow.length) failures.push(...slow.map((s) => `FAIL hostile. ${s}`));
  else lines.push(`ok hostile. ${Object.keys(cases).length} hostile inputs of 200 KB each answered within 10 s and none crashed. SAMPLED, so this says nothing about other inputs`);
}

function readonly() {
  const text = files(OPENING);
  const set = [...text, ...text.filter((s) => !s.startsWith('\uFEFF')).flatMap((s) => [utf16(s, false), utf16(s, true)])];
  const dir = write(set);
  const fingerprint = () => {
    const hash = crypto.createHash('sha256');
    for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
      const full = path.join(dir, name);
      hash.update(name).update('\0');
      if (fs.statSync(full).isFile()) hash.update(fs.readFileSync(full));
      hash.update('\0');
    }
    return hash.digest('hex');
  };
  const before = fingerprint();
  const { line, result } = runOver(dir);
  const after = fingerprint();
  fs.rmSync(dir, { recursive: true, force: true });
  if (!line) failures.push(`FAIL readonly. the script printed no opens line (exit ${result.status})`);
  else if (before !== after) failures.push('FAIL readonly. the script changed the folder it was asked to read');
  else lines.push(`ok readonly. ${set.length} files read and the folder is byte for byte as it was. EXHAUSTIVE over the grammar`);
}

const parts = { opens, refuses, hostile, readonly };
const which = process.argv[2] ?? 'all';
if (which !== 'all' && !parts[which]) {
  console.error('Usage: node verify/svg-root.check.mjs opens|refuses|hostile|readonly|all');
  process.exit(2);
}
for (const [key, run] of Object.entries(parts)) if (which === 'all' || which === key) run();
for (const line of lines) console.log(line);
for (const line of failures) console.log(line);
process.exitCode = failures.length ? 1 : 0;
