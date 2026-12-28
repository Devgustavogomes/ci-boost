import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import type { Batch } from './config.ts';
import { runShell } from './shell.ts';
import type { Results, TaskResult } from './state.ts';

const RESULTS_POLL_INTERVAL_MS = 2_000;
const MAX_FAILURES_TO_RETRY_ALONE = 5;
const JEST_REPORTER = join(import.meta.dirname, `jestReporter${extname(import.meta.filename)}`);

export type BatchCommand = Pick<Batch, 'command' | 'parallelTasks'>;

interface ReportedResult extends TaskResult {
  task: string;
}

interface BatchRun {
  results: Results;
  seconds: number;
}

export interface BatchListener {
  onResults: (results: Results) => void;
  onStartupMeasured: (seconds: number) => void;
}

export async function runBatchRetryingFailuresAlone(
  { command, parallelTasks }: BatchCommand,
  tasks: string[],
  { onResults, onStartupMeasured }: BatchListener,
): Promise<void> {
  const { results, seconds } = await runBatch(command, tasks, onResults);
  const failedTasks = tasks.filter((task) => results[task]?.status === 'failed');
  if (failedTasks.length === 0) return onStartupMeasured(startupSeconds(results, seconds, parallelTasks));

  const alreadyRanAlone = tasks.length === 1;
  if (alreadyRanAlone || failedTasks.length > MAX_FAILURES_TO_RETRY_ALONE) return;

  for (const task of failedTasks) {
    console.log(`Retrying alone, in a new process: ${task}`);
    const { results: resultsAlone } = await runBatch(command, [task], onResults);
    if (resultsAlone[task]?.status === 'passed') reportTaskThatOnlyPassedAlone(task);
  }
}

export function startupSeconds(results: Results, batchSeconds: number, parallelTasks: number): number {
  const taskSeconds = Object.values(results).map(({ seconds }) => seconds);
  const usedLanes = Math.min(parallelTasks, taskSeconds.length);
  const secondsRunningTasks = taskSeconds.reduce((total, seconds) => total + seconds, 0) / usedLanes;
  return Math.max(0, batchSeconds - secondsRunningTasks);
}

function reportTaskThatOnlyPassedAlone(task: string): void {
  const message = `Failed in the batch but passed alone, another task probably interfered: ${task}`;
  console.log(`::warning::${message}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ⚠️ ${message}\n`);
}

async function runBatch(command: string, tasks: string[], onResults: BatchListener['onResults']): Promise<BatchRun> {
  const directory = mkdtempSync(join(tmpdir(), 'ci-boost-'));
  const tasksFile = join(directory, 'tasks.txt');
  const resultsFile = join(directory, 'results.jsonl');
  writeFileSync(tasksFile, `${tasks.join('\n')}\n`);
  writeFileSync(resultsFile, '');

  let reportedCount = 0;
  const publishNewResults = () => {
    const results = readResults(resultsFile);
    const count = Object.keys(results).length;
    if (count === reportedCount) return;
    reportedCount = count;
    onResults(results);
  };

  const polling = setInterval(publishNewResults, RESULTS_POLL_INTERVAL_MS);
  const { exitCode, seconds } = await runShell(command, {
    CI_BOOST_TASKS_FILE: tasksFile,
    CI_BOOST_RESULTS_FILE: resultsFile,
    CI_BOOST_JEST_REPORTER: JEST_REPORTER,
  });
  clearInterval(polling);

  const results = settleResults(tasks, readResults(resultsFile), exitCode);
  onResults(results);
  return { results, seconds };
}

export function settleResults(tasks: string[], results: Results, exitCode: number | null): Results {
  const settled = Object.fromEntries(tasks.map((task) => [task, results[task] ?? failed(0)]));
  const hasFailedTask = Object.values(settled).some(({ status }) => status === 'failed');
  const hasUnexplainedFailure = exitCode !== 0 && !hasFailedTask;
  if (!hasUnexplainedFailure) return settled;

  return Object.fromEntries(Object.entries(settled).map(([task, { seconds }]) => [task, failed(seconds)]));
}

function failed(seconds: number): TaskResult {
  return { status: 'failed', seconds };
}

function readResults(resultsFile: string): Results {
  const completeLines = readFileSync(resultsFile, 'utf8').split('\n').slice(0, -1);
  const results = completeLines.map((line): ReportedResult => JSON.parse(line));
  return Object.fromEntries(results.map(({ task, status, seconds }) => [task, { status, seconds }]));
}
