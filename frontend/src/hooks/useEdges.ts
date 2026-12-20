import { useCallback, useEffect, useRef, useState } from 'react'

/** Follows an element's top and bottom edge on screen while it is mounted. */
export function useEdges() {
  const [edges, setEdges] = useState<{ top: number; bottom: number } | null>(null)
  const observer = useRef<ResizeObserver | null>(null)
  const node = useRef<HTMLElement | null>(null)

  const measure = useCallback(() => {
    if (!node.current) return
    const { top, bottom } = node.current.getBoundingClientRect()
    setEdges(old => (old && Math.abs(old.top - top) < 1 && Math.abs(old.bottom - bottom) < 1 ? old : { top, bottom }))
  }, [])

  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect()
    node.current = element
    if (!element) {
      setEdges(null)
      return
    }
    observer.current = new ResizeObserver(measure)
    observer.current.observe(element)
    measure()
  }, [measure])

  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  return [ref, edges] as const
}
