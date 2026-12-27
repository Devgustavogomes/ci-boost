import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// No leading dot: upload-artifact ignores hidden directories.
export const STATE_DIRECTORY = 'ci-boost-state';

type SecondsByName = Record<string, number>;

export interface Timings {
  tasks: SecondsByName;
  startup: SecondsByName;
}

export interface PlannedBatch {
  batch: string | null;
  tasks: string[];
}

export interface PlannedMachine {
  batches: PlannedBatch[];
}

export interface Plan {
  createdAt: string;
  machines: PlannedMachine[];
}

export interface TaskResult {
  status: 'passed' | 'failed';
  seconds: number;
}

export type Results = Record<string, TaskResult>;

export interface Progress {
  results: Results;
  startup: SecondsByName;
}

interface SavedProgress extends Progress {
  planCreatedAt: string;
}

export function writePlan(suite: string, plan: Plan): void {
  writeState(planFile(suite), plan);
}

export function readPlan(suite: string): Plan {
  const plan = readState<Plan>(planFile(suite));
  if (!plan) throw new Error(`No plan for suite ${suite} in ${STATE_DIRECTORY}/. If it expired, use "Re-run all jobs"`);
  return plan;
}

export function writeProgress(suite: string, machineNumber: number, plan: Plan, progress: Progress): void {
  const saved: SavedProgress = { planCreatedAt: plan.createdAt, ...progress };
  writeState(progressFile(suite, machineNumber), saved);
}

export function readProgress(suite: string, machineNumber: number, plan: Plan): Progress {
  const saved = readState<SavedProgress>(progressFile(suite, machineNumber));
  if (saved?.planCreatedAt !== plan.createdAt) return { results: {}, startup: {} };
  return { results: saved.results, startup: saved.startup };
}

function planFile(suite: string): string {
  return `plan-${suite}.json`;
}

function progressFile(suite: string, machineNumber: number): string {
  return `progress-${suite}-${machineNumber}.json`;
}

function writeState(file: string, value: unknown): void {
  mkdirSync(STATE_DIRECTORY, { recursive: true });
  writeFileSync(join(STATE_DIRECTORY, file), JSON.stringify(value));
}

function readState<T>(file: string): T | null {
  const path = join(STATE_DIRECTORY, file);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}
