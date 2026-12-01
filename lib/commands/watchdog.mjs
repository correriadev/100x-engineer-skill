import { parseArgs } from 'node:util';
import { load } from '../config.mjs';
import { CliError } from '../errors.mjs';
import { requireRoot } from '../project.mjs';
import { clear, record, recordFile, requireEnd, tickPrompt } from '../watchdog.mjs';

const usage = `
100x watchdog prompt                         the text the scheduled message posts into the thread
100x watchdog record <taskId> [--minutes N]  remember the id of the scheduled task your app made
100x watchdog clear                          forget it after you deleted the scheduled task

The agent makes a scheduled or looping task in its own app that posts \`100x watchdog prompt\` into this thread every
\`watchdog.intervalMinutes\` minutes (watchdog.mode schedule, the default). The agent ignores the message while working and
resumes from .100x/STATE.md when a turn ended on a failure. The watchdog is deleted when the run finishes.

A scheduled task outlives this command, so \`prompt\` and \`record\` refuse unless the owner chose an end time: a running clock
(\`100x clock set\`) or a night that has not ended (\`100x night start --until\`). Both name that end in the text and in
.100x/watchdog.json, and the tick tells the agent to delete the task after it. \`watchdog.mode off\` refuses them too.
`;

export default {
  name: 'watchdog',
  summary: 'Keep an unattended run alive with a scheduled message.',
  usage,
  async run(argv) {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { minutes: { type: 'string' } } });
    const [sub, arg] = positionals;
    const number = (name, fallback) => {
      if (values[name] === undefined) return fallback;
      const n = Number(values[name]);
      if (!Number.isFinite(n) || n < 1) throw new CliError(`--${name} needs a positive number.`);
      return n;
    };
    const root = requireRoot();
    const config = load().effective;
    if (sub === 'prompt') return console.log(tickPrompt(root, requireEnd(root, config)));
    if (sub === 'record') {
      if (!arg) throw new CliError('record needs the id of the scheduled task your app made.');
      const minutes = number('minutes', config.watchdog.intervalMinutes);
      const end = requireEnd(root, config);
      record(root, arg, minutes, end);
      return console.log(`recorded ${arg} in ${recordFile(root)}. It ends at ${end.until}, set by ${end.source}. Delete the scheduled task then, or at finish.`);
    }
    if (sub === 'clear') return console.log(clear(root) ? 'watchdog record removed. Confirm the scheduled task is deleted.' : 'no watchdog was recorded');
    throw new CliError('Usage: 100x watchdog prompt|record <id>|clear');
  },
};
