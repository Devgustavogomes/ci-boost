import { spawn } from 'node:child_process';
import { once } from 'node:events';

interface ShellRun {
  exitCode: number | null;
  seconds: number;
}

export async function runShell(command: string, env: NodeJS.ProcessEnv = {}): Promise<ShellRun> {
  const startedAt = performance.now();
  const child = spawn(command, { shell: true, stdio: 'inherit', env: { ...process.env, ...env } });
  const [exitCode] = await once(child, 'close');
  return { exitCode, seconds: (performance.now() - startedAt) / 1000 };
}
