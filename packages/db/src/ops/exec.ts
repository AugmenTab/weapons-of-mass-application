import { spawn, spawnSync, type SpawnOptions } from 'node:child_process';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a command without a shell (arguments are never interpolated). */
export function execSync(
  cmd: string,
  args: string[],
  opts: { input?: string | Buffer; env?: NodeJS.ProcessEnv; cwd?: string } = {},
): ExecResult {
  const r = spawnSync(cmd, args, {
    input: opts.input,
    env: opts.env ?? process.env,
    cwd: opts.cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) return { code: 127, stdout: '', stderr: r.error.message };
  return {
    code: r.status ?? 1,
    stdout: r.stdout?.toString('utf8') ?? '',
    stderr: r.stderr?.toString('utf8') ?? '',
  };
}

/** Async variant that streams stdout to a file descriptor or pipe target. */
export function execAsync(cmd: string, args: string[], opts: SpawnOptions = {}): Promise<number> {
  return new Promise((res, rej) => {
    const child = spawn(cmd, args, opts);
    child.on('error', rej);
    child.on('close', (code) => res(code ?? 1));
  });
}
