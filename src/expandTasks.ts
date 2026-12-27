import { globSync } from 'node:fs';
import { FILE_PLACEHOLDER, type Suite, type FileTask } from './config.ts';

const ALWAYS_EXCLUDED = ['**/node_modules/**'];

export function expandTasks(tasks: Suite['tasks']): string[] {
  const commands = tasks.flatMap((task) => (typeof task === 'string' ? task : expandFileTask(task)));
  return [...new Set(commands)];
}

function expandFileTask({ command, files, exclude = [] }: FileTask): string[] {
  const matchedFiles = globSync(files, { exclude: [...ALWAYS_EXCLUDED, ...exclude] });
  if (matchedFiles.length === 0) throw new Error(`No files found for "${files}"`);

  return matchedFiles.sort().map((file) => command.replaceAll(FILE_PLACEHOLDER, () => quoteForShell(file)));
}

function quoteForShell(file: string): string {
  const isSafeUnquoted = /^[\w./@-]+$/.test(file) && !file.startsWith('-');
  if (isSafeUnquoted) return file;
  return `'${file.replaceAll("'", `'\\''`)}'`;
}
