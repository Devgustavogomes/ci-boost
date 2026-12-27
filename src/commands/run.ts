import { loadSuite, type Batch } from '../config.ts';
import { runBatchRetryingFailuresAlone } from '../runBatch.ts';
import { runShell } from '../shell.ts';
import { readPlan, readProgress, writeProgress, type PlannedBatch, type Results, type TaskResult } from '../state.ts';

type SaveResults = (results: Results) => void;
type SaveStartup = (batch: string, seconds: number) => void;

export async function run(suite: string, machineNumber: number): Promise<void> {
  const plan = readPlan(suite);
  const machine = plan.machines[machineNumber - 1];
  if (!machine) throw new Error(`Machine ${machineNumber} is not in the plan of suite ${suite}`);

  const progress = readProgress(suite, machineNumber, plan);
  const saveResults: SaveResults = (results) => {
    Object.assign(progress.results, results);
    writeProgress(suite, machineNumber, plan, progress);
  };
  const saveStartup: SaveStartup = (batch, seconds) => {
    progress.startup[batch] = seconds;
    writeProgress(suite, machineNumber, plan, progress);
  };

  const tasks = machine.batches.flatMap((batch) => batch.tasks);
  const isPending = (task: string) => progress.results[task]?.status !== 'passed';
  const pendingTasks = tasks.filter(isPending);
  console.log(`Machine ${machineNumber}: ${tasks.length - pendingTasks.length} already passed, ${pendingTasks.length} to run`);

  for (const { batch, tasks: batchTasks } of machine.batches) {
    await runPendingTasks(suite, { batch, tasks: batchTasks.filter(isPending) }, saveResults, saveStartup);
  }

  const failedTasks = pendingTasks.filter((task) => progress.results[task]?.status === 'failed');
  if (failedTasks.length > 0) throw new Error(`Failed tasks:\n${failedTasks.join('\n')}`);
}

async function runPendingTasks(
  suite: string,
  { batch, tasks }: PlannedBatch,
  saveResults: SaveResults,
  saveStartup: SaveStartup,
): Promise<void> {
  if (tasks.length === 0) return;
  if (batch === null) return runOneByOne(tasks, saveResults);
  return runBatchRetryingFailuresAlone(findBatch(suite, batch), tasks, {
    onResults: saveResults,
    onStartupMeasured: (seconds) => saveStartup(batch, seconds),
  });
}

function findBatch(suite: string, name: string): Batch {
  const batch = loadSuite(suite).batches.find((candidate) => candidate.name === name);
  if (!batch) throw new Error(`Batch "${name}" is in the plan but not in the config`);
  return batch;
}

async function runOneByOne(tasks: string[], saveResults: SaveResults): Promise<void> {
  for (const task of tasks) saveResults({ [task]: await execute(task) });
}

async function execute(task: string): Promise<TaskResult> {
  console.log(`::group::${task}`);
  const { exitCode, seconds } = await runShell(task);
  console.log('::endgroup::');

  const status = exitCode === 0 ? 'passed' : 'failed';
  console.log(`${status === 'passed' ? '✓' : '✗'} ${task} (${seconds.toFixed(1)}s)`);
  return { status, seconds };
}
