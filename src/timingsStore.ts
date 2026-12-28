import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Timings } from './state.ts';

const execFileAsync = promisify(execFile);
const REF_NAMESPACE = 'refs/ci-boost/timings/';
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export async function readTimings(suite: string): Promise<Timings> {
  const ref = REF_NAMESPACE + suite;
  // Git fails to fetch an exact ref that does not exist, but accepts a glob without matches.
  await git(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `+${ref}*:${ref}*`]);

  const existingRef = await git(['for-each-ref', '--format=%(refname)', ref]);
  if (!existingRef) return { tasks: {}, startup: {} };

  const { tasks = {}, startup = {} }: Partial<Timings> = JSON.parse(await git(['cat-file', 'blob', ref]));
  return { tasks, startup };
}

// A single push for every suite: GitHub recommends at most 6 pushes per minute per repository.
export async function writeTimings(timingsBySuite: Map<string, Timings>): Promise<void> {
  const refspecs: string[] = [];
  for (const [suite, timings] of timingsBySuite) {
    const blob = await git(['hash-object', '-w', '--stdin'], JSON.stringify(timings));
    refspecs.push(`${blob}:${REF_NAMESPACE}${suite}`);
  }
  await git(['push', '--quiet', '--force', '--no-verify', 'origin', ...refspecs]);
}

async function git(args: string[], input?: string): Promise<string> {
  const execution = execFileAsync('git', args, { maxBuffer: MAX_OUTPUT_BYTES });
  if (input !== undefined) execution.child.stdin?.end(input);
  const { stdout } = await execution;
  return stdout.trim();
}
