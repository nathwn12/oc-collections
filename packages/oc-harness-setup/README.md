<p align="center"><img src="assets/icon.svg" width="120" alt="oc-harness-setup icon" /></p>
<h1 align="center">oc-harness-setup</h1>
<p align="center"><strong>A consent-first OpenCode starter for Windows with skills and a doctor gate in one command.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-harness-setup"><img src="https://img.shields.io/npm/v/oc-harness-setup" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows-2b3137" alt="Windows" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install the starter with the official command, then restart OpenCode:

```bash
npx --yes oc-harness-setup setup
```

Setup checks your host, finds your config dir, collects the files and prints a plan before it writes anything. It waits for your `y` at the plan, then backs up the whole config tree to a sibling folder, merges your config, runs the doctor and prints a summary. `--dry-run` changes nothing at all. Restart OpenCode afterwards to pick up the starter.

## Use it

Run `setup` to install the starter, then answer `y` at the plan. The pack puts ten agents on one routing table, seven skills behind seven commands, five playbooks behind `/playbook`, and twelve on-demand references loaded one at a time from an index. Every agent gets a trigger, an owned path set and a check, so a verdict never comes from the author. Each run ends on the doctor gate: a 19-law check names the failing law and its fix. Each written path is journaled with a SHA-256 hash. `setup --uninstall --dry-run` previews first; then `setup --uninstall` restores journaled originals, removes journaled files, and keeps unjournaled files. A 2.0/2.1 host warns before installing; a 1.x host is refused before anything is written.

- `/playbook` matches a task to one of five procedures and copies its steps into the todo before work starts.
- `evolve` turns a repeated workflow into a skill, command, agent or playbook.
- `--uninstall` previews, then restores and removes journaled paths only; `--purge-backups` also deletes backup siblings, and only when you opt in.
- `doctor` passes through to `harness-doctor.mjs`, writes nothing, and exits `0` clean, `1` FAIL, or `2` DRIFT.
- `--dry-run` shows the plan without writing.

There is no config file to edit by hand. Your model, provider, keys, plugins and state are kept while the pack owns runtime policy. The command line is the surface:

| Command | Effect |
| --- | --- |
| `setup` | Install the starter in six ordered stages, then report the doctor verdict. |
| `setup --list-stages` | Print the ordered stage list and exit without writing. |
| `setup --stage <id>` | Run up to and including that stage, then stop. |
| `setup --from <id>` | Start at that stage and run to the end. |
| `setup --ask` | Ask whether to keep your existing config values when an install-owned key collides, then ask "Install the playbooks?"; both default to yes. |
| `setup --allow-downgrade` | Proceed when the prior manifest is newer than this package; without it, setup aborts before writing. |
| `setup --ci` | Print the plan and manifest summary, refuse to mutate, exit `0` (agent-safe print-only run). |
| `evolve <kind> <id>` | Write an artifact from its template, add its required companions, run the doctor and report the verdict. |
| `--dry-run` | Print the plan without writing. |
| `setup --uninstall` | Preview with `--dry-run`/`--ci`, then restore journaled originals and remove journaled files; `--purge-backups` also deletes backup siblings. |
| `doctor` | Run `harness-doctor.mjs` against the config dir, write nothing, exit `0` clean / `1` FAIL / `2` DRIFT. |

Setup records progress in `state/setup-state.yaml` in the config dir. Plain `setup` still runs every stage and remains the upgrade path; recorded progress never makes it skip work.

Uninstall: run `setup --uninstall --dry-run` first, then `setup --uninstall`; add `--purge-backups` only if you also want the backup siblings deleted. Reinstall or upgrade: re-run `setup` (there is no update command); a newer prior manifest aborts before writing unless you pass `--allow-downgrade`. Restart OpenCode afterwards.

The [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-harness-setup/docs/GUIDE.md) covers uninstall and reinstall and upgrade. Setup, upgrade, uninstall and doctor flows are covered by tests.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1` (the manifest `engines` range).
- OpenCode 2.2.0 or newer.
- Windows (10/11 recommended).

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-harness-setup/docs/GUIDE.md)
- [Licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)