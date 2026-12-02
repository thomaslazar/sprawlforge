import { useEffect, useState } from 'react'

export const NARROW_QUERY = '(max-width: 699px)'

const mq = () => (typeof matchMedia === 'function' ? matchMedia(NARROW_QUERY) : null)

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => mq()?.matches ?? false)
  useEffect(() => {
    const m = mq()
    if (!m) return
    const on = () => setNarrow(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return narrow
}
