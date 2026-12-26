import { splitFrontMatter } from './frontmatter';

/** Upstream definition: number of `\n` characters in the whole file (front matter included). */
export function countLines(content: string): number {
  const m = content.match(/\n/g);
  return m ? m.length : 0;
}

const CJK_GLOBAL = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/gu;
const CJK_SINGLE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u;

/**
 * Strips markup noise that translators do not really translate
 * (front matter, HTML comments, code fence markers, image targets,
 * link URLs, raw URLs, heading/list markers, table pipes).
 */
export function stripMarkup(markdown: string): string {
  const { body } = splitFrontMatter(markdown);
  return body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*(```|~~~)[^\n]*$/gm, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2 $1')
    .replace(/\[\[([^\]]*)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*(#{1,6}|>+|[-*+]|\d+\.)\s+/gm, ' ')
    .replace(/[|*_`~]/g, ' ');
}

/**
 * Word count tuned for translation workload:
 *  - every CJK character counts as one word
 *  - every other whitespace-separated token containing a letter or digit counts as one word
 */
export function countWords(markdown: string): number {
  const text = stripMarkup(markdown);
  let cjk = 0;
  for (const ch of text) {
    if (CJK_SINGLE.test(ch)) cjk++;
  }
  const rest = text.replace(CJK_GLOBAL, ' ');
  let tokens = 0;
  for (const token of rest.split(/\s+/)) {
    if (/[\p{L}\p{N}]/u.test(token)) tokens++;
  }
  return cjk + tokens;
}

export interface DiffStat {
  addedLines: number;
  removedLines: number;
  addedWords: number;
  removedWords: number;
}

/**
 * Parses a unified diff (as produced by `git diff -U0`) and counts changed
 * lines and words. File headers, hunk headers and context lines are ignored.
 */
export function parseUnifiedDiffWords(patch: string): DiffStat {
  const stat: DiffStat = { addedLines: 0, removedLines: 0, addedWords: 0, removedWords: 0 };
  for (const raw of patch.split(/\r?\n/)) {
    if (raw.startsWith('+++ ') || raw.startsWith('--- ')) continue;
    if (raw.startsWith('@@') || raw.startsWith('diff --git') || raw.startsWith('index ') || raw.startsWith('new file') || raw.startsWith('deleted file') || raw.startsWith('similarity index') || raw.startsWith('rename ')) {
      continue;
    }
    if (raw.startsWith('+')) {
      stat.addedLines++;
      stat.addedWords += countWords(raw.slice(1));
    } else if (raw.startsWith('-')) {
      stat.removedLines++;
      stat.removedWords += countWords(raw.slice(1));
    }
  }
  return stat;
}
