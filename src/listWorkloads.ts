import { execSync } from 'node:child_process';
import type { Workload } from './balanceMachines.ts';
import type { Batch, Suite } from './config.ts';
import { expandTasks } from './expandTasks.ts';

export function listWorkloads({ tasks, batches }: Suite): Workload[] {
  const standaloneTasks: Workload = {
    batch: null,
    tasks: expandTasks(tasks),
    parallelTasks: 1,
    firstMachineExtraSeconds: 0,
  };
  const workloads = [standaloneTasks, ...batches.map(listBatch)].filter((workload) => workload.tasks.length > 0);
  if (workloads.length === 0) throw new Error('The suite did not list any task');
  return workloads;
}

function listBatch({ name, list, parallelTasks, firstMachineExtraSeconds }: Batch): Workload {
  const output = execSync(list, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const tasks = output.split('\n').map((line) => line.trim()).filter(Boolean);
  return { batch: name, tasks, parallelTasks, firstMachineExtraSeconds };
}
