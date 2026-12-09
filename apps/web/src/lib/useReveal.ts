// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'react'

/** Adds the `in` class to the element (and any `.reveal` descendants) once it scrolls into view. */
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const targets = [el, ...Array.from(el.querySelectorAll<HTMLElement>('.reveal'))]
    if (typeof IntersectionObserver === 'undefined') {
      targets.forEach((t) => t.classList.add('in'))
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('in')
            io.unobserve(e.target)
          }
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
    )
    targets.forEach((t) => io.observe(t))
    return () => io.disconnect()
  }, [])
  return ref
}
