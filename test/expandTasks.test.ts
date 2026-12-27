import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseSuite } from '../src/config.ts';
import { expandTasks } from '../src/expandTasks.ts';

process.chdir(mkdtempSync(join(tmpdir(), 'ci-boost-')));
mkdirSync('node_modules/lib', { recursive: true });
for (const file of ['a.test.ts', '[id].test.ts', 'skip.test.ts', 'node_modules/lib/x.test.ts']) writeFileSync(file, '');

test('creates one command per file, escaping names and skipping excluded files', () => {
  const tasks = expandTasks(['lint', { command: 'run {file}', files: '**/*.test.ts', exclude: ['skip.test.ts'] }]);
  assert.deepEqual(tasks, ['lint', "run '[id].test.ts'", 'run a.test.ts']);
});

test('fails when the glob matches nothing', () => {
  assert.throws(() => expandTasks([{ command: 'run {file}', files: '*.none' }]), /No files found/);
});

test('rejects an invalid config', () => {
  assert.throws(() => parseSuite({ machines: 0, tasks: ['lint'] }), /machines/);
  assert.throws(() => parseSuite({ machines: 1, tasks: [] }), /tasks/);
  assert.throws(() => parseSuite({ machines: 1, tasks: [{ command: 'run', files: '*' }] }), /command/);
});
