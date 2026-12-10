import { describe, expect, it } from 'vitest'

import { languages, normalizeLocale } from './locale'

describe('locale normalization (English-only build)', () => {
  it('ships English as the only language', () => {
    expect(languages.map(({ code }) => code)).toEqual(['en'])
  })

  it.each(['zh_CN', 'zh-TW', 'ja-JP', 'pt-BR', 'th-TH', 'en-US', '', undefined])(
    '%s -> en',
    (value) => {
      expect(normalizeLocale(value)).toBe('en')
    }
  )
})
