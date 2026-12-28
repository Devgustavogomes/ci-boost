# Batch recipes by test runner

A batch command receives the tasks in `CI_BOOST_TASKS_FILE`, one per line, and appends one JSON line per finished task
to `CI_BOOST_RESULTS_FILE`:

```json
{"task":"src/cart.spec.ts","status":"passed","seconds":1.2}
```

- `task` must be the exact text that `list` printed.
- `status` is `passed` or `failed`. A task that was skipped counts as `passed`.
- A task without a line counts as failed, so a crash never turns into a false green.
- `list` must exit with an error when the runner does. Do not pipe the runner directly, because the pipe hides its exit code.
- Write each line as the task ends. That is what lets a re-run skip it if the job is cut short.

Contents: [Jest](#jest) · [Vitest](#vitest) · [pytest](#pytest) · [Any other runner](#any-other-runner)

## Jest

The reporter is built in. Nothing to write:

```json
{
  "name": "unit",
  "list": "files=$(npx jest --listTests) && echo \"$files\" | sed \"s|$(pwd -P)/||\"",
  "command": "xargs npx jest --reporters=default --reporters=\"$CI_BOOST_JEST_REPORTER\" --maxWorkers=2 --runTestsByPath < \"$CI_BOOST_TASKS_FILE\"",
  "parallelTasks": 2
}
```

A command-line `--reporters` replaces the ones in the Jest config, so repeat those the project needs.

## Vitest

Save as `ci-boost-vitest-reporter.mjs` (Vitest 3 or newer):

```js
import { appendFileSync } from 'node:fs';

export default class CiBoostReporter {
  onTestModuleEnd(module) {
    const { duration, collectDuration, setupDuration } = module.diagnostic();
    const result = {
      task: module.relativeModuleId,
      status: module.ok() ? 'passed' : 'failed',
      seconds: (duration + collectDuration + setupDuration) / 1000,
    };
    appendFileSync(process.env.CI_BOOST_RESULTS_FILE, `${JSON.stringify(result)}\n`);
  }
}
```

```json
{
  "name": "unit",
  "list": "npx vitest list --filesOnly",
  "command": "xargs npx vitest run --reporter=default --reporter=./ci-boost-vitest-reporter.mjs --maxWorkers=2 < \"$CI_BOOST_TASKS_FILE\"",
  "parallelTasks": 2
}
```

Vitest treats each path as a filter, so `src/a.test.ts` also matches `packages/x/src/a.test.ts`. The extra file only costs time.

## pytest

Save as `ci_boost_pytest.py` in the root:

```python
import json
import os

import pytest

seconds_by_file = {}
failed_files = set()


def file_of(nodeid):
    return nodeid.split("::")[0]


def pytest_runtest_logreport(report):
    file = file_of(report.nodeid)
    seconds_by_file[file] = seconds_by_file.get(file, 0) + report.duration
    if report.failed:
        failed_files.add(file)


@pytest.hookimpl(wrapper=True)
def pytest_runtest_protocol(item, nextitem):
    outcome = yield
    file = file_of(item.nodeid)
    if nextitem is None or file_of(nextitem.nodeid) != file:
        status = "failed" if file in failed_files else "passed"
        result = {"task": file, "status": status, "seconds": seconds_by_file[file]}
        with open(os.environ["CI_BOOST_RESULTS_FILE"], "a") as results:
            results.write(json.dumps(result) + "\n")
    return outcome
```

```json
{
  "name": "pytest",
  "list": "collected=$(python -m pytest --collect-only -q) || { echo \"$collected\" >&2; exit 1; }; echo \"$collected\" | grep :: | cut -d: -f1 | sort -u",
  "command": "xargs python -m pytest -p ci_boost_pytest < \"$CI_BOOST_TASKS_FILE\""
}
```

- `python -m pytest` puts the root on the import path, which `-p` needs. Use the project's own launcher, such as `uv run python` or `poetry run python`.
- If the pytest config already has `-q` in `addopts`, remove it from `list`: with two, pytest stops printing the test names.
- The plugin expects the tests of a file to run together. That is not true with `pytest-xdist`, with random order plugins, or with parametrized session fixtures. For xdist, let ci-boost split the work across machines instead.

## Any other runner

In order of preference:

1. **A hook or custom reporter** that appends the line when each file ends.
2. **A report file**, such as JUnit XML, converted when the command ends. Still fine, but if the job is cut short nothing was saved.
3. **`{file}` tasks**, when the runner starts quickly. Nothing to report.

Whatever the choice, exit with the runner's own exit code. If the command fails and no task does, ci-boost
fails the whole batch.
