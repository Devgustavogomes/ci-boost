import { readTimings, writeTimings } from '../timingsStore.ts';
import { readPlan, readProgress, type Progress, type Results, type Timings } from '../state.ts';

interface SuiteOutcome {
  measured: Timings;
  unfinished: string[];
}

export async function finish(suites: string[]): Promise<void> {
  const measuredBySuite = new Map<string, Timings>();
  const unfinishedTasks: string[] = [];

  for (const suite of suites) {
    const { measured, unfinished } = readSuiteOutcome(suite);
    if (unfinished.length > 0) unfinishedTasks.push(...unfinished);
    else measuredBySuite.set(suite, measured);
  }

  if (measuredBySuite.size > 0) await saveTimings(measuredBySuite).catch(warnTimingsNotSaved);
  if (unfinishedTasks.length > 0) throw new Error(`Pending or failed tasks:\n${unfinishedTasks.join('\n')}`);
  console.log('Every task passed');
}

function readSuiteOutcome(suite: string): SuiteOutcome {
  const plan = readPlan(suite);
  const progressByMachine = plan.machines.map((_, index) => readProgress(suite, index + 1, plan));
  const results: Results = Object.assign({}, ...progressByMachine.map((progress) => progress.results));

  const tasks = plan.machines.flatMap(({ batches }) => batches).flatMap((batch) => batch.tasks);
  return {
    measured: { tasks: secondsByTask(results), startup: averageStartup(progressByMachine) },
    unfinished: tasks.filter((task) => results[task]?.status !== 'passed'),
  };
}

function secondsByTask(results: Results): Timings['tasks'] {
  return Object.fromEntries(Object.entries(results).map(([task, { seconds }]) => [task, seconds]));
}

function averageStartup(progressByMachine: Progress[]): Timings['startup'] {
  const samplesByBatch = new Map<string, number[]>();
  for (const [batch, seconds] of progressByMachine.flatMap(({ startup }) => Object.entries(startup))) {
    samplesByBatch.set(batch, [...(samplesByBatch.get(batch) ?? []), seconds]);
  }
  return Object.fromEntries([...samplesByBatch].map(([batch, samples]) => [batch, average(samples)]));
}

async function saveTimings(measuredBySuite: Map<string, Timings>): Promise<void> {
  const timingsBySuite = new Map<string, Timings>();
  for (const [suite, measured] of measuredBySuite) {
    const previous = await readTimings(suite);
    timingsBySuite.set(suite, {
      tasks: averageWithPrevious(previous.tasks, measured.tasks),
      startup: averageWithPrevious(previous.startup, measured.startup),
    });
  }
  await writeTimings(timingsBySuite);
}

function averageWithPrevious(previous: Record<string, number>, measured: Record<string, number>): Record<string, number> {
  const merged = { ...previous };
  for (const [name, seconds] of Object.entries(measured)) {
    merged[name] = ((previous[name] ?? seconds) + seconds) / 2;
  }
  return merged;
}

function average(values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

// Without this run's timings the next plan just uses the previous ones: no reason to fail the CI.
function warnTimingsNotSaved(error: Error): void {
  console.log(`::warning::Timings not saved: ${error.message}`);
}
