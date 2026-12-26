import { formatMinutes } from './format';

export type SizeLabel = 'XS' | 'S' | 'M' | 'L' | 'XL' | 'XXL';

export type WorkloadKind = 'translate' | 'update' | 'cleanup' | 'review' | 'meta';

export interface WorkloadConfig {
  /** Source words translated per hour (default 460). */
  translationWordsPerHour: number;
  /** Words reviewed per hour (default 240). */
  reviewWordsPerHour: number;
  /** Minutes per added word when updating an outdated translation (default 0.12). */
  updateMinutesPerWord: number;
  /** Minutes per line for cleanup work (default 0.6). */
  cleanupMinutesPerLine: number;
}

export const DEFAULT_WORKLOAD_CONFIG: WorkloadConfig = {
  translationWordsPerHour: 460,
  reviewWordsPerHour: 240,
  updateMinutesPerWord: 0.12,
  cleanupMinutesPerLine: 0.6,
};

export interface WorkloadInput {
  kind: WorkloadKind;
  /** Source (EN) words for a full translation. */
  sourceWords?: number;
  /** Target (translation) words. */
  targetWords?: number;
  /** Lines of the file being worked on (EN for translate, translation for cleanup/review, YAML for meta). */
  lines?: number;
  /** Diff stats of an outdated translation (EN diff since `outdated_since^`). */
  hasDiff?: boolean;
  addedLines?: number;
  removedLines?: number;
  addedWords?: number;
  removedWords?: number;
}

export interface WorkloadEstimate {
  /** Estimated effort in minutes (always > 0). */
  minutes: number;
  /** `size/XS … size/XXL` bucket, using the upstream line-bucket thresholds. */
  sizeLabel: SizeLabel;
  /** Equivalent changed lines used for the bucket. */
  equivalentLines: number;
  /** True when some inputs were guessed (e.g. no diff stats or no word count). */
  approximate: boolean;
}

/** size label thresholds (Kubernetes/probot convention, same as upstream `size/*` labels). */
export const SIZE_THRESHOLDS: ReadonlyArray<readonly [SizeLabel, number]> = [
  ['XS', 10],
  ['S', 30],
  ['M', 100],
  ['L', 500],
  ['XL', 1000],
  ['XXL', Infinity],
];

export function sizeLabelFor(equivalentLines: number): SizeLabel {
  const v = Math.max(0, equivalentLines);
  for (const [label, limit] of SIZE_THRESHOLDS) {
    if (v < limit) return label;
  }
  return 'XXL';
}

/** Average words per markdown line, used only when a word count is unavailable. */
export const WORDS_PER_LINE = 9;

function roundMinutes(m: number): number {
  return Math.max(1, Math.round(m));
}

/**
 * Heuristic effort model. All formulas are documented in README.md.
 * Returns null when there is not enough data to estimate anything.
 */
export function estimateWorkload(input: WorkloadInput, config: WorkloadConfig = DEFAULT_WORKLOAD_CONFIG): WorkloadEstimate | null {
  const wph = Math.max(1, config.translationWordsPerHour);
  const rwh = Math.max(1, config.reviewWordsPerHour);
  const perWord = 60 / wph;

  switch (input.kind) {
    case 'translate': {
      const words = input.sourceWords ?? (input.lines !== undefined ? input.lines * WORDS_PER_LINE : undefined);
      if (words === undefined) return null;
      const approximate = input.sourceWords === undefined;
      const minutes = 5 + words * perWord;
      const equivalentLines = input.lines ?? Math.round(words / WORDS_PER_LINE);
      return { minutes: roundMinutes(minutes), sizeLabel: sizeLabelFor(equivalentLines), equivalentLines, approximate };
    }
    case 'update': {
      if (input.hasDiff && input.addedLines !== undefined && input.removedLines !== undefined) {
        const addedWords = input.addedWords ?? input.addedLines * WORDS_PER_LINE;
        const removedWords = input.removedWords ?? input.removedLines * WORDS_PER_LINE;
        const approximate = input.addedWords === undefined || input.removedWords === undefined;
        const equivalentLines = input.addedLines + 0.5 * input.removedLines;
        const minutes = 3 + (addedWords + 0.5 * removedWords) * config.updateMinutesPerWord;
        return { minutes: roundMinutes(minutes), sizeLabel: sizeLabelFor(equivalentLines), equivalentLines, approximate };
      }
      const targetWords = input.targetWords ?? (input.lines !== undefined ? input.lines * WORDS_PER_LINE : undefined);
      if (targetWords === undefined) return null;
      // No diff stats: assume updating costs roughly half of retranslating, plus overhead.
      const minutes = 3 + targetWords * perWord * 0.5;
      const equivalentLines = Math.round(targetWords * 0.08);
      return { minutes: roundMinutes(minutes), sizeLabel: sizeLabelFor(equivalentLines), equivalentLines, approximate: true };
    }
    case 'cleanup': {
      const lines = input.lines ?? (input.targetWords !== undefined ? Math.round(input.targetWords / 2) : undefined);
      if (lines === undefined) return null;
      const approximate = input.lines === undefined;
      const minutes = 3 + lines * config.cleanupMinutesPerLine;
      const equivalentLines = Math.round(lines * 0.5);
      return { minutes: roundMinutes(minutes), sizeLabel: sizeLabelFor(equivalentLines), equivalentLines, approximate };
    }
    case 'review': {
      const words = input.targetWords ?? (input.lines !== undefined ? input.lines * WORDS_PER_LINE : undefined);
      if (words === undefined) return null;
      const approximate = input.targetWords === undefined;
      const minutes = 2 + (words * 60) / rwh;
      const lines = input.lines ?? Math.round(words / WORDS_PER_LINE);
      const equivalentLines = Math.round(lines * 0.2);
      return { minutes: roundMinutes(minutes), sizeLabel: sizeLabelFor(equivalentLines), equivalentLines, approximate };
    }
    case 'meta': {
      const lines = input.lines;
      if (lines === undefined) return null;
      const minutes = 5 + lines * 0.3;
      return { minutes: roundMinutes(minutes), sizeLabel: sizeLabelFor(lines), equivalentLines: lines, approximate: false };
    }
  }
}

/** Estimated work time, e.g. "~25m" or "~1.1h". */
export function formatWorkTime(est: WorkloadEstimate | null | undefined): string {
  if (!est) return '';
  return `~${formatMinutes(est.minutes)}`;
}

/** Workload bucket, e.g. "size/S". */
export function formatWorkloadSize(est: WorkloadEstimate | null | undefined): string {
  if (!est) return '';
  return `size/${est.sizeLabel}`;
}

/** Compact label used in tree descriptions, e.g. "~25m · size/S". */
export function formatEstimateInline(est: WorkloadEstimate | null | undefined, pending = false): string {
  if (!est) return '';
  return `${formatWorkTime(est)} · ${formatWorkloadSize(est)}${pending ? '…' : ''}`;
}
