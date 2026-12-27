import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runBatchRetryingFailuresAlone, settleResults, startupSeconds } from '../src/runBatch.ts';
import type { Results } from '../src/state.ts';

const PASSED = { status: 'passed', seconds: 2 } as const;
const ignoreStartup = () => {};

test('receives the task list and publishes results before the command ends', async () => {
  const updates: Results[] = [];
  const reportFirstThenWait = `
    task=$(head -1 "$CI_BOOST_TASKS_FILE")
    echo "{\\"task\\":\\"$task\\",\\"status\\":\\"passed\\",\\"seconds\\":2}" >> "$CI_BOOST_RESULTS_FILE"
    sleep 3`;

  await runBatchRetryingFailuresAlone({ command: reportFirstThenWait, parallelTasks: 1 }, ['a', 'b'], {
    onResults: (results) => updates.push(results),
    onStartupMeasured: ignoreStartup,
  });

  assert.deepEqual(updates.slice(0, 2), [{ a: PASSED }, { a: PASSED, b: { status: 'failed', seconds: 0 } }]);
});

test('a command that fails without naming a task fails the whole batch', () => {
  assert.deepEqual(settleResults(['a'], { a: PASSED }, 1), { a: { status: 'failed', seconds: 2 } });
});

test('a command that fails naming the task keeps the ones that passed', () => {
  const results: Results = { a: PASSED, b: { status: 'failed', seconds: 1 } };
  assert.deepEqual(settleResults(['a', 'b'], results, 1), results);
});

const FAILS_WITH_NEIGHBORS = `
  count=$(grep -c . "$CI_BOOST_TASKS_FILE")
  while read -r task; do
    status=passed
    if [ "$task" = broken ]; then status=failed; fi
    if [ "$task" = fragile ] && [ "$count" -gt 1 ]; then status=failed; fi
    echo "{\\"task\\":\\"$task\\",\\"status\\":\\"$status\\",\\"seconds\\":1}" >> "$CI_BOOST_RESULTS_FILE"
  done < "$CI_BOOST_TASKS_FILE"
  ! grep -q failed "$CI_BOOST_RESULTS_FILE"`;

test('a task that only fails next to others passes alone, and a really broken one keeps failing', async () => {
  const progress: Results = {};
  await runBatchRetryingFailuresAlone({ command: FAILS_WITH_NEIGHBORS, parallelTasks: 1 }, ['ok', 'fragile', 'broken'], {
    onResults: (results) => Object.assign(progress, results),
    onStartupMeasured: () => assert.fail('a failed batch must not be used as a startup sample'),
  });

  const statuses = Object.fromEntries(Object.entries(progress).map(([task, { status }]) => [task, status]));
  assert.deepEqual(statuses, { ok: 'passed', fragile: 'passed', broken: 'failed' });
});

test('startup is the batch time that no task explains', () => {
  const results: Results = { a: PASSED, b: PASSED, c: PASSED, d: PASSED };
  assert.equal(startupSeconds(results, 34, 1), 26);
  assert.equal(startupSeconds(results, 34, 2), 30);
});

test('startup of a batch with fewer tasks than lanes only counts the used lanes', () => {
  assert.equal(startupSeconds({ a: PASSED }, 12, 4), 10);
});
