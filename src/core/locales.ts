/**
 * Locale table mirrored from cl8n/osu-wiki-status (src/locales.js).
 * Flag field is the ISO country code used by the status site.
 */
export interface LocaleInfo {
  code: string;
  name: string;
  flag: string;
}

export const LOCALES: LocaleInfo[] = [
  { code: 'ar', name: 'اَلْعَرَبِيَّةُ‎', flag: 'SA' },
  { code: 'be', name: 'беларуская мова', flag: 'BY' },
  { code: 'bg', name: 'български', flag: 'BG' },
  { code: 'ca', name: 'català', flag: 'AD' },
  { code: 'cs', name: 'čeština', flag: 'CZ' },
  { code: 'da', name: 'dansk', flag: 'DK' },
  { code: 'de', name: 'Deutsch', flag: 'DE' },
  { code: 'el', name: 'ελληνικά', flag: 'GR' },
  { code: 'en', name: 'English', flag: 'GB' },
  { code: 'es', name: 'español', flag: 'ES' },
  { code: 'fi', name: 'suomi', flag: 'FI' },
  { code: 'fil', name: 'wikang Filipino', flag: 'PH' },
  { code: 'fr', name: 'français', flag: 'FR' },
  { code: 'he', name: 'עִבְרִית‎', flag: 'IL' },
  { code: 'hu', name: 'magyar', flag: 'HU' },
  { code: 'id', name: 'bahasa Indonesia', flag: 'ID' },
  { code: 'it', name: 'italiano', flag: 'IT' },
  { code: 'ja', name: '日本語', flag: 'JP' },
  { code: 'ko', name: '한국어', flag: 'KR' },
  { code: 'lt', name: 'lietuvių kalba', flag: 'LT' },
  { code: 'nl', name: 'Nederlands', flag: 'NL' },
  { code: 'no', name: 'norsk', flag: 'NO' },
  { code: 'pl', name: 'polski', flag: 'PL' },
  { code: 'pt', name: 'português', flag: 'PT' },
  { code: 'pt-br', name: 'português brasileiro', flag: 'BR' },
  { code: 'ro', name: 'română', flag: 'RO' },
  { code: 'ru', name: 'русский', flag: 'RU' },
  { code: 'sk', name: 'slovenčina', flag: 'SK' },
  { code: 'sl', name: 'slovenščina', flag: 'SI' },
  { code: 'sr', name: 'српски', flag: 'RS' },
  { code: 'sv', name: 'svenska', flag: 'SE' },
  { code: 'th', name: 'ไทย', flag: 'TH' },
  { code: 'tr', name: 'Türkçe', flag: 'TR' },
  { code: 'uk', name: 'українська мова', flag: 'UA' },
  { code: 'vi', name: 'tiếng Việt', flag: 'VN' },
  { code: 'zh', name: '简体中文', flag: 'CN' },
  { code: 'zh-tw', name: '繁體中文（台灣）', flag: 'TW' },
];

export const DEFAULT_LOCALE = 'zh';

const byCode = new Map(LOCALES.map((l) => [l.code, l]));

export function isLocale(code: string): boolean {
  return byCode.has(code);
}

export function localeName(code: string): string {
  return byCode.get(code)?.name ?? code;
}
