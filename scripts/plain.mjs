// Text that came from outside this repository (a published Scorecard result, the skills.sh audits, a GitHub check) goes to the job log
// and to the step summary. A line break in it could start a workflow command of its own (`::error`, `::add-mask`) or fake a line of
// the table, so every printed value passes through here first. Pure.
export function plain(value) {
  return String(value).replace(/[\r\n]+/g, ' ').replace(/\p{Cc}/gu, ' ');
}

// `--help` or `-h` anywhere on the command line of a script. Pure.
export const wantsHelp = (args) => args.some((arg) => arg === '--help' || arg === '-h');
