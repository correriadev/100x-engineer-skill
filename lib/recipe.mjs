import crypto from 'node:crypto';

// What a shots run leaves in matrix.json so a later judge can reach the same state: the steps it ran and the init script it loaded.
// A value that a step typed into the page is never saved. A step list can hold a password or a token, and the judge types its own.
export const NOT_SAVED = '<value not saved>';

// Only the key a step runs is kept. runStep reads the first key of each step, so any other key never ran and never counts.
export function redactSteps(steps) {
  return steps.map((step) => {
    const [key] = Object.keys(step ?? {});
    if (key === undefined) return {};
    const value = step[key];
    if (key === 'fill') return { fill: [Array.isArray(value) ? value[0] : NOT_SAVED, NOT_SAVED] };
    if (key === 'type') return { type: NOT_SAVED };
    return { [key]: value };
  });
}

// How a step is named in a finding, such as "step {...} failed". It goes into matrix.json, so a typed value stays out of it too.
export const stepLabel = (step) => JSON.stringify(redactSteps([step])[0]);

// The init script is saved as a pointer and a hash. It lives in the project, so the file is the source, and the hash shows whether it changed.
export function shotsRecipe({ steps = [], initScript, initScriptFile, waitFor } = {}) {
  const recipe = {};
  if (steps.length) recipe.steps = redactSteps(steps);
  if (initScript !== undefined) {
    recipe.initScript = { file: initScriptFile ?? null, sha256: crypto.createHash('sha256').update(initScript).digest('hex'), bytes: Buffer.byteLength(initScript) };
  }
  if (waitFor) recipe.waitFor = waitFor;
  return Object.keys(recipe).length ? recipe : null;
}

export function recipeLines(recipe) {
  if (!recipe) return [];
  const lines = ['', '## How to reach these states', ''];
  if (recipe.steps) lines.push(`Steps, as \`100x shots --steps\` took them. A value that a step typed is not saved, so type your own where it says "${NOT_SAVED}".`, '', '```json', JSON.stringify(recipe.steps), '```', '');
  if (recipe.initScript) lines.push(`Init script: ${recipe.initScript.file ? `\`${recipe.initScript.file}\`` : 'a file that was not named'}, ${recipe.initScript.bytes} bytes, sha256 ${recipe.initScript.sha256.slice(0, 12)}. Read the file, it is not copied here. A different hash means it changed after this run.`, '');
  if (recipe.waitFor) lines.push(/^\d+$/.test(recipe.waitFor) ? `Waited ${recipe.waitFor} ms on the first screen of each size.` : `Waited for \`${recipe.waitFor}\` on the first screen of each size.`, '');
  return lines;
}
