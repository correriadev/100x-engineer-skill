# Install, in full

The short version is in the [README](../README.md#install). This page has every option and every file the installer touches.

100x is two parts. The skills are folders an agent reads. They call one command line tool, `100x`, for what a prompt cannot do: the clock, the screenshots, the judge, the checks and the report. Both parts are in this repo. You need Node 22 or newer. Playwright is found in the project or in `~/.100x`. If neither has it, `100x browsers` installs it into `~/.100x`.

This edition bundles the Workbench engineering skills and their Python tools.
Install from the intended revision of `correriadev/100x-engineer-skill`.

### From this fork

Clone this fork and run the installer from its root.

```bash
git clone https://github.com/correriadev/100x-engineer-skill.git
cd 100x-engineer-skill
./scripts/install.sh --dry-run   # preview
./scripts/install.sh
```

The engineering tools use Python 3.12+, SQLite 3.37+, and Git. Run
`100x help workbench` to see the commands for the bundled tools. On Windows,
run `node bin/100x.mjs install` from the checkout in PowerShell.

The installer makes symlinks, a few small files and the folders for them, and nothing else. It never writes through a symlink it finds in the way.

- `~/.100x/` with the CLI link in `bin/`, `repo` (where this checkout lives), `config.json`, `profile.md` and a record of what it made (`install.json`).
- `~/.local/bin/100x`, so `100x` works in any shell that has that folder on its PATH.
- One link for each skill in `~/.agents/skills`: `100x` and its modes `100x-mockup`, `100x-wrapup`, `100x-overnight`, `100x-report`, `100x-setup`, `100x-continue`, `100x-judge`, `100x-grind`, `100x-solo`, `100x-status`, `100x-adhd` and `100x-bakeoff`. Claude Code, Codex, OpenCode and Cursor read their own skills folders instead. When one is on your machine the installer says so at the end and prints the command that links the skills there too (`--also claude,codex,opencode,cursor`).
- Links for the engineering skills `project-mapper`, `new-scope`, `execute-scope`, and `qa-scope` in the same skill directories.
- One more link, for the helper skill `unslop-text`. It points at the pinned copy in `vendor/`, and the run uses it as `100x text`. A link you made to your own copy is kept unless you pass `--force`. Pass `--unslop-text <dir>` to link a checkout, or `--no-unslop` to skip it. An older install that linked `unslop-design` loses that link the next time you run the installer, and gets back the one you had made before.

Run it again any time. It reports `unchanged` for what is already right. It never replaces a real folder or file, and it replaces a link that points elsewhere only with `--force`. A `git pull` in this repo updates the install because everything is a link.

### Original upstream pinned release

For the original upstream 100x, each release has one file,
`100x-engineer-skill-<version>.tgz`. Verify its SHA-256 before installing.

- Version: `0.1.1`
- SHA-256: `1a745ddade5db30a413baafe8dc7e1ef91bc9b8c4486d8be220b047013257118`

On macOS and Linux:

```bash
curl -fsSLO https://github.com/DeadInternetStudios/100x-engineer-skill/releases/download/v0.1.1/100x-engineer-skill-0.1.1.tgz &&
echo "1a745ddade5db30a413baafe8dc7e1ef91bc9b8c4486d8be220b047013257118  100x-engineer-skill-0.1.1.tgz" | shasum -a 256 -c - &&
npm install -g ./100x-engineer-skill-0.1.1.tgz &&
100x install
```

The check prints `100x-engineer-skill-0.1.1.tgz: OK`. Each line runs only if the one before it worked, so a wrong checksum stops the chain and nothing is installed.

On Windows, in PowerShell:

```powershell
curl.exe -fsSLO https://github.com/DeadInternetStudios/100x-engineer-skill/releases/download/v0.1.1/100x-engineer-skill-0.1.1.tgz
if ((Get-FileHash .\100x-engineer-skill-0.1.1.tgz -Algorithm SHA256).Hash -eq '1a745ddade5db30a413baafe8dc7e1ef91bc9b8c4486d8be220b047013257118') { npm install -g .\100x-engineer-skill-0.1.1.tgz; if ($LASTEXITCODE -eq 0) { 100x install } } else { Write-Error 'The checksum does not match. Nothing was installed.' }
```

The install line puts the tool on your PATH, with the skills inside the package. `100x install` does what the installer above does, from there. To update, install the newer release the same way, with the checksum this page names for it, then run `100x install` again. `npm update -g` does not look for releases, because the package came from a file.

What 100x downloads later is pinned too. `100x browsers` installs Playwright 1.65.1 and `100x helper setup` installs `@cursor/sdk` 1.4.2. The tool holds an exact version and the npm integrity hash (SHA-512) for every package in both: Playwright and playwright-core, and the SDK with its dependencies, its zod peer and the platform package for your machine. It asks npm for each of them by exact name, so a range that the SDK publishes cannot pick a newer release. It installs with package scripts off (`--ignore-scripts`), so nothing from a package runs during the install, and checks every hash right after. Only then does it run a browser download or the helper. On a mismatch it deletes the package from `node_modules`, from the prefix's `package.json` and from both lockfiles, so a later install cannot bring it back, and stops. The browser build is the one that Playwright version names.

### On Windows

The same ways work in PowerShell, cmd and Git Bash. Three things differ.

- **A POSIX shell.** The commands you set for a judge or a prototype, such as `review.command`, are written for `sh` with `$VARIABLES`. 100x runs them with the `sh.exe` that Git for Windows installs. It looks on PATH and in the usual Git folders, and `X100_SH` names another one. Claude Code needs Git for Windows too, so you probably have it already.
- **Links.** Windows lets only an administrator, or a machine in Developer Mode, make a symlink. The installer tries one and, when Windows refuses, makes a junction for each skill folder, which the agent apps read the same way. The `100x` program is two small launchers that run `node` on this checkout, `100x.cmd` for cmd and PowerShell and `100x` for Git Bash. The installer says which kind it made. `100x doctor` counts all three as installed, and `--uninstall` removes them. `X100_NO_SYMLINK=1` asks for the junction and launcher path even where symlinks work.
- **Folders.** The launchers go to `%USERPROFILE%\.local\bin`, which is not on PATH until you add it in Windows Settings (search for "environment variables"). `npm install -g` puts `100x` on PATH by itself. Playwright keeps its browsers in `%LOCALAPPDATA%\ms-playwright`.

A `git pull` in this repo updates the install, because the junctions and launchers point at this checkout.

### With skills.sh

The upstream skills.sh listing supplies the original skills. For this edition,
use the fork installer above to keep the CLI and engineering skills on the
same revision.

Every skill is complete in its own folder, so one installed alone is not broken. It names the other skills by their names and prints the guides they share with `100x ref <name>`, and `100x validate` fails on any skill that points at a file outside its own folder. The `skills` tool counts installs anonymously. `DISABLE_TELEMETRY=1` turns that off.
