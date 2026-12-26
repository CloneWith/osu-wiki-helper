import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git, tryGit } from './cli';

export interface RemoteInfo {
  name: string;
  url: string;
}

export interface RepoInfo {
  /** Absolute path of the repository top level. */
  root: string;
  remotes: RemoteInfo[];
  /** Remote that points at ppy/osu-wiki (upstream) — used for batch branches. */
  upstreamRemote?: string;
  /** Ref used to diff outdated translations against (local `master` when available). */
  diffRef: string;
  /** Ref used as the start point of translation branches (upstream master when available). */
  batchRef: string;
  isShallow: boolean;
  currentBranch: string | null;
  detached: boolean;
  dirty: boolean;
}

export interface InspectOptions {
  /** User-configured `baseRef` override (may be empty). */
  preferredBaseRef?: string;
}

async function refExists(root: string, ref: string): Promise<boolean> {
  const out = await tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return out !== null && out.trim().length > 0;
}

export async function inspectRepo(root: string, options: InspectOptions = {}): Promise<RepoInfo> {
  const remoteOut = (await tryGit(root, ['remote', '-v'])) ?? '';
  const remotes: RemoteInfo[] = [];
  const seen = new Set<string>();
  for (const line of remoteOut.split(/\r?\n/)) {
    const m = /^(\S+)\t(.+) \((fetch)\)$/.exec(line.trim());
    if (!m) continue;
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    remotes.push({ name: m[1], url: m[2] });
  }

  const upstream = remotes.find((r) => /github\.com[:/]ppy\/osu-wiki(?:\.git)?\/?$/i.test(r.url))?.name
    ?? (remotes.some((r) => r.name === 'upstream') ? 'upstream' : undefined);

  const preferred = options.preferredBaseRef?.trim();
  let diffRef: string;
  if (preferred && (await refExists(root, preferred))) {
    diffRef = preferred;
  } else if (await refExists(root, 'master')) {
    diffRef = 'master';
  } else if (upstream && (await refExists(root, `${upstream}/master`))) {
    diffRef = `${upstream}/master`;
  } else {
    diffRef = 'HEAD';
  }

  let batchRef: string;
  if (preferred && (await refExists(root, preferred))) {
    batchRef = preferred;
  } else if (upstream && (await refExists(root, `${upstream}/master`))) {
    batchRef = `${upstream}/master`;
  } else {
    batchRef = diffRef;
  }

  const shallowOut = (await tryGit(root, ['rev-parse', '--is-shallow-repository'])) ?? 'false';
  const branchOut = (await tryGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'])) ?? '';
  const branch = branchOut.trim();
  const detached = branch === '' || branch === 'HEAD';
  const statusOut = (await tryGit(root, ['status', '--porcelain'])) ?? '';

  return {
    root,
    remotes,
    upstreamRemote: upstream,
    diffRef,
    batchRef,
    isShallow: shallowOut.trim() === 'true',
    currentBranch: detached ? null : branch,
    detached,
    dirty: statusOut.trim().length > 0,
  };
}

function looksLikeWikiRoot(dir: string): boolean {
  try {
    return (
      existsSync(join(dir, 'wiki')) &&
      statSync(join(dir, 'wiki')).isDirectory() &&
      existsSync(join(dir, 'meta', 'group-info')) &&
      existsSync(join(dir, '.git'))
    );
  } catch {
    return false;
  }
}

/**
 * Finds an osu-wiki clone among the given candidate directories (walking up a
 * couple of levels in case a subfolder of the repo is open).
 */
export async function detectWikiRepo(candidates: readonly string[], options: InspectOptions = {}): Promise<RepoInfo | null> {
  const checked = new Set<string>();
  for (const raw of candidates) {
    if (!raw) continue;
    let dir = raw;
    for (let depth = 0; depth < 3; depth++) {
      const key = dir.toLowerCase();
      if (!checked.has(key)) {
        checked.add(key);
        if (looksLikeWikiRoot(dir)) {
          const top = (await tryGit(dir, ['rev-parse', '--show-toplevel']))?.trim();
          const root = top && top.length > 0 ? top : dir;
          return inspectRepo(root, options);
        }
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

/** Extracts `<owner>/<repo>` and a browsable https URL from a git remote URL. */
export function parseGitHubRemote(url: string): { owner: string; repo: string; webUrl: string } | null {
  const m = /^(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url.trim());
  if (!m) return null;
  return { owner: m[1], repo: m[2], webUrl: `https://github.com/${m[1]}/${m[2]}` };
}

export async function currentHeadShort(root: string, ref: string): Promise<string> {
  try {
    return (await git(root, ['rev-parse', '--short', ref])).trim();
  } catch {
    return '';
  }
}
