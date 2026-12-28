import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runBatchRetryingFailuresAlone } from '../src/runBatch.ts';
import type { Results } from '../src/state.ts';

const JEST_PACKAGES = ['jest', 'jest-29'];
const PASSING = "it('passes', () => {});";
const FAILING = "it('fails', () => { throw new Error(); });";
const SKIPPED = "it.skip('skipped', () => {});";
const BROKEN_TEARDOWN = `${PASSING} afterAll(() => { throw new Error(); });`;
const HUNG = `${PASSING} it('kills the process', () => { process.exit(3); });`;
const SLOW_SECONDS = 1;
const SLOW = `it('is slow', () => new Promise((resolve) => setTimeout(resolve, ${SLOW_SECONDS * 1000})));`;

type BodyByName = Record<string, string>;

function groupFile(tasks: BodyByName): BodyByName {
  const describes = Object.entries(tasks).map(([name, body]) => `describe('[${name}]', () => { ${body} });`);
  return { 'group.test.js': describes.join('\n') };
}

async function runJest(jestPackage: string, files: BodyByName, tasks: string[]): Promise<Results> {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'ci-boost-jest-')));
  mkdirSync(join(project, 'src'));
  writeFileSync(join(project, 'jest.config.json'), JSON.stringify({ transform: {} }));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(project, 'src', name), body);

  const allResults: Results[] = [];
  const jest = join(import.meta.dirname, `../node_modules/${jestPackage}/bin/jest.js`);
  const command = `node "${jest}" --rootDir "${project}" --config "${project}/jest.config.json" --reporters="$CI_BOOST_JEST_REPORTER" --ci --maxWorkers=2`;
  await runBatchRetryingFailuresAlone({ command, parallelTasks: 1 }, tasks, {
    onResults: (results) => allResults.push(results),
    onStartupMeasured: () => {},
  });
  return Object.assign({}, ...allResults);
}

function statuses(results: Results): Record<string, string> {
  return Object.fromEntries(Object.entries(results).map(([task, { status }]) => [task, status]));
}

for (const jestPackage of JEST_PACKAGES) {
  test(`${jestPackage}: one file per task`, async () => {
    const results = await runJest(jestPackage, { 'a.test.js': PASSING, 'b.test.js': FAILING }, ['src/a.test.js', 'src/b.test.js']);
    assert.deepEqual(statuses(results), { 'src/a.test.js': 'passed', 'src/b.test.js': 'failed' });
  });

  test(`${jestPackage}: a file that groups tasks reports each one`, async () => {
    const files = groupFile({ warmup: PASSING, 'a.js': PASSING, 'b.js': FAILING, 'c.js': SKIPPED });
    const results = await runJest(jestPackage, files, ['src/a.js', 'src/b.js', 'src/c.js']);
    assert.deepEqual(statuses(results), { 'src/a.js': 'passed', 'src/b.js': 'failed', 'src/c.js': 'passed' });
  });

  test(`${jestPackage}: an error outside the tests fails every task of the file`, async () => {
    const results = await runJest(jestPackage, groupFile({ 'a.js': BROKEN_TEARDOWN, 'b.js': PASSING }), ['src/a.js', 'src/b.js']);
    assert.deepEqual(statuses(results), { 'src/a.js': 'failed', 'src/b.js': 'failed' });
  });

  test(`${jestPackage}: a slow task keeps its own time instead of adding it to the previous one`, async () => {
    const results = await runJest(jestPackage, groupFile({ 'a.js': PASSING, 'slow.js': SLOW }), ['src/a.js', 'src/slow.js']);
    assert.ok(results['src/a.js']!.seconds < SLOW_SECONDS);
    assert.ok(results['src/slow.js']!.seconds >= SLOW_SECONDS);
  });

  test(`${jestPackage}: a killed process fails its file and not the others`, async () => {
    const files = { 'group.test.js': groupFile({ 'a.js': PASSING, 'hung.js': HUNG })['group.test.js']!, 'b.test.js': PASSING };
    const results = await runJest(jestPackage, files, ['src/hung.js', 'src/b.test.js']);
    assert.deepEqual(statuses(results), { 'src/hung.js': 'failed', 'src/b.test.js': 'passed' });
  });
}
