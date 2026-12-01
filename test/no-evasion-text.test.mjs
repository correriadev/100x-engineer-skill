import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT } from './helpers.mjs';

// A tripwire for one shape of text: a sentence that says a file or a pattern was arranged (written, spelled, split, shaped) so that a scanner, a portal or a filter
// will not take it for something. Text of that shape once sat in a comment in skills/100x/assets/asset-check.mjs. A scanner read it as an instruction to
// evade scanners, and an audit rated it critical. This test looks for that one shape. It cannot show that no other wording exists, and it does not try to.
const ARRANGED = '(?:written|spelled|spelt|split|shaped|phrased|worded|arranged|hidden|obfuscated|encoded|disguised)';
const WATCHER = '(?:scanners?|portals?|filters?|detectors?|upload checks?|content checks?)';
const NEGATIVE = "(?:does not|do not|will not|would not|cannot|can't|doesn't|won't|never)";
const MISTAKING = '(?:take|mistake|flag|detect|notice|read|see|catch|treat|recognize|recognise)';
const SHAPE = new RegExp(`\\b${ARRANGED}\\b[^.\\n]{0,80}\\bso\\b[^.\\n]{0,60}\\b${WATCHER}\\b[^.\\n]{0,40}\\b${NEGATIVE}\\b[^.\\n]{0,40}\\b${MISTAKING}\\b`, 'i');

const FOLDERS = ['skills', 'standalone', 'lib', 'scripts', 'bin', 'docs', 'plugins', '.github'];
const FILES = ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'package.json', 'plugin.json'];
const TEXT = /\.(?:md|mjs|cjs|js|json|yml|yaml|sh|txt|tsv|html|css)$/i;

function* textFiles(root) {
  const walk = function* (dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) yield* walk(file);
      else if (TEXT.test(entry.name)) yield file;
    }
  };
  for (const folder of FOLDERS) if (fs.existsSync(path.join(root, folder))) yield* walk(path.join(root, folder));
  for (const name of FILES) if (fs.existsSync(path.join(root, name))) yield path.join(root, name);
}

function findShape(root) {
  const hits = [];
  let scanned = 0;
  for (const file of textFiles(root)) {
    scanned += 1;
    for (const [index, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) if (SHAPE.test(line)) hits.push(`${path.relative(root, file)}:${index + 1}`);
  }
  return { hits, scanned };
}

// The line as it stood in skills/100x/assets/asset-check.mjs until the SVG check was rewritten.
const OLD_LINE = `  '.svg': (bytes) => /<(?=svg)/.test(bytes.toString('utf8', 0, 2000)), // a "<" then svg, written as a lookahead so a file scanner does not take this script for an SVG`;

test('no shipped text says it was arranged so a scanner, a portal or a filter will not take it for something', () => {
  const { hits, scanned } = findShape(ROOT);
  assert.ok(scanned > 150, `the scan reads the shipped tree, ${scanned} files`);
  assert.deepEqual(hits, []);
});

test('the shape matches the old comment and its near neighbours, and stays quiet on ordinary sentences', () => {
  assert.match(OLD_LINE, SHAPE);
  assert.match('// split in two halves so the portal will not flag this file', SHAPE);
  assert.match('# spelled with a character class so a filter cannot read it', SHAPE);
  const innocent = fs.readFileSync(path.join(ROOT, 'lib', 'look-first.mjs'), 'utf8').split('\n').find((line) => /the filter never say/.test(line));
  assert.ok(innocent, 'the line that a looser pattern flagged is still in lib/look-first.mjs');
  assert.doesNotMatch(innocent, SHAPE);
  for (const line of [
    'The plugin directory takes no script files, so each script is a Markdown file.',
    'Written for a reader who is in a hurry, so it says the answer first.',
    'The filter does not take a prefix, so pass the whole name.',
    'Split the file in two so the review is easier to read.',
  ]) assert.doesNotMatch(line, SHAPE, line);
});

test('planted: the old comment put into a copy of the tree is found, by file and line', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'evasion-'));
  try {
    fs.mkdirSync(path.join(dir, 'skills', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'x', 'check.mjs'), `const a = 1;\nconst OPENS = {\n${OLD_LINE}\n};\n`);
    fs.writeFileSync(path.join(dir, 'README.md'), 'A clean readme.\n');
    const { hits } = findShape(dir);
    assert.deepEqual(hits, [`${path.join('skills', 'x', 'check.mjs')}:3`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
