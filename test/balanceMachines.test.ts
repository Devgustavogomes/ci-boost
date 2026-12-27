import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balanceMachines, type Workload } from '../src/balanceMachines.ts';
import type { Timings } from '../src/state.ts';

function workload(tasks: string[], batch: string | null = null, parallelTasks = 1): Workload {
  return { batch, tasks, parallelTasks, firstMachineExtraSeconds: 0 };
}

function timings(tasks: Timings['tasks'], startup: Timings['startup'] = {}): Timings {
  return { tasks, startup };
}

function summary({ batches, seconds }: { batches: { batch: string | null }[]; seconds: number }) {
  return [batches.map(({ batch }) => batch).join('+'), seconds];
}

test('balances machines by time, not by task count', () => {
  const machines = balanceMachines([workload(['a', 'b', 'c', 'slow'])], timings({ slow: 60, a: 20, b: 20, c: 20 }), 2);

  assert.deepEqual(machines, [
    { batches: [{ batch: null, tasks: ['slow'] }], seconds: 60 },
    { batches: [{ batch: null, tasks: ['a', 'b', 'c'] }], seconds: 60 },
  ]);
});

test('estimates a new task as the average of the known ones', () => {
  const [machine] = balanceMachines([workload(['a', 'b', 'new'])], timings({ a: 10, b: 20 }), 1);
  assert.equal(machine?.seconds, 45);
});

test('does not create an empty machine', () => {
  assert.equal(balanceMachines([workload(['a', 'b'])], timings({}), 5).length, 2);
});

test('gives more machines to the slowest batch', () => {
  const measured = timings({ a: 30, b: 30, c: 30, light: 10 }, { app: 5, worker: 5 });
  const machines = balanceMachines([workload(['a', 'b', 'c'], 'app'), workload(['light'], 'worker')], measured, 4);

  assert.deepEqual(machines.map(summary), [
    ['app', 35],
    ['app', 35],
    ['app', 35],
    ['worker', 15],
  ]);
});

test('stops adding machines once the slowest task runs alone', () => {
  const machines = balanceMachines([workload(['slow', 'a', 'b'])], timings({ slow: 100, a: 10, b: 10 }), 10);
  assert.equal(machines.length, 2);
});

test('rejects fewer machines than batches', () => {
  assert.throws(() => balanceMachines([workload(['a'], 'x'), workload(['b'], 'y')], timings({}), 1), /At least 2 machines/);
});

test('a batch that runs tasks in parallel needs fewer machines', () => {
  const measured = timings({ a: 40, b: 40, c: 40, d: 40, alone1: 40, alone2: 40 });
  const parallel = workload(['a', 'b', 'c', 'd'], 'parallel', 2);
  const serial = workload(['alone1', 'alone2'], 'serial');

  assert.deepEqual(balanceMachines([parallel, serial], measured, 3).map(summary), [
    ['parallel', 40],
    ['parallel', 40],
    ['serial', 80],
  ]);
});

test('gives fewer tasks to the first machine when it has extra work', () => {
  const measured = timings({ a: 10, b: 10, c: 10, d: 10 });
  const unit = { ...workload(['a', 'b', 'c', 'd'], 'unit'), firstMachineExtraSeconds: 20 };
  const machines = balanceMachines([unit], measured, 2);

  assert.deepEqual(machines.map(({ batches, seconds }) => [batches[0]?.tasks.length, seconds]), [
    [1, 30],
    [3, 30],
  ]);
});

test('a machine that would finish early takes part of the slowest batch', () => {
  const measured = timings({ a: 30, b: 30, c: 30, d: 30, light: 10 }, { app: 10, standalone: 10 });
  const machines = balanceMachines([workload(['a', 'b', 'c', 'd'], 'app'), workload(['light'], 'standalone')], measured, 2);

  assert.deepEqual(machines.map(summary), [
    ['app', 70],
    ['standalone+app', 90],
  ]);
});

test('does not mix batches when starting another one costs more than it saves', () => {
  const measured = timings({ a: 30, b: 30, light: 60 }, { app: 50 });
  const machines = balanceMachines([workload(['a', 'b'], 'app'), workload(['light'], 'standalone')], measured, 2);

  assert.deepEqual(machines.map(summary), [
    ['app', 110],
    ['standalone', 60],
  ]);
});
