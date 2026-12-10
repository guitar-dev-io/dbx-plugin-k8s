import { afterEach, describe, expect, it } from 'vitest'

import i18n from './index'
import { syncHostLanguage } from './host-language'

describe('host language sync (English-only build)', () => {
  let off: (() => void) | undefined
  afterEach(() => off?.())

  it('stays in English whatever locale DBX reports', async () => {
    let listener: ((locale: string) => void) | undefined
    off = syncHostLanguage({
      ready: Promise.resolve(),
      locale: 'zh-CN',
      onLocaleChange: (fn) => {
        listener = fn
        return () => {}
      },
    })
    await Promise.resolve()
    listener?.('ja')
    await Promise.resolve()
    expect(i18n.language).toBe('en')
  })
})
