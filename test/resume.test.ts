import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const STATE = 'ci-boost-state';
const POLL_INTERVAL_MS = 50;

let remote: string;

beforeEach(() => {
  remote = mkdtempSync(join(tmpdir(), 'ci-boost-remote-'));
  execFileSync('git', ['init', '--quiet', '--bare', remote]);
});

function createMachine(suites: Record<string, string[]>): string {
  const machine = mkdtempSync(join(tmpdir(), 'ci-boost-machine-'));
  execFileSync('git', ['init', '--quiet'], { cwd: machine });
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: machine });

  const config = Object.fromEntries(Object.entries(suites).map(([name, tasks]) => [name, { machines: 1, tasks }]));
  writeFileSync(join(machine, 'ci-boost.config.json'), JSON.stringify({ suites: config }));
  return machine;
}

function moveArtifacts(from: string, to: string): void {
  cpSync(join(from, STATE), join(to, STATE), { recursive: true });
}

function machineEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GITHUB_OUTPUT: '' };
}

function runCli(machine: string, ...args: string[]) {
  return spawnSync('node', [CLI, ...args], { cwd: machine, env: machineEnv(), encoding: 'utf8' });
}

function remoteRefs(): string[] {
  return execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: remote, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
}

function readProgressFile(machine: string): string {
  const path = join(machine, STATE, 'progress-tests-1.json');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

test('another machine runs only what failed, and the repository only receives the timings', () => {
  const suites = { tests: ['echo x >> passed.log', 'test -f fixed'] };
  const firstMachine = createMachine(suites);
  assert.equal(runCli(firstMachine, 'plan', 'tests').status, 0);
  assert.equal(runCli(firstMachine, 'run', 'tests', '1').stderr, 'Failed tasks:\ntest -f fixed\n');
  assert.equal(runCli(firstMachine, 'finish', 'tests').stderr, 'Pending or failed tasks:\ntest -f fixed\n');
  assert.deepEqual(remoteRefs(), []);

  const secondMachine = createMachine(suites);
  moveArtifacts(firstMachine, secondMachine);
  writeFileSync(join(secondMachine, 'fixed'), '');
  const resumed = runCli(secondMachine, 'run', 'tests', '1');

  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /1 already passed, 1 to run/);
  assert.equal(existsSync(join(secondMachine, 'passed.log')), false);

  assert.equal(runCli(secondMachine, 'finish', 'tests').status, 0);
  assert.deepEqual(remoteRefs(), ['refs/ci-boost/timings/tests']);
});

test('progress stays on disk when the process dies halfway', { timeout: 30_000 }, async ({ signal }) => {
  const machine = createMachine({ tests: ['echo x >> passed.log', 'test -f fixed || sleep 5'] });
  assert.equal(runCli(machine, 'plan', 'tests').status, 0);

  const dyingRun = spawn('node', [CLI, 'run', 'tests', '1'], { cwd: machine, env: machineEnv() });
  while (!readProgressFile(machine).includes('passed.log')) await sleep(POLL_INTERVAL_MS, undefined, { signal });
  dyingRun.kill('SIGKILL');
  await once(dyingRun, 'exit');

  writeFileSync(join(machine, 'fixed'), '');
  assert.equal(runCli(machine, 'run', 'tests', '1').status, 0);
  assert.equal(readFileSync(join(machine, 'passed.log'), 'utf8'), 'x\n');
});

test('a new plan discards the previous progress', () => {
  const machine = createMachine({ tests: ['echo x >> passed.log'] });
  for (const _attempt of [1, 2]) {
    assert.equal(runCli(machine, 'plan', 'tests').status, 0);
    assert.equal(runCli(machine, 'run', 'tests', '1').status, 0);
  }

  assert.equal(readFileSync(join(machine, 'passed.log'), 'utf8'), 'x\nx\n');
});

test('a failed suite does not prevent saving the timings of the others', () => {
  const machine = createMachine({ fast: ['true'], broken: ['false'], other: ['echo'] });
  for (const suite of ['fast', 'broken', 'other']) {
    assert.equal(runCli(machine, 'plan', suite).status, 0);
    runCli(machine, 'run', suite, '1');
  }

  const finished = runCli(machine, 'finish', 'fast', 'broken', 'other');

  assert.equal(finished.stderr, 'Pending or failed tasks:\nfalse\n');
  assert.deepEqual(remoteRefs(), ['refs/ci-boost/timings/fast', 'refs/ci-boost/timings/other']);
});

test('a rejected timings push does not fail the CI', () => {
  const machine = createMachine({ tests: ['true'] });
  assert.equal(runCli(machine, 'plan', 'tests').status, 0);
  assert.equal(runCli(machine, 'run', 'tests', '1').status, 0);
  writeFileSync(join(remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

  const finished = runCli(machine, 'finish', 'tests');

  assert.equal(finished.status, 0, finished.stderr);
  assert.match(finished.stdout, /::warning::Timings not saved/);
});

const BATCH_SCRIPT = `while read task; do
  echo $task >> executed.log
  status=passed
  if [ $task = b1 ] && [ ! -f fixed ]; then status=failed; fi
  echo '{"task":"'$task'","status":"'$status'","seconds":1}' >> $CI_BOOST_RESULTS_FILE
done < $CI_BOOST_TASKS_FILE
`;

function writeTwoBatches(machine: string): void {
  const batches = [
    { name: 'a', list: 'echo a1', command: 'sh batch.sh' },
    { name: 'b', list: 'echo b1; echo b2', command: 'sh batch.sh' },
  ];
  const plan = { createdAt: 'now', machines: [{ batches: [{ batch: 'a', tasks: ['a1'] }, { batch: 'b', tasks: ['b1', 'b2'] }] }] };
  writeFileSync(join(machine, 'batch.sh'), BATCH_SCRIPT);
  writeFileSync(join(machine, 'ci-boost.config.json'), JSON.stringify({ suites: { tests: { machines: 1, batches } } }));
  mkdirSync(join(machine, STATE), { recursive: true });
  writeFileSync(join(machine, STATE, 'plan-tests.json'), JSON.stringify(plan));
}

test('plans even when the timings cannot be read', () => {
  const machine = createMachine({ tests: ['true'] });
  execFileSync('git', ['remote', 'set-url', 'origin', join(remote, 'missing')], { cwd: machine });

  const planned = runCli(machine, 'plan', 'tests');

  assert.equal(planned.status, 0, planned.stderr);
  assert.match(planned.stdout, /::warning::Timings not read/);
});

test('an empty batch does not block the plan of the others', () => {
  const machine = createMachine({ tests: [] });
  const batches = [
    { name: 'empty', list: 'true', command: 'false' },
    { name: 'full', list: 'echo a', command: 'true' },
  ];
  writeFileSync(join(machine, 'ci-boost.config.json'), JSON.stringify({ suites: { tests: { machines: 1, batches } } }));

  const planned = runCli(machine, 'plan', 'tests');

  assert.equal(planned.status, 0, planned.stderr);
  assert.match(planned.stdout, /Machine 1 \(full: 1 task\)/);
});

test('resumes a machine with two batches running only the failed task', () => {
  const machine = createMachine({});
  writeTwoBatches(machine);
  assert.equal(runCli(machine, 'run', 'tests', '1').stderr, 'Failed tasks:\nb1\n');

  writeFileSync(join(machine, 'fixed'), '');
  writeFileSync(join(machine, 'executed.log'), '');
  assert.equal(runCli(machine, 'run', 'tests', '1').status, 0);

  assert.equal(readFileSync(join(machine, 'executed.log'), 'utf8'), 'b1\n');
  assert.equal(runCli(machine, 'finish', 'tests').status, 0);
});

test('measures the startup of a batch and uses it in the next plan', () => {
  const machine = createMachine({});
  const command = `sleep 2; while read -r task; do echo '{"task":"'$task'","status":"passed","seconds":0}' >> $CI_BOOST_RESULTS_FILE; done < $CI_BOOST_TASKS_FILE`;
  const batches = [{ name: 'slow-to-start', list: 'echo a', command }];
  writeFileSync(join(machine, 'ci-boost.config.json'), JSON.stringify({ suites: { tests: { machines: 1, batches } } }));

  assert.match(runCli(machine, 'plan', 'tests').stdout, /~1s/);
  assert.equal(runCli(machine, 'run', 'tests', '1').status, 0);
  assert.equal(runCli(machine, 'finish', 'tests').status, 0);

  assert.match(runCli(machine, 'plan', 'tests').stdout, /~2s/);
});

test('rejects a machine number that is not a positive integer', () => {
  const { status, stderr } = runCli(createMachine({}), 'run', 'tests', 'two');
  assert.equal(status, 1);
  assert.match(stderr, /positive integer/);
});
