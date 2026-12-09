// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react'

export const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'how', label: 'How it works' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'lab', label: 'Lab' },
] as const

export type TabId = (typeof TABS)[number]['id']

const ALIASES: Record<string, TabId> = { '': 'overview', top: 'overview' }

/** Maps a location hash to a tab; undefined for in-page anchors such as #step-3. */
export function tabFromHash(hash: string): TabId | undefined {
  const h = hash.replace(/^#\/?/, '')
  if (h in ALIASES) return ALIASES[h]
  return TABS.find((t) => t.id === h)?.id
}

/** Hash-routed tab state: #how, #evidence, #lab. Back/forward and shared links work. */
export function useTab(): TabId {
  const [tab, setTab] = useState<TabId>(() => tabFromHash(typeof location === 'undefined' ? '' : location.hash) ?? 'overview')
  useEffect(() => {
    const on = () => {
      const next = tabFromHash(location.hash)
      if (!next) return // an anchor inside the current tab
      setTab((prev) => {
        if (prev !== next) window.scrollTo({ top: 0 })
        return next
      })
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return tab
}
