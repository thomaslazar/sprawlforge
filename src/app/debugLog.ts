// ?debug=1: on-page log, mirrored synchronously to localStorage so it survives
// an iOS page kill (no JS error, no Web Inspector). Every call is a no-op otherwise.
export const debugEnabled = ['1', 'true', ''].includes(new URLSearchParams(location.search).get('debug') ?? 'off')

const KEY = 'sprawlforge-debug'
const MAX = 200
const PREV_HEADER = '--- previous page life ---'

const read = (): string[] => {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as string[]) : []
  } catch {
    return []
  }
}

// previous life, read once before the first write replaces it
const prev: string[] = debugEnabled ? read() : []
const lines: string[] = []
const listeners = new Set<() => void>()
let snapshot: string[] = []

export function dlog(msg: string): void {
  if (!debugEnabled) return
  lines.push(`${(performance.now() / 1000).toFixed(2)} ${msg}`)
  if (lines.length > MAX) lines.splice(0, lines.length - MAX)
  try {
    localStorage.setItem(KEY, JSON.stringify(lines))
  } catch {
    /* storage full or blocked: the in-memory log still works */
  }
  snapshot = prev.length ? [...prev, PREV_HEADER, ...lines] : [...lines]
  listeners.forEach((l) => l())
}

/** lines stored by the previous page life, closed by a header line; empty if none */
export function dlogHistory(): string[] {
  return prev.length ? [...prev, PREV_HEADER] : []
}

/** overlay subscription: history + live lines, a new array per change */
export function subscribeLog(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
export const logSnapshot = (): string[] => snapshot

export function clearLog(): void {
  lines.length = 0
  prev.length = 0
  snapshot = []
  listeners.forEach((l) => l())
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}

if (debugEnabled) {
  snapshot = prev.length ? [...prev, PREV_HEADER] : []
  dlog(`load ua=${navigator.userAgent}`)
  dlog(`screen ${innerWidth}x${innerHeight} dpr=${devicePixelRatio}`)
  window.addEventListener('error', (e) => dlog(`error ${e.message}`))
  window.addEventListener('unhandledrejection', (e) => dlog(`error ${String(e.reason)}`))
  window.addEventListener('pagehide', (e) => dlog(`pagehide persisted=${e.persisted}`))
  document.addEventListener('visibilitychange', () => dlog(`visibilitychange ${document.visibilityState}`))
  let last = performance.now()
  setInterval(() => {
    const now = performance.now()
    if (now - last > 600) dlog(`stall ${Math.round(now - last)} ms`)
    last = now
  }, 250)
}
