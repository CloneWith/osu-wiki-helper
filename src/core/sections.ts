/**
 * Sections of the osu-wiki status page, in the order they are rendered by
 * cl8n/osu-wiki-status (src/build-page.js). Titles are the canonical English
 * headings and double as l10n message ids.
 */
export type SectionId =
  | 'metaOutdated'
  | 'metaMissing'
  | 'outdated'
  | 'missing'
  | 'stub'
  | 'cleanup'
  | 'review'
  | 'outdatedInEn'
  | 'missingInEn'
  | 'stubInEn'
  | 'enOutdated'
  | 'enStub';

export type SectionKind = 'update' | 'translate' | 'cleanup' | 'review' | 'meta';

export interface SectionDef {
  id: SectionId;
  title: string;
  kind: SectionKind;
  order: number;
  /** Whether the site renders a "Lines" column for this section (remote parser hint). */
  hasLinesColumn: boolean;
  /** Where the source file lives (en.md vs group-info en.yaml). */
  meta?: boolean;
}

export const SECTIONS: SectionDef[] = [
  { id: 'metaOutdated', title: 'Outdated translations of meta files', kind: 'meta', order: 1, hasLinesColumn: false, meta: true },
  { id: 'metaMissing', title: 'Missing meta files', kind: 'meta', order: 2, hasLinesColumn: true, meta: true },
  { id: 'outdated', title: 'Outdated translations', kind: 'update', order: 3, hasLinesColumn: false },
  { id: 'missing', title: 'Missing articles', kind: 'translate', order: 4, hasLinesColumn: true },
  { id: 'stub', title: 'Missing stubs', kind: 'translate', order: 5, hasLinesColumn: true },
  { id: 'cleanup', title: 'Needs cleanup', kind: 'cleanup', order: 6, hasLinesColumn: true },
  { id: 'review', title: 'No native review', kind: 'review', order: 7, hasLinesColumn: true },
  { id: 'outdatedInEn', title: 'Outdated translations (outdated in EN)', kind: 'update', order: 8, hasLinesColumn: false },
  { id: 'missingInEn', title: 'Missing articles (outdated in EN)', kind: 'translate', order: 9, hasLinesColumn: true },
  { id: 'stubInEn', title: 'Missing stubs (outdated in EN)', kind: 'translate', order: 10, hasLinesColumn: true },
  { id: 'enOutdated', title: 'Outdated', kind: 'update', order: 11, hasLinesColumn: true },
  { id: 'enStub', title: 'Stubs', kind: 'translate', order: 12, hasLinesColumn: true },
];

const byId = new Map(SECTIONS.map((s) => [s.id, s]));

export function sectionDef(id: SectionId): SectionDef {
  const def = byId.get(id);
  if (!def) throw new Error(`Unknown section id: ${id}`);
  return def;
}

/** Sections shown for a locale, in status-page order (empty ones are hidden later). */
export function sectionsForLocale(locale: string): SectionId[] {
  if (locale === 'en') return ['enOutdated', 'cleanup', 'enStub'];
  return SECTIONS.filter((s) => s.id !== 'enOutdated' && s.id !== 'enStub').map((s) => s.id);
}

/** Sections whose items are created by copying the EN file into a new translation file. */
export function isCreateSection(id: SectionId): boolean {
  return id === 'missing' || id === 'stub' || id === 'missingInEn' || id === 'stubInEn' || id === 'metaMissing';
}

/** Canonical heading → SectionId lookup used by the remote (HTML) parser. */
export function sectionIdFromTitle(title: string): SectionId | undefined {
  const norm = title.trim().toLowerCase().replace(/\s+/g, ' ');
  const found = SECTIONS.find((s) => s.title.toLowerCase() === norm);
  if (found) return found.id;
  // tolerate headings without the parenthetical or trailing punctuation
  const loose = SECTIONS.find((s) => s.title.toLowerCase().replace(/\s*\(outdated in en\)$/, '') === norm.replace(/\s*\(outdated in en\)$/, ''));
  return loose?.id;
}
