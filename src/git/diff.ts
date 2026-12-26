import { git, tryGit } from './cli';
import { parseUnifiedDiffWords, type DiffStat } from '../core/metrics';

/**
 * Mirrors cl8n/osu-wiki-status `enDiff()`:
 *  - collect paths touched by the EN file since `outdated_since` (follows renames)
 *  - diff `outdated_since^...baseRef` with rename detection
 */
export async function computeEnDiffStats(repoRoot: string, baseRef: string, sha: string, enPath: string): Promise<DiffStat | null> {
  try {
    const logOut = await git(repoRoot, ['log', '--follow', '--name-only', '--pretty=format:', `${sha}^..${baseRef}`, '--', enPath], { timeoutMs: 30_000 });
    const paths = new Set(logOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    if (paths.size === 0) paths.add(enPath);
    const patch = await git(
      repoRoot,
      ['diff', '--find-renames=1%', '--minimal', '-U0', `${sha}^...${baseRef}`, '--', ...paths],
      { timeoutMs: 60_000, maxBuffer: 128 * 1024 * 1024 },
    );
    return parseUnifiedDiffWords(patch);
  } catch {
    return null;
  }
}

export interface DiffSides {
  left: string;
  right: string;
}

/**
 * Reads the two sides of the EN diff for the in-editor diff view:
 * left = EN file at `outdated_since^`, right = EN file at `baseRef`.
 * Tries renamed paths as candidates on both sides.
 */
export async function readEnDiffSides(repoRoot: string, baseRef: string, sha: string, enPath: string): Promise<DiffSides> {
  const parent = `${sha}^`;
  const logOut = (await tryGit(repoRoot, ['log', '--follow', '--name-only', '--pretty=format:', `${parent}..${baseRef}`, '--', enPath], { timeoutMs: 30_000 })) ?? '';
  const candidates = [enPath, ...logOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)];

  let left: string | null = null;
  let leftPath: string | null = null;
  for (const p of candidates) {
    left = await tryGit(repoRoot, ['show', `${parent}:${p}`], { maxBuffer: 64 * 1024 * 1024 });
    if (left !== null) {
      leftPath = p;
      break;
    }
  }
  if (left === null) throw new Error(`git show ${parent}:${enPath} failed`);

  let right: string | null = null;
  for (const p of [enPath, ...(leftPath && leftPath !== enPath ? [leftPath] : []), ...candidates]) {
    right = await tryGit(repoRoot, ['show', `${baseRef}:${p}`], { maxBuffer: 64 * 1024 * 1024 });
    if (right !== null) break;
  }
  if (right === null) throw new Error(`git show ${baseRef}:${enPath} failed`);
  return { left, right };
}
