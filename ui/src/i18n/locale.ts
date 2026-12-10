/** Canonical DBX locales. Keep aliases at the boundary, never in resource files. */
export const languages = [{ code: 'en', name: 'English' }] as const

export type SupportedLocale = (typeof languages)[number]['code']

/** This build is English-only: every host locale maps to English. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function normalizeLocale(_value?: string): SupportedLocale {
  return 'en'
}
