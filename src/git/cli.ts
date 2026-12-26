import { execFile } from 'node:child_process';

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly stdout: string,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

export interface GitOptions {
  timeoutMs?: number;
  maxBuffer?: number;
}

/**
 * Thin `git` CLI wrapper. Always uses argv arrays (no shell) and
 * `core.quotepath=false` so non-ASCII paths come back verbatim.
 */
export function git(cwd: string, args: string[], options: GitOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env,
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? '');
        const err = String(stderr ?? '');
        if (error) {
          const rawCode = (error as NodeJS.ErrnoException & { code?: number | string }).code;
          const exitCode = typeof rawCode === 'number' ? rawCode : null;
          reject(new GitError(`git ${args.join(' ')} failed: ${(err || error.message).trim()}`, args, exitCode, err, out));
          return;
        }
        resolve(out);
      },
    );
  });
}

/** Returns null instead of throwing when the command fails. */
export async function tryGit(cwd: string, args: string[], options: GitOptions = {}): Promise<string | null> {
  try {
    return await git(cwd, args, options);
  } catch {
    return null;
  }
}
