import { parse } from 'yaml';

export type FrontMatter = Record<string, unknown>;

const FRONT_MATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export interface SplitResult {
  /** Parsed YAML front matter (empty object when absent or invalid). */
  data: FrontMatter;
  /** Content after the closing `---` line. */
  body: string;
  /** Raw front matter block including delimiters, if present. */
  raw?: string;
}

export function splitFrontMatter(content: string): SplitResult {
  const m = FRONT_MATTER_RE.exec(content);
  if (!m) return { data: {}, body: content };
  let data: FrontMatter = {};
  try {
    const parsed: unknown = parse(m[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as FrontMatter;
    }
  } catch {
    // Malformed YAML front matter: keep going with empty flags; CI handles the linting.
  }
  return { data, body: content.slice(m[0].length), raw: m[0] };
}

export function flag(data: FrontMatter, key: string): boolean {
  const v = data[key];
  return v === true || v === 'true' || v === 1;
}

/**
 * Removes the given top-level keys from the YAML front matter without
 * re-serialising the rest (so upstream formatting, key order and comments
 * survive byte-for-byte). Returns the content unchanged when there is no
 * front matter.
 */
export function removeFrontMatterKeys(content: string, keys: readonly string[]): string {
  const m = FRONT_MATTER_RE.exec(content);
  if (!m) return content;
  const wanted = new Set(keys);
  const lines = m[1].split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const keyMatch = /^([A-Za-z0-9_]+)\s*:/.exec(line);
    if (keyMatch) {
      skipping = wanted.has(keyMatch[1]);
      if (!skipping) kept.push(line);
      continue;
    }
    if (skipping) {
      // continuation of a removed key (indented / nested / list item)
      if (/^\s+/.test(line) || /^\s*$/.test(line)) continue;
      skipping = false;
    }
    kept.push(line);
  }
  const block = `---\n${kept.join('\n')}\n---\n`;
  return block + content.slice(m[0].length);
}

/** Keys stripped when a source article is copied to start a new translation. */
export const STRIPPED_ON_COPY = ['outdated', 'outdated_translation', 'outdated_since'] as const;
