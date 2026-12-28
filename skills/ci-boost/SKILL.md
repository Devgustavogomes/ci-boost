---
name: ci-boost
description: Set up, tune or debug ci-boost, the npm package that splits CI tasks across machines by measured time and resumes from what failed. Use it whenever the user mentions ci-boost, `ci-boost.config.json` or a failing `plan`, `run` or `finish` step, and also when they want a faster GitHub Actions pipeline, tests split or sharded across machines, unbalanced shards fixed, or "Re-run failed jobs" to stop repeating what already passed, even if they never name the tool.
---

# ci-boost

ci-boost lists the tasks of a suite, splits them across machines by how long each one took before, and saves the
new timings for the next run. A task is any shell command, so it works with any language. It needs GitHub Actions
and Node.js 22.18 or newer on the runner.

```text
plan ──► machine 1..N (run) ──► finish
 ▲                                 │
 └────────── timings ◄─────────────┘
```

Your job is to end with a CI that runs **exactly the same checks as before**, only faster. A split that silently
drops a test file is worse than a slow CI, so the comparison in step 5 is not optional.

## 1. Read the project before writing anything

Find out:

- **What CI runs today:** every workflow in `.github/workflows/`, its triggers, services, secrets, caches, runners and coverage steps.
- **How tests start:** the test runner, its config, and which files it picks up.
- **What is slow:** with `gh` available, look at a few recent runs (`gh run list`, `gh run view <id> --json jobs`). Splitting only pays when running tests takes much longer than setting up the machine.
- **The setup:** package manager, default branch, monorepo or not, Node version.

If the whole job takes 2 or 3 minutes, or most of it is install time, say so before going on: ci-boost will not
help much there, and a cache might. If the user already asked for the split, go on and repeat this in the summary.

Ask the user only what the repository cannot answer, usually how many machines they are willing to pay for.
Without an answer, start with 4 and say so. Without run history, treat any duration the user gives as unverified.

## 2. Install

In a Node project, add it as a dev dependency with the project's package manager, then create the files:

```sh
npm install --save-dev ci-boost
npx ci-boost init
```

`init` creates `ci-boost.config.json`, `.github/workflows/ci-boost.yml` and `.github/workflows/ci-boost-resume.yml`.
It never overwrites a file. They are a starting point: the config lists example commands, and the workflow
assumes npm and a `main` branch.

In a project without Node, do not add a `package.json` just for this:

- Get the version with `npm view ci-boost version`, and use `npx --yes ci-boost@<that version>` everywhere, including `init` and the local checks.
- In the workflow, keep `actions/setup-node` in the three jobs and remove `npm ci`.
- Set up the project's own language and dependencies in `plan` (if `list` needs them) and `machine`. `finish` needs neither.

Add `ci-boost-state/` to `.gitignore`. It holds the plan and the progress.

## 3. Choose tasks or batches

| Situation | Use |
| --- | --- |
| Lint, type check, build, one-off commands | `tasks` with a plain command |
| Test files that take many seconds each, with a runner that starts fast | `tasks` with `{file}`: one process per file |
| Quick test files, or an expensive boot (app, database, compiler) | `batches`: many files share one process |

`{file}` is the simplest and needs no result reporting, but pays for the runner's startup on every file. With
hundreds of quick files that makes the CI slower than before, so use a batch.

```json
{
  "suites": {
    "tests": {
      "machines": 4,
      "tasks": [
        "npm run lint",
        { "command": "npx playwright test {file}", "files": "e2e/**/*.spec.ts", "exclude": ["e2e/manual/**"] }
      ],
      "batches": [
        {
          "name": "unit",
          "list": "files=$(npx jest --listTests) && echo \"$files\" | sed \"s|$(pwd -P)/||\"",
          "command": "xargs npx jest --reporters=default --reporters=\"$CI_BOOST_JEST_REPORTER\" --maxWorkers=2 --runTestsByPath < \"$CI_BOOST_TASKS_FILE\"",
          "parallelTasks": 2
        }
      ]
    }
  }
}
```

Rules that matter:

- `machines` is a maximum. It must be at least the number of batches, plus one if there are `tasks`, because each batch starts on a machine of its own.
- `parallelTasks` tells the plan how many tasks the command runs at once. It does not make them parallel: match it to the runner's own setting, such as `--maxWorkers`.
- Tasks can land on any machine in any order, so they must not depend on each other. Keep dependent steps in one command.
- Do not configure startup time. It is measured. `firstMachineExtraSeconds` is only for work outside the command, on the first machine only.
- `list` must fail when the runner fails to list. A pipe hides that: with `runner --list | sort`, a file that does not even import disappears from the plan and the CI goes green without it. Capture the output first, as above.
- An existing lint or build job that already runs in parallel can stay where it is. Moving it into `tasks` only helps when it saves a machine.
- Create a second suite only for tasks that need a different environment (services, runner size). Each suite needs its own matrix.

For a batch, the command reads the files from `CI_BOOST_TASKS_FILE` and reports each result to
`CI_BOOST_RESULTS_FILE`. **Read [references/runners.md](references/runners.md)** for tested recipes for Jest, Vitest
and pytest, and for the format to use with any other runner.

## 4. Adapt the workflow

First decide where the jobs live. `needs` does not cross workflow files, so if any job depends on the tests, such
as a deploy, move `plan`, `machine` and `finish` into that workflow and delete the generated `ci-boost.yml`.
Otherwise keep the generated file and give it the **same triggers** the tests had. Timings are shared by the
whole repository, so a workflow that only runs on pull requests works too.

Move what the old test job had into the `machine` job: services, environment, secrets, caches, install command and
runner. Each machine is a fresh runner, so each one needs all of it.

Keep these parts of the template, since the resume depends on them:

- **Artifact names.** `run` finds its previous progress through `ci-boost-plan` and `ci-boost-progress-<suite>-<machine>`. When you rename a suite, change it in every step: `plan`, `run`, `finish`, the download pattern, the upload name and the file path.
- **`if: always()`** on the progress upload and on `finish`. Without it, a failure loses the progress, or skips the check.
- **`overwrite: true`** on uploads, because a re-run uploads the same name again.
- **`contents: write`** only on `finish`, which pushes the timings to a git ref. When adding the jobs to an existing workflow, set permissions per job, because a workflow-level `permissions` would also restrict the jobs that were already there.
- **The workflow name in `ci-boost-resume.yml`.** `workflows: [CI Boost]` must match the `name:` of the workflow that has the jobs. If it does not, the resume never starts and nothing warns you.
- **`fail-fast: false`** on the matrix, so that one failure does not cancel the other machines.

`plan` runs the `list` commands, so that job needs whatever they need. If installing is slow, prefer a `list` that
does not depend on it, such as `find`, as long as it matches the runner's own list.

**Automatic resume and deploys.** The resume workflow re-runs every failed job of the workflow, up to 3 attempts. If
that workflow also deploys or publishes, a failed deploy would be repeated on its own. In that case, make it check
that the `finish` job is the one that failed, or remove the file and keep the manual "Re-run failed jobs".

Artifacts expire after `retention-days`, and a re-run after that has to start over. The template uses 1 day.

Remove the old test job once the new one covers it, otherwise the CI runs everything twice. If other jobs
depend on it, point them to `finish`. A required check that no longer exists blocks every pull request, so either
give `finish` the old check's `name:` or tell the user to change the branch protection before merging.

If the project collects coverage, **read [references/coverage.md](references/coverage.md)**. The obvious way loses
part of it on retries and re-runs.

Validate the result with `npx --yes github-actionlint .github/workflows/*.yml`.

## 5. Prove that it works

`finish` pushes timings to `origin`, so never run it in the user's checkout. Use a copy with a throwaway remote,
where the whole cycle is safe:

```sh
copy=$(mktemp -d) && cp -R . "$copy/project" && git init -q --bare "$copy/remote.git"
cd "$copy/project" && git remote remove origin; git remote add origin "$copy/remote.git"

npx ci-boost plan tests     # shows how the tasks were split
npx ci-boost run tests 1    # repeat for every machine in the plan
npx ci-boost finish tests   # saves the timings; the next plan uses them
```

In that copy, also break one test on purpose: plan, run every machine, and confirm that its machine and `finish` exit with 1.
Fix it and run that machine again. Only the broken file should run.

Then check that nothing was left out. Compare the plan with the test files on disk, not only with the runner's
list, which may be where `list` came from. Explain every difference:

```sh
node -p "JSON.parse(fs.readFileSync('ci-boost-state/plan-tests.json')).machines.flatMap(m => m.batches).flatMap(b => b.tasks).sort().join('\n')"
```

If the project has an environment the machine lacks, such as a database, run at least `plan` and the comparison,
and say what was not tested. Delete the copy at the end.

Do not commit or push unless the user asked for it.

## 6. Tell the user what to expect

- The first CI run has no timings, so it is not balanced yet. Judge the result from the second one on.
- The automatic resume only starts working once its workflow is on the default branch. It also repeats real failures, up to 3 attempts, which costs CI minutes.
- Which check to require in branch protection, and what you removed from the old workflow.
- What you could not test.

## When something goes wrong

| Symptom | Cause |
| --- | --- |
| Tasks passed, but all of them are reported as failed | The names in the results differ from the ones `list` printed. They must be identical, so check absolute against relative paths. |
| `The suite did not list any task` | `list` printed nothing. Run it by hand. Options in the runner's config, such as a quiet flag, can change its output. |
| The automatic resume never starts | Its `workflows:` does not match the workflow name, or it is not on the default branch yet. |
| `At least N machines are needed` | More batches than `machines`. |
| `No plan for suite …` | The plan artifact expired or was not downloaded. Use "Re-run all jobs", or check the artifact names. |
| "Re-run failed jobs" repeats everything | The progress was not uploaded (`if: always()`) or its name does not match the download pattern. |
| `Timings not saved` | `finish` lacks `contents: write`. On pull requests from forks this is expected. |
| `Failed in the batch but passed alone` | Another test in the same process interfered with it. The check stays green, but the test needs a fix. |
| One machine always takes much longer | A single slow file. More machines do not help, so split the file. |
