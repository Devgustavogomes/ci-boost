import { readFileSync } from 'node:fs';

export const CONFIG_FILE = 'ci-boost.config.json';
export const FILE_PLACEHOLDER = '{file}';

export interface FileTask {
  command: string;
  files: string;
  exclude?: string[];
}

export interface Batch {
  name: string;
  list: string;
  command: string;
  parallelTasks: number;
  firstMachineExtraSeconds: number;
}

export interface Suite {
  machines: number;
  tasks: (string | FileTask)[];
  batches: Batch[];
}

export function loadSuite(name: string): Suite {
  const config: unknown = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  if (!isRecord(config) || !isRecord(config.suites)) throw invalidConfig('it must have a "suites" object');
  if (!(name in config.suites)) throw invalidConfig(`suite "${name}" does not exist`);
  return parseSuite(config.suites[name]);
}

export function parseSuite(value: unknown): Suite {
  if (!isRecord(value)) throw invalidConfig('each suite must be an object');

  const { machines, tasks = [], batches = [] } = value;
  if (!isPositiveInteger(machines)) throw invalidConfig('"machines" must be an integer greater than zero');
  if (!Array.isArray(tasks)) throw invalidConfig('"tasks" must be a list');
  if (!Array.isArray(batches)) throw invalidConfig('"batches" must be a list');
  if (tasks.length + batches.length === 0) throw invalidConfig('set at least one task in "tasks" or "batches"');

  return { machines, tasks: tasks.map(parseTask), batches: batches.map(parseBatch) };
}

function parseBatch(batch: unknown): Batch {
  if (!isRecord(batch)) throw invalidConfig('each batch must be an object');

  const { name, list, command, parallelTasks = 1, firstMachineExtraSeconds = 0 } = batch;
  if (!isFilledString(name) || !isFilledString(list) || !isFilledString(command)) {
    throw invalidConfig('each batch needs "name", "list" and "command"');
  }
  if (!isDuration(firstMachineExtraSeconds)) throw invalidConfig('"firstMachineExtraSeconds" must be zero or a positive number');
  if (!isPositiveInteger(parallelTasks)) throw invalidConfig('"parallelTasks" must be an integer greater than zero');

  return { name, list, command, parallelTasks, firstMachineExtraSeconds };
}

function parseTask(task: unknown): string | FileTask {
  if (isFilledString(task)) return task;
  if (!isRecord(task)) throw invalidConfig('each task is a command or an object with "command" and "files"');

  const { command, files, exclude } = task;
  if (!isFilledString(command) || !command.includes(FILE_PLACEHOLDER)) {
    throw invalidConfig(`"command" must contain ${FILE_PLACEHOLDER}`);
  }
  if (!isFilledString(files)) throw invalidConfig('"files" must be a glob');
  if (exclude === undefined) return { command, files };
  if (!Array.isArray(exclude) || !exclude.every(isFilledString)) {
    throw invalidConfig('"exclude" must be a list of globs');
  }

  return { command, files, exclude };
}

function invalidConfig(reason: string): Error {
  return new Error(`Invalid ${CONFIG_FILE}: ${reason}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) > 0;
}

function isDuration(value: unknown): value is number {
  return typeof value === 'number' && value >= 0;
}

function isFilledString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}
