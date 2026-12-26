import { httpGetJson, httpGetText } from '../util/http';

export interface DiffSides {
  left: string;
  right: string;
}

export class RemoteDiffError extends Error {}

const parentCache = new Map<string, string>();
const REPO = 'ppy/osu-wiki';

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** Parent commit of `sha` via the GitHub API (unauthenticated; cached per session). */
export async function resolveParentSha(sha: string): Promise<string> {
  const cached = parentCache.get(sha);
  if (cached) return cached;
  let data: { parents?: { sha?: string }[] };
  try {
    data = await httpGetJson<{ parents?: { sha?: string }[] }>(`https://api.github.com/repos/${REPO}/commits/${sha}`, {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'osu-wiki-helper',
    });
  } catch (err) {
    const e = err as Error & { status?: number };
    if (e.status === 403) throw new RemoteDiffError('GitHub API rate limit reached; try again later or use a local clone.');
    throw new RemoteDiffError(e.message);
  }
  const parent = data.parents?.[0]?.sha;
  if (!parent) throw new RemoteDiffError(`Commit ${sha} has no parent.`);
  parentCache.set(sha, parent);
  return parent;
}

async function fetchRaw(ref: string, enPath: string): Promise<string> {
  return httpGetText(`https://raw.githubusercontent.com/${REPO}/${encodePath(ref)}/${encodePath(enPath)}`, { Accept: 'text/plain' });
}

/**
 * Remote fallback for the in-editor EN diff: fetches the EN file at the
 * parent of `outdated_since` and at the current base branch tip.
 */
export async function fetchRemoteDiffSides(sha: string, enPath: string, baseBranch = 'master'): Promise<DiffSides> {
  const parent = await resolveParentSha(sha);
  const [left, right] = await Promise.all([fetchRaw(parent, enPath), fetchRaw(baseBranch, enPath)]);
  return { left, right };
}
