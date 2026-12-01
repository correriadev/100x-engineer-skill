#!/usr/bin/env node
// Checks the two things a judge is handed so it can reach the state a finding was seen in.
//
//   node verify/recipe.check.mjs [redaction] [shape] [findings]
//
// redaction  A shots run saves its steps in matrix.json, and names a failed step in a finding. No value that a step typed (fill, type) is in either, in any run of up to three steps.
// shape      What is saved still replays: same steps in the same order, same selectors, nothing changed but the typed values. The input is left alone and saving twice gives the same result.
// findings   The Where and Evidence lines that the next judge is shown belong to the finding they sit under. A line under another heading, in the Verdict section or under a repeated finding never moves to a finding, and the id, severity and title of every finding read as before.
//
// Each group runs the real code over every case below. It prints `pass` or `FAIL` for each group and exits 1 on a FAIL.
// Level: sampled. The cases are every run of up to three of the 14 step kinds, and every mix of up to three findings with the Where and Evidence lines written 32 ways each. Nothing outside them is tried.
import { redactSteps, stepLabel, NOT_SAVED } from '../lib/recipe.mjs';
import { parseFindings } from '../lib/review.mjs';

const only = new Set(process.argv.slice(2));
const wanted = (name) => only.size === 0 || only.has(name);
let failed = false;
const report = (name, cases, problems) => {
  if (problems.length) {
    failed = true;
    for (const problem of problems.slice(0, 5)) console.log(`FAIL  ${name}. ${problem}`);
    if (problems.length > 5) console.log(`FAIL  ${name}. ${problems.length - 5} more cases`);
  } else {
    console.log(`pass  ${name}. ${cases} cases checked, sampled`);
  }
};

// ---- Steps ----
const SECRET = 'SECRET-';
const KINDS = {
  goto: (m) => ({ goto: `/page-${m}` }),
  click: (m) => ({ click: `#click-${m}` }),
  tap: (m) => ({ tap: `#tap-${m}` }),
  dblclick: (m) => ({ dblclick: `#dbl-${m}` }),
  hover: (m) => ({ hover: `#hover-${m}` }),
  fill: (m) => ({ fill: [`#field-${m}`, `${SECRET}${m}`] }),
  press: () => ({ press: 'Escape' }),
  type: (m) => ({ type: `${SECRET}${m}` }),
  wait: () => ({ wait: 400 }),
  waitFor: (m) => ({ waitFor: `#ready-${m}` }),
  scroll: () => ({ scroll: 'bottom' }),
  eval: (m) => ({ eval: `window.seed = ${m}` }),
  viewport: () => ({ viewport: '390x844' }),
  shot: (m) => ({ shot: `state-${m}` }),
};
const names = Object.keys(KINDS);

function* runs(max) {
  let level = [[]];
  yield [];
  for (let length = 1; length <= max; length += 1) {
    const next = [];
    for (const prefix of level) for (const name of names) next.push([...prefix, name]);
    for (const kinds of next) yield kinds;
    level = next;
  }
}

const build = (kinds) => kinds.map((name, index) => KINDS[name](index));
// Steps that are not what 100x writes: a key that never runs beside the one that does, and a typed value in a shape the runner does not expect.
const ODD = [
  [{ click: '#a', fill: ['#b', `${SECRET}extra`] }],
  [{ shot: 'x', type: `${SECRET}extra` }],
  [{ fill: `${SECRET}string` }],
  [{ fill: [] }],
  [{ type: 12345 }],
  [{}],
  [null],
];

if (wanted('redaction') || wanted('shape')) {
  const redaction = [];
  const shape = [];
  let cases = 0;
  const check = (label, steps) => {
    cases += 1;
    const before = JSON.stringify(steps);
    const saved = redactSteps(steps);
    const text = JSON.stringify(saved);
    if (text.includes(SECRET)) redaction.push(`${label} kept a typed value: ${text}`);
    for (const step of steps) if (stepLabel(step).includes(SECRET)) redaction.push(`${label} named a failed step with its typed value: ${stepLabel(step)}`);
    if (JSON.stringify(steps) !== before) shape.push(`${label} changed the steps it was given`);
    if (JSON.stringify(redactSteps(saved)) !== text) shape.push(`${label} saved twice is not the same as saved once`);
    if (saved.length !== steps.length) shape.push(`${label} saved ${saved.length} steps from ${steps.length}`);
    steps.forEach((step, index) => {
      const out = saved[index];
      if (!out) return;
      const [key] = Object.keys(step ?? {});
      if (Object.keys(out).length > 1 || (key !== undefined && Object.keys(out)[0] !== key)) shape.push(`${label} step ${index} saved as ${JSON.stringify(out)}`);
      if (key === 'fill' && Array.isArray(step.fill) && step.fill.length && out.fill?.[0] !== step.fill[0]) shape.push(`${label} step ${index} lost the selector of a fill`);
      if (key !== undefined && key !== 'fill' && key !== 'type' && JSON.stringify(out[key]) !== JSON.stringify(step[key])) shape.push(`${label} step ${index} changed the value of a ${key} step`);
      if ((key === 'fill' || key === 'type') && JSON.stringify(out).includes(NOT_SAVED) === false) shape.push(`${label} step ${index} does not say the value was not saved`);
    });
  };
  for (const kinds of runs(3)) check(kinds.join(' '), build(kinds));
  for (const [index, steps] of ODD.entries()) check(`odd case ${index}`, steps);
  if (wanted('redaction')) report('redaction', cases, redaction);
  if (wanted('shape')) report('shape', cases, shape);
}

// ---- Findings ----
if (wanted('findings')) {
  const problems = [];
  let cases = 0;
  const WHERE = ['none', 'line'];
  const EVIDENCE = ['none', 'inline', 'nextline', 'empty'];
  const ORDER = ['where first', 'evidence first'];
  const STYLE = ['heading', 'bullet'];
  const CHOICES = [];
  for (const where of WHERE) for (const evidence of EVIDENCE) for (const order of ORDER) for (const style of STYLE) CHOICES.push({ where, evidence, order, style });
  const SEVERITY = ['blocker', 'major', 'minor'];

  const write = (spec, i) => {
    const id = `F${i + 1}`;
    const head = spec.style === 'heading' ? `## ${id} [${SEVERITY[i]}] Title ${i + 1}` : `- ${id} [${SEVERITY[i]}] Title ${i + 1}`;
    const where = spec.where === 'line' ? [`Where: screen ${i + 1}, 320 px, open`] : [];
    const evidence = spec.evidence === 'inline' ? [`Evidence: output ${i + 1}`] : spec.evidence === 'nextline' ? ['Evidence:', `  output ${i + 1}`] : spec.evidence === 'empty' ? ['Evidence:'] : [];
    return [head, ...(spec.order === 'where first' ? [...where, ...evidence] : [...evidence, ...where]), 'Fix: small'];
  };
  const tail = ['', '## What is good', 'Where: stray good', '', '## Verdict', 'Ready to ship: no', '- F1 - fixed, Where: stray verdict', 'Evidence: stray verdict'];

  const combos = (count) => {
    let all = [[]];
    for (let i = 0; i < count; i += 1) all = all.flatMap((prefix) => CHOICES.map((choice) => [...prefix, choice]));
    return all;
  };

  for (let count = 0; count <= 3; count += 1) {
    for (const specs of combos(count)) {
      for (const stray of [false, true]) {
        cases += 1;
        const lines = ['# Review', ''];
        specs.forEach((spec, i) => {
          lines.push(...write(spec, i), '');
          if (stray && i === 0) lines.push('## Notes', 'Where: stray note', 'Evidence: stray note', '');
        });
        lines.push(...tail);
        const { findings } = parseFindings(lines.join('\n'));
        const label = `${count} findings ${JSON.stringify(specs.map((s) => `${s.style} ${s.where} ${s.evidence} ${s.order}`))}${stray ? ' with a Notes heading' : ''}`;
        if (findings.length !== count) {
          problems.push(`${label} read as ${findings.length} findings`);
          continue;
        }
        findings.forEach((finding, i) => {
          const spec = specs[i];
          const expectWhere = spec.where === 'line' ? `screen ${i + 1}, 320 px, open` : undefined;
          const expectEvidence = spec.evidence === 'inline' || spec.evidence === 'nextline' ? `output ${i + 1}` : undefined;
          if (finding.id !== `F${i + 1}` || finding.severity !== SEVERITY[i] || finding.title !== `Title ${i + 1}`) problems.push(`${label}: finding ${i + 1} read as ${JSON.stringify(finding)}`);
          if (finding.where !== expectWhere) problems.push(`${label}: F${i + 1} where is ${JSON.stringify(finding.where)}, wanted ${JSON.stringify(expectWhere)}`);
          if (finding.evidence !== expectEvidence) problems.push(`${label}: F${i + 1} evidence is ${JSON.stringify(finding.evidence)}, wanted ${JSON.stringify(expectEvidence)}`);
        });
      }
    }
  }
  // A finding written twice counts once, and the lines under the second copy are not the first one's.
  cases += 1;
  const twice = parseFindings('## F1 [major] One\nWhere: first\n\n## F1 [minor] One again\nWhere: second\nEvidence: second\n').findings;
  if (twice.length !== 1 || twice[0].where !== 'first' || twice[0].evidence !== undefined) problems.push(`a repeated finding moved its lines to the first: ${JSON.stringify(twice)}`);
  report('findings', cases, problems);
}

process.exit(failed ? 1 : 0);
