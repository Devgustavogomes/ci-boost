#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command, InvalidArgumentError } from 'commander';
import { finish } from './commands/finish.ts';
import { init } from './commands/init.ts';
import { plan } from './commands/plan.ts';
import { run } from './commands/run.ts';

const { version, description } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const program = new Command('ci-boost').description(description).version(version);

program.command('init').description('create the config file and the GitHub Actions workflows').action(init);

program
  .command('plan')
  .description('split the tasks of a suite across machines')
  .argument('<suite>', 'suite name in ci-boost.config.json')
  .action((suite: string) => plan(suite));

program
  .command('run')
  .description('run the tasks of one machine, skipping the ones that already passed')
  .argument('<suite>', 'suite name in ci-boost.config.json')
  .argument('<machine>', 'machine number, starting at 1', parseMachineNumber)
  .action((suite: string, machineNumber: number) => run(suite, machineNumber));

program
  .command('finish')
  .description('check that every task passed and save the timings')
  .argument('<suites...>', 'suite names in ci-boost.config.json')
  .action((suites: string[]) => finish(suites));

function parseMachineNumber(value: string): number {
  const machineNumber = Number(value);
  if (!Number.isInteger(machineNumber) || machineNumber < 1) throw new InvalidArgumentError('It must be a positive integer.');
  return machineNumber;
}

try {
  await program.parseAsync();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
