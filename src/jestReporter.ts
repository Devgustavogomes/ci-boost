import { appendFileSync, readFileSync } from 'node:fs';
import type { Reporter, Test, TestCaseResult, TestResult } from '@jest/reporters';

const NOT_EXECUTED_STATUSES = ['pending', 'skipped', 'todo', 'disabled'];

interface RunningTask {
  title: string;
  startedAt: number;
  lastResultAt: number;
  hasFailed: boolean;
}

// A test file that is not a task groups several of them: each top-level describe is named after its task,
// and they run in sequence, so a task ends when the first test of the next one shows up.
export default class CiBoostJestReporter implements Pick<Reporter, 'onTestFileStart' | 'onTestCaseResult' | 'onTestFileResult'> {
  private readonly tasks = readFileSync(requiredEnv('CI_BOOST_TASKS_FILE'), 'utf8').split('\n').filter(Boolean);
  private readonly fileStartedAt = new Map<string, number>();
  private readonly runningTaskByFile = new Map<string, RunningTask>();
  private readonly finishedTitlesByFile = new Map<string, string[]>();

  onTestFileStart({ path }: Test): void {
    this.fileStartedAt.set(path, Date.now());
  }

  onTestCaseResult({ path }: Test, result: TestCaseResult): void {
    if (this.taskOfFile(path)) return;

    const now = Date.now();
    const title = topLevelTitle(result);
    const previousTask = this.runningTaskByFile.get(path);
    const isSameTask = previousTask?.title === title;
    if (!isSameTask) this.finishRunningTask(path);

    const startedAt = previousTask?.lastResultAt ?? now - (result.duration ?? 0);
    const runningTask = isSameTask ? previousTask : { title, startedAt, hasFailed: false };
    const hasFailed = runningTask.hasFailed || result.status === 'failed';
    this.runningTaskByFile.set(path, { ...runningTask, lastResultAt: now, hasFailed });
  }

  onTestFileResult({ path }: Test, result: TestResult): void {
    const task = this.taskOfFile(path);
    if (task) {
      const hasFailed = result.numFailingTests > 0 || Boolean(result.testExecError);
      return report(task, hasFailed, Date.now() - (this.fileStartedAt.get(path) ?? Date.now()));
    }

    this.finishRunningTask(path);
    if (result.testExecError) return this.failFinishedTasks(path);
    this.reportFullySkippedTasks(result.testResults);
  }

  private finishRunningTask(path: string): void {
    const runningTask = this.runningTaskByFile.get(path);
    if (!runningTask) return;

    const { title, hasFailed, startedAt, lastResultAt } = runningTask;
    this.reportTitle(title, hasFailed, lastResultAt - startedAt);
    this.finishedTitlesByFile.set(path, [...(this.finishedTitlesByFile.get(path) ?? []), title]);
  }

  // An error outside the tests (afterAll, killed process) does not say which task caused it, so none can be trusted.
  private failFinishedTasks(path: string): void {
    for (const title of this.finishedTitlesByFile.get(path) ?? []) this.reportTitle(title, true, 0);
  }

  // Jest does not emit onTestCaseResult for tests inside describe.skip.
  private reportFullySkippedTasks(results: TestCaseResult[]): void {
    const executedResults = results.filter(({ status }) => !NOT_EXECUTED_STATUSES.includes(status));
    const executedTitles = new Set(executedResults.map(topLevelTitle));
    const skippedTitles = new Set(results.map(topLevelTitle).filter((title) => !executedTitles.has(title)));
    for (const title of skippedTitles) this.reportTitle(title, false, 0);
  }

  private reportTitle(title: string, hasFailed: boolean, milliseconds: number): void {
    const task = this.taskOfTitle(title);
    if (task) report(task, hasFailed, milliseconds);
  }

  private taskOfFile(path: string): string | undefined {
    return this.tasks.filter((task) => isPathOrItsEnd(path, task)).sort(byLength).at(-1);
  }

  private taskOfTitle(title: string): string | undefined {
    return this.tasks.filter((task) => isPathOrItsEnd(task, title)).sort(byLength).at(0);
  }
}

function report(task: string, hasFailed: boolean, milliseconds: number): void {
  const result = { task, status: hasFailed ? 'failed' : 'passed', seconds: milliseconds / 1000 };
  appendFileSync(requiredEnv('CI_BOOST_RESULTS_FILE'), `${JSON.stringify(result)}\n`);
}

function topLevelTitle({ ancestorTitles }: TestCaseResult): string {
  return (ancestorTitles[0] ?? '').replace(/^\[|\]$/g, '');
}

function isPathOrItsEnd(path: string, end: string): boolean {
  return path === end || path.endsWith(`/${end}`);
}

function byLength(a: string, b: string): number {
  return a.length - b.length;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: this reporter only works in a command started by "ci-boost run"`);
  return value;
}
