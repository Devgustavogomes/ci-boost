# Coverage with ci-boost

Each machine measures only its share, so the parts must be merged. Two things make the obvious setup lose data:

- **Retries.** When a file fails, ci-boost runs the batch command again just for it. A fixed output directory gets overwritten, so each execution needs its own.
- **Re-runs.** "Re-run failed jobs" skips what already passed. The second attempt has no coverage for those files, so the parts of every attempt must be kept. Put `github.run_attempt` in the artifact name and leave out `overwrite`.

If a machine is killed halfway, the files it had finished are skipped by the resume but their coverage is lost.
Tell the user, or have them use "Re-run all jobs" when the number matters.

## Jest

Point the batch `command` at a script:

```bash
#!/usr/bin/env bash
coverage_directory=$(mktemp -d)

xargs npx jest --maxWorkers=2 \
  --reporters=default --reporters="$CI_BOOST_JEST_REPORTER" \
  --coverage --coverageReporters=json --coverageDirectory="$coverage_directory" \
  --runTestsByPath < "$CI_BOOST_TASKS_FILE"
jest_exit_code=$?

mkdir -p coverage-parts
mv "$coverage_directory/coverage-final.json" "coverage-parts/$(basename "$coverage_directory").json"
exit "$jest_exit_code"
```

In the `machine` job, after `run`:

```yaml
- if: always()
  uses: actions/upload-artifact@v4
  with:
    name: coverage-part-${{ matrix.machine }}-${{ github.run_attempt }}
    path: coverage-parts/
```

In a job with `needs: finish`, merge them. `nyc` must be a dev dependency:

```yaml
- uses: actions/download-artifact@v4
  with:
    pattern: coverage-part-*
    path: coverage-parts
    merge-multiple: true
- run: npx nyc report --temp-dir=coverage-parts --exclude-after-remap=false --reporter=lcovonly --reporter=text
```

Jest checks `coverageThreshold` on each machine, where it always looks too low. Turn it off in the batch
(`--coverageThreshold='{}'`) and check it on the merged report.

## Other runners

Same three steps: a unique output per execution, an artifact name with the attempt, and a merge at the end.
For pytest with `pytest-cov`, set a unique `COVERAGE_FILE` per execution (`.coverage.<random>`), upload hidden files
(`include-hidden-files: true`), and run `coverage combine` before the report.

Compare the merged total with the one from the old CI. They should match.
