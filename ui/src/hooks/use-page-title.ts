import { BRAND_NAME } from '@/lib/brand'
import { useEffect } from 'react'

export function usePageTitle(title: string) {
  useEffect(() => {
    const previousTitle = document.title

    if (title) {
      document.title = `${title} - ${BRAND_NAME}`
    }

    return () => {
      document.title = previousTitle
    }
  }, [title])
}
