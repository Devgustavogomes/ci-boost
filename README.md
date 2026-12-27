# ci-boost

[![npm](https://img.shields.io/npm/v/ci-boost)](https://www.npmjs.com/package/ci-boost)
[![license: MIT](https://img.shields.io/npm/l/ci-boost)](LICENSE)

**Split your CI across machines by measured time, and resume from where it failed.**

Splitting tests by file count leaves one machine working while the others sit idle. ci-boost measures
how long each task takes, builds machines that finish at about the same time, and reruns only what failed.

- **Balanced by time.** Each run measures every task, and the next run uses those timings.
- **Startup aware.** The time a test runner takes to boot is measured too, so the plan knows what an extra machine costs.
- **Resumable.** "Re-run failed jobs" skips everything that already passed.
- **Any tool, any language.** A task is a shell command. Jest, Vitest, Playwright, pytest, lint and builds all work.
- **No server, no account.** Timings live in a git ref of your own repository.

## Contents

- [Quick start](#quick-start)
- [What it looks like](#what-it-looks-like)
- [Configuration](#configuration)
- [Batches](#batches)
- [Commands](#commands)
- [How it works](#how-it-works)
- [Limitations](#limitations)
- [Contributing](#contributing)

## Quick start

Requires Node.js 22.18 or newer and GitHub Actions.

```sh
npm install --save-dev ci-boost
npx ci-boost init
```

`init` creates three files and never overwrites an existing one:

| File | Purpose |
| --- | --- |
| `ci-boost.config.json` | What to run and on how many machines |
| `.github/workflows/ci-boost.yml` | The `plan` → `machine` → `finish` jobs |
| `.github/workflows/ci-boost-resume.yml` | Reruns failed machines automatically, up to 3 attempts |

Edit the tasks, commit and push. GitHub only triggers the automatic resume once that workflow is on your default branch.

## What it looks like

### Input

```json
{
  "suites": {
    "tests": {
      "machines": 2,
      "tasks": [
        "node --version",
        { "command": "node {file}", "files": "test/*.js" }
      ]
    }
  }
}
```

### Output

The first plan has no timings yet, so every task weighs the same:

```console
$ npx ci-boost plan tests
Machine 1 (standalone: 3 tasks), ~3s
Machine 2 (standalone: 2 tasks), ~2s
machines=[1,2]
```

`machines` is also written to `$GITHUB_OUTPUT`, ready to be used as a job matrix.

Each machine runs its share. A failure does not stop the other tasks:

```console
$ npx ci-boost run tests 1
Machine 1: 0 already passed, 3 to run
✓ node --version (0.0s)
✓ node test/checkout.js (3.1s)
✗ node test/search.js (0.1s)
Failed tasks:
node test/search.js
```

Run it again and only the failed task is executed:

```console
$ npx ci-boost run tests 1
Machine 1: 2 already passed, 1 to run
✓ node test/search.js (0.0s)
```

`finish` checks every machine and saves the timings:

```console
$ npx ci-boost finish tests
Every task passed
```

The next plan puts the slow task on a machine of its own:

```console
$ npx ci-boost plan tests
Machine 1 (standalone: 1 task), ~3s
Machine 2 (standalone: 4 tasks), ~3s
machines=[1,2]
```

The timings are plain JSON, in seconds:

```console
$ git fetch origin 'refs/ci-boost/*:refs/ci-boost/*'
$ git cat-file blob refs/ci-boost/timings/tests
{"tasks":{"node test/checkout.js":3.05,"node test/cart.js":1.56},"startup":{}}
```

<sub>Command output and decimals are trimmed for readability.</sub>

## Configuration

`ci-boost.config.json` holds one or more suites. Each suite has its own plan, machines and timings.

| Field | Type | Description |
| --- | --- | --- |
| `machines` | integer | Maximum number of machines. Fewer are used when more would not help. |
| `tasks` | list | Commands, each one run in its own process. |
| `batches` | list | Groups of tasks that share one process. See [Batches](#batches). |

A suite needs at least one task or batch. A task is either a command or a command repeated for each file:

| Field | Type | Description |
| --- | --- | --- |
| `command` | string | Must contain `{file}`, which is replaced by the escaped path. |
| `files` | glob | Files to run. `node_modules` is always skipped. |
| `exclude` | list of globs | Optional. Files to leave out. |

Tasks can land on any machine, so they must not depend on each other.

## Batches

Starting one process per file is expensive when the process has to boot an application or a test
runner. A batch hands many tasks to a single process:

```json
{
  "suites": {
    "e2e": {
      "machines": 8,
      "batches": [
        {
          "name": "api",
          "list": "node scripts/list-specs.js",
          "command": "./scripts/run-specs.sh",
          "parallelTasks": 2
        }
      ]
    }
  }
}
```

| Field | Default | Description |
| --- | --- | --- |
| `name` | required | Identifies the batch in the plan and in the timings. |
| `list` | required | Command that prints one task per line. |
| `command` | required | Command that runs the tasks it receives. |
| `parallelTasks` | `1` | How many tasks the command runs at the same time. |
| `firstMachineExtraSeconds` | `0` | Extra work only the first machine does outside the command, such as saving a cache. It gets fewer tasks to make up for it. |

### The batch contract

Your command receives two environment variables:

| Variable | Direction | Content |
| --- | --- | --- |
| `CI_BOOST_TASKS_FILE` | input | The tasks to run, one per line |
| `CI_BOOST_RESULTS_FILE` | output | One JSON line appended as each task ends |

Input:

```text
src/cart.spec.ts
src/checkout.spec.ts
```

Output:

```json
{"task":"src/cart.spec.ts","status":"passed","seconds":1.2}
{"task":"src/checkout.spec.ts","status":"failed","seconds":4.8}
```

- `status` is `passed` or `failed`.
- A task without a result counts as failed.
- If the command fails but no task does, the whole batch counts as failed.

### Measured startup

You do not configure how long a batch takes to boot. ci-boost measures it on every batch that passes:

```text
startup = time of the whole command − time of its tasks ÷ tasks running in parallel
```

A command that takes 90s to run 120s of tasks, two at a time, has a startup of 90 − 120 ÷ 2 = 30s.
The first plan assumes zero, and the following ones use the measured value.

### Failures that only happen next to other tasks

When up to 5 tasks fail in a batch, each one runs again alone, in a new process:

- **Passes alone:** counts as passed, with a warning in the log and in the job summary. Another task in the batch probably interfered with it.
- **Fails again:** counts as failed.

## Commands

| Command | What it does |
| --- | --- |
| `ci-boost init` | Creates the config file and the workflows. |
| `ci-boost plan <suite>` | Splits the tasks across machines and prints the matrix. |
| `ci-boost run <suite> <machine>` | Runs what is left for one machine. |
| `ci-boost finish <suites...>` | Fails if anything is pending, and saves the timings. Use it as the required check. |

Every command exits with `1` on failure. Use `ci-boost <command> --help` for details.

## How it works

```mermaid
flowchart LR
  T[(timings)] --> P[plan]
  P --> M1[machine 1]
  P --> M2[machine 2]
  P --> M3[machine 3]
  M1 --> F[finish]
  M2 --> F
  M3 --> F
  F --> T
```

1. **Plan.** The slowest tasks are placed first, always on the lightest machine. A new task uses the average of the known ones. A machine that would finish early takes part of the slowest batch when that pays for the extra startup.
2. **Run.** Results are written to `ci-boost-state/` as tasks end, and the workflow uploads that directory as an artifact.
3. **Finish.** New timings are averaged with the previous ones, so a single slow run does not distort the plan.

Timings are stored in `refs/ci-boost/timings/<suite>`. They do not show up as branches and do not
trigger workflows. Only the `finish` job needs `contents: write`.

If the timings cannot be read or saved, ci-boost prints a warning and carries on: every task still runs.

## Limitations

- Pull requests from forks run normally but do not update the timings, because their token is read-only.
- Progress is uploaded when a job ends. If the machine itself dies, its share starts over.
- "Re-run all jobs" creates a new plan and starts from scratch. "Re-run failed jobs" resumes.
- Plans expire with the artifact (`retention-days`). After that, use "Re-run all jobs".

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
