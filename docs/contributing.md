# Inside the skills, and verifying the repo

Back to the [README](../README.md).

## Inside the skills

`skills/100x/` holds the router and the pipeline. `SKILL.md` is the router, `references/` holds the stage guides and the two helpers every run shares, `must-not-break.md` and `watchdog.md`, and `assets/` holds runnable test templates. Each other mode is a folder next to it with its own `SKILL.md`: `100x-mockup`, `100x-wrapup`, `100x-overnight`, `100x-report`, `100x-setup`, `100x-continue`, `100x-judge`, `100x-grind`, `100x-solo`, `100x-status`, `100x-adhd` and `100x-bakeoff`. They read what they share with `100x ref <name>`. You never open these. The agent does.

Every skill follows the [Agent Skills specification](https://agentskills.io/specification), the `SKILL.md` format that Claude Code, Codex, Cursor, Pi and the `skills` tool load: a `SKILL.md` with `name` and `description`, then `license`, `compatibility` and `metadata`, with the long guides in `references/` and the runnable files in `assets/`. The license, the compatibility sentence and the metadata come from `package.json`: `node scripts/stamp-skills.mjs` writes them into the thirteen files, and `100x validate` fails when one disagrees.
## The Claude plugin

Anthropic's plugin directory reads one folder of a repository, the one that holds `.claude-plugin/plugin.json`, and installs only that folder. This repository holds the CLI, the tests and the benchmarks too, so the plugin is `plugins/100x/`: the thirteen skills, a manifest, a README, an icon and the two notices. The directory refuses symbolic links, so the skills are real copies, and `node scripts/build-claude-plugin.mjs` writes them. Run it after you change a skill, the version, `LICENSE` or `NOTICE.md`. `--check` says whether the folder is current, and CI runs it. The README and the icon are the only files written by hand. The README is the listing text, and `test/claude-plugin.test.mjs` fails when a skill mentions something that leaves the machine and the README does not.

The plugin carries the skills and not the tool. A plugin install copies one folder, and the skills call `100x` on PATH, so the README tells people to install the tool from npm as well. The directory's checklist is at <https://claude.com/docs/plugins/pre-submission-checklist>. `claude plugin validate ./plugins/100x` runs the part of it that Claude Code can.

## Verify the repository

```bash
npm test                      # every test, including the ones that drive a real browser and seeded defects the matrix must catch
npm run test:fast             # the same without the browser tests: run it after every change, and npm test before you commit
100x validate --prose         # skill structure, the Agent Skills spec rules, links, command names, prose lint
npm run validate:spec         # the same thirteen skills through `skills-ref`, the specification's own validator
100x doctor --deep            # the install on this machine, including a real browser launch
```

The picture of the report page at the top of this file is stamped with the page it was drawn from. `npm test` fails when the page changes and the picture does not. `node scripts/readme-picture.mjs <page.html>` redraws it from a page the command in the `morning` row above wrote, and stamps it.

## The trust checks

`ci-green` in `.github/workflows/ci.yml` is the one check to require in branch protection. It waits for `test`, `skill-lint`, `scorecard` and `coderabbit`, and fails when one failed, was cancelled or was skipped (`scripts/ci-green.mjs`). What each one proves, and what it does not:

| Check | Proves | Does not prove |
|---|---|---|
| `skill-lint` | the skills hold none of a short list of findings scanners named before: a switch that drops the owner's settings, a switch that turns approvals off, a download piped into a shell, hidden characters, injection phrases, credentials | that Snyk, Socket or Gen Agent Trust Hub pass. It is a guard, not a scanner |
| `scorecard` | OpenSSF Scorecard in local mode, on a clean export of the commit, meets the floors in `.github/scorecard-policy.json` | the checks that need GitHub's API (branch protection, code review, SAST). The published result is judged by `audit-status` |
| `coderabbit` | the CodeRabbit app finished reviewing the head commit, and has no open "changes requested" review | that its comments were read or fixed. `.coderabbit.yaml` sets `fail_commit_status` so an error fails the check |

When a check is red, open this first:

- `skill-lint`: run `node scripts/skill-lint.mjs`. Each line is `file:line rule: message`, and `why` says which scanner finding the rule guards.
- `scorecard`: run `node scripts/trust.mjs --only scorecard`. The first line says which floor was missed.
- `coderabbit`: open the CodeRabbit review on the pull request. The check ends red for an open "changes requested" review, a review that errored, or no review within 25 minutes. When the app is down or rate limited, there is no finished review, and the gate says so and fails: that is not a pass. Comment `@coderabbitai review` on the pull request to ask again, and re-run the job when the review is done. Do not take the job out of `ci-green` to get past an outage.
- `test`: open the failing leg of the matrix, and run `npm run test:fast` on your checkout.
- `ci-green`: it is red because one of the four above is not green. Its first lines list each job and its result.
- `audit-status` (a separate workflow): run `node scripts/audit-status.mjs`. The first line says PASS, NOT VERIFIED or FAIL, and the table shows each skill and partner.

Every one of these scripts answers `--help`.

A draft pull request is not reviewed (`drafts: false` in `.coderabbit.yaml`), so `coderabbit` prints SKIPPED for it, says that this is not a pass, and finishes green. A draft cannot be merged, and marking it ready for review starts `ci` again, which then waits for the review. A newer push to a pull request cancels the `ci` run of the older commit.

On a push to `main` there is no pull request to read, so `coderabbit` prints SKIPPED, says that this is not a pass, and finishes green. The review of a change happened on its pull request.

GitHub stops a scheduled workflow after 60 days without activity in the repository, and a push to `main` or a run by hand starts `audit-status` again.

`.github/workflows/audit-status.yml` is separate and never runs on a pull request, so a scan that skills.sh owes does not fail a push. Each day and on every push to main it reads the audits skills.sh published for the three partners, judges them against `.github/skills-audit-policy.json` (`100x` must pass Gen Agent Trust Hub and Socket and be no worse than Warn at Snyk, every other skill must be no worse than its recorded ceiling), reads the Scorecard result published for main, and writes the badge files to the `badges` branch. An audit older than the last change to its skill is "pending", a warning for 7 days and a failure after. Socket is judged by its alert count, because its `risk` field does not match the page. A Socket Fail can only be seen on the page. The workflow `.github/workflows/scorecard.yml` publishes the Scorecard result, and follows the rules Scorecard sets for that.

`npm run trust` runs `skill-lint`, the live audit read and the Scorecard local check on your checkout, each with the script CI runs (`scripts/trust.mjs`). Scorecard needs its `scorecard` command on your PATH, or `SCORECARD_BIN`. A check that cannot run, or an audit read that says NOT VERIFIED, is reported as not confirmed, and the headline then says NOT COMPLETE, never PASS. `npm run trust -- --only audit-status` prints one check in full. CodeRabbit is not in it, because it reviews a pull request. The exit code is 1 only when a check failed, so read the first line: NOT COMPLETE exits 0 on purpose, since a skill you just changed shows NOT VERIFIED until skills.sh scans it again, and that is not your failure.

The trust badges under the `ci` badge of the README and its 19 translations are written from one list in `scripts/trust-badges.mjs` (`node scripts/trust-badges.mjs`, or `--check`), and `test/trust-badges.test.mjs` fails when a copy differs. A badge goes in the change that shows its gate green on `main`, and not before: OpenSSF Scorecard reads the result `scorecard.yml` published, and the CodeRabbit badge counts the pull requests CodeRabbit reviewed. The skills.sh badges wait for the audits to pass.

Not built: a scan of the skills with `snyk-agent-scan` in CI. It needs a `SNYK_TOKEN` of the owner's and its output could not be read here, so a job for it would be a guess. Run `uvx snyk-agent-scan` yourself before a release.

## Make a release

A release is one file, `100x-engineer-skill-<version>.tgz`, built by `.github/workflows/release.yml` when a tag `v<version>` is pushed.

1. Change `version` in `package.json` and in the README badge, then run `npm run stamp` and `npm run plugin`. The root README is inside the release file, so it has to be final before step 2.
2. Take the checksum of the file the workflow will build. Run the workflow by hand from the Actions tab on the release branch (`gh workflow run release.yml --ref <branch>`): a run started by hand builds the file, prints the checksum and publishes nothing. Take the checksum from that run. `npm pack --ignore-scripts` on your own machine packs the same files but can compress them to other bytes, because the compression library comes with Node. For 0.1.4 a local pack under Node 26 and the workflow under Node 22 gave the same files and two different SHA-256 values. For 0.1.3, a pack on a clean export of the tag gave the same SHA-256 as the published file.
3. Name the version and the checksum on `docs/install.md` and in the plugin README. Neither is inside the release file. `test/install-pin.test.mjs` lists every place.
4. Merge to `main`, then push the tag. The workflow builds the file, compares its SHA-256 with the one on the install page and stops when they differ, attests the file and `SHA256SUMS`, and publishes both on the release with the attestation as `100x-engineer-skill-<version>.intoto.jsonl`.
5. Check the result with `gh attestation verify`, as [docs/install.md](install.md#check-where-a-release-was-built) says.

The workflow asks for write access only in the job that publishes. Every action it uses is pinned to a commit, and Dependabot opens one pull request a week at most to move them.
