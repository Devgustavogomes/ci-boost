import type { PlannedBatch, PlannedMachine, Timings } from './state.ts';

const SECONDS_WITHOUT_ANY_HISTORY = 1;

export interface Workload extends PlannedBatch {
  parallelTasks: number;
  firstMachineExtraSeconds: number;
}

interface Share {
  workload: Workload;
  tasks: string[];
  seconds: number;
}

type Machine = Share[];

interface Estimates {
  secondsOfTask: (task: string) => number;
  startupSecondsOf: (workload: Workload) => number;
}

interface BalancedMachine extends PlannedMachine {
  seconds: number;
}

export function balanceMachines(workloads: Workload[], timings: Timings, maxMachines: number): BalancedMachine[] {
  if (workloads.length > maxMachines) {
    throw new Error(`At least ${workloads.length} machines are needed: each batch starts on a machine of its own`);
  }

  const estimates = estimateFrom(workloads, timings);
  const machines = shareLightestMachines(giveEachMachineOneWorkload(workloads, maxMachines, estimates), estimates);

  return machines.map((machine) => ({
    batches: machine.map(({ workload, tasks }) => ({ batch: workload.batch, tasks })),
    seconds: totalSeconds(machine),
  }));
}

function estimateFrom(workloads: Workload[], { tasks, startup }: Timings): Estimates {
  const secondsForNewTask = averageSeconds(workloads, tasks);
  return {
    secondsOfTask: (task) => tasks[task] ?? secondsForNewTask,
    startupSecondsOf: ({ batch }) => (batch === null ? 0 : (startup[batch] ?? 0)),
  };
}

function giveEachMachineOneWorkload(workloads: Workload[], maxMachines: number, estimates: Estimates): Machine[] {
  const splits = workloads.map((workload) => splitWorkload(workload, [0], estimates));

  for (let machineCount = workloads.length; machineCount < maxMachines; machineCount++) {
    const slowestShare = splits.flat().reduce((slowest, share) => (share.seconds > slowest.seconds ? share : slowest));
    if (slowestShare.tasks.length === 1) break;

    const index = splits.findIndex((shares) => shares.includes(slowestShare));
    const idleMachines = Array(splits[index]!.length + 1).fill(0);
    splits[index] = splitWorkload(workloads[index]!, idleMachines, estimates);
  }

  return splits.flat().map((share) => [share]);
}

function shareLightestMachines(machines: Machine[], estimates: Estimates): Machine[] {
  const slowest = machines.reduce((current, machine) => (totalSeconds(machine) > totalSeconds(current) ? machine : current));
  const lightest = machines.reduce((current, machine) => (totalSeconds(machine) < totalSeconds(current) ? machine : current));
  const { workload } = slowest.at(-1)!;
  if (hasWorkload(lightest, workload)) return machines;

  const hosts = [...machines.filter((machine) => hasWorkload(machine, workload)), lightest];
  const otherShares = hosts.map((machine) => machine.filter((share) => share.workload !== workload));
  const newShares = splitWorkload(workload, otherShares.map(totalSeconds), estimates);
  const rebalancedHosts = hosts.map((_, index) => [...otherShares[index]!, newShares[index]!]);

  const isWorthSharing = rebalancedHosts.every((machine) => totalSeconds(machine) < totalSeconds(slowest));
  if (!isWorthSharing) return machines;

  const rebalanced = machines.map((machine) => rebalancedHosts[hosts.indexOf(machine)] ?? machine);
  return shareLightestMachines(rebalanced, estimates);
}

function splitWorkload(workload: Workload, busySecondsByMachine: number[], estimates: Estimates): Share[] {
  const { secondsOfTask, startupSecondsOf } = estimates;
  const { tasks, firstMachineExtraSeconds, parallelTasks } = workload;
  const candidates = busySecondsByMachine.map((busySeconds, index) => {
    const extraSeconds = index === 0 ? firstMachineExtraSeconds : 0;
    const share: Share = { workload, tasks: [], seconds: startupSecondsOf(workload) + extraSeconds };
    return { busySeconds, share };
  });
  const slowestFirst = tasks.toSorted((a, b) => secondsOfTask(b) - secondsOfTask(a));

  for (const task of slowestFirst) {
    const { share } = candidates.reduce((lightest, candidate) =>
      candidate.busySeconds + candidate.share.seconds < lightest.busySeconds + lightest.share.seconds ? candidate : lightest,
    );
    share.tasks.push(task);
    share.seconds += secondsOfTask(task) / parallelTasks;
  }

  return candidates.map(({ share }) => share);
}

function hasWorkload(machine: Machine, workload: Workload): boolean {
  return machine.some((share) => share.workload === workload);
}

function totalSeconds(machine: Machine): number {
  return machine.reduce((total, { seconds }) => total + seconds, 0);
}

function averageSeconds(workloads: Workload[], secondsByTask: Timings['tasks']): number {
  const knownSeconds = workloads
    .flatMap(({ tasks }) => tasks)
    .map((task) => secondsByTask[task])
    .filter((seconds) => seconds !== undefined);
  if (knownSeconds.length === 0) return SECONDS_WITHOUT_ANY_HISTORY;
  return knownSeconds.reduce((total, seconds) => total + seconds, 0) / knownSeconds.length;
}
