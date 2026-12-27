import { appendFileSync } from 'node:fs';
import { balanceMachines } from '../balanceMachines.ts';
import { loadSuite } from '../config.ts';
import { listWorkloads } from '../listWorkloads.ts';
import { writePlan, type Timings } from '../state.ts';
import { readTimings } from '../timingsStore.ts';

export async function plan(suiteName: string): Promise<void> {
  const suite = loadSuite(suiteName);
  const timings = await readTimings(suiteName).catch(planWithoutTimings);
  const machines = balanceMachines(listWorkloads(suite), timings, suite.machines);

  machines.forEach(({ batches, seconds }, index) => {
    const content = batches.map(({ batch, tasks }) => `${batch ?? 'standalone'}: ${countTasks(tasks)}`).join(' + ');
    console.log(`Machine ${index + 1} (${content}), ~${Math.round(seconds)}s`);
  });

  writePlan(suiteName, {
    createdAt: new Date().toISOString(),
    machines: machines.map(({ batches }) => ({ batches })),
  });
  publishOutput('machines', JSON.stringify(machines.map((_, index) => index + 1)));
}

function countTasks({ length }: string[]): string {
  return length === 1 ? '1 task' : `${length} tasks`;
}

// Without timings the split is less balanced, but every task still runs: no reason to block the CI.
function planWithoutTimings(error: Error): Timings {
  console.log(`::warning::Timings not read, splitting without them: ${error.message}`);
  return { tasks: {}, startup: {} };
}

function publishOutput(name: string, value: string): void {
  console.log(`${name}=${value}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
