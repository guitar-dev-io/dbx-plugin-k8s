import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import { normalizeLocale } from './locale'
import en from './locales/en.json'

const LANGUAGE_STORAGE_KEY = 'i18nextLng'

const resources = {
  en: { translation: en },
}

i18n
  .use(initReactI18next)
  .init({
    resources,
    fallbackLng: 'en',
    lng: 'en',
    supportedLngs: ['en'],
    load: 'currentOnly',
    debug: false,

    interpolation: {
      escapeValue: false,
    },

  })

if (typeof document !== 'undefined') {
  document.documentElement.lang = i18n.resolvedLanguage || i18n.language || 'en'
}

i18n.on('languageChanged', (language) => {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language
  }

  if (typeof window !== 'undefined') {
    const current = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (current !== language) {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
    }
  }
})

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== LANGUAGE_STORAGE_KEY) {
      return
    }

    if ('dbxPlugin' in window) return

    const nextLanguage = normalizeLocale(event.newValue ?? undefined)
    if (!nextLanguage || nextLanguage === i18n.language) {
      return
    }

    void i18n.changeLanguage(nextLanguage)
  })
}

export default i18n
