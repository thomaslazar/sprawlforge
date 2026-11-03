import { beforeEach, describe, expect, it, vi } from 'vitest'

const store: Record<string, string> = {}
const setItem = vi.fn((k: string, v: string) => { store[k] = v })

async function load() {
  vi.resetModules()
  return import('./debugLog')
}

describe('debugLog', () => {
  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k]
    setItem.mockClear()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem, removeItem: (k: string) => { delete store[k] } })
    vi.stubGlobal('location', { search: '?debug=1' })
    vi.stubGlobal('window', { addEventListener: () => {} })
    vi.stubGlobal('document', { addEventListener: () => {} })
    vi.stubGlobal('navigator', { userAgent: 'ua' })
    vi.stubGlobal('setInterval', () => 0)
    vi.stubGlobal('innerWidth', 1)
    vi.stubGlobal('innerHeight', 2)
    vi.stubGlobal('devicePixelRatio', 3)
  })

  it('appends lines with a timestamp prefix', async () => {
    const m = await load()
    m.dlog('hello')
    const lines = JSON.parse(store['sprawlforge-debug']) as string[]
    expect(lines.at(-1)).toMatch(/^\d+\.\d\d hello$/)
  })

  it('caps the log at 200 lines', async () => {
    const m = await load()
    for (let i = 0; i < 300; i++) m.dlog(`l${i}`)
    const lines = JSON.parse(store['sprawlforge-debug']) as string[]
    expect(lines).toHaveLength(200)
    expect(lines.at(-1)).toMatch(/l299$/)
  })

  it('persists on every call', async () => {
    const m = await load()
    const before = setItem.mock.calls.length
    m.dlog('a')
    m.dlog('b')
    expect(setItem.mock.calls.length).toBe(before + 2)
  })

  it('returns the previous life after a fresh module load', async () => {
    const m = await load()
    m.dlog('first life')
    const m2 = await load()
    const h = m2.dlogHistory()
    expect(h.some((l) => l.endsWith('first life'))).toBe(true)
    expect(h.at(-1)).toBe('--- previous page life ---')
  })

  it('is a no-op when disabled', async () => {
    vi.stubGlobal('location', { search: '' })
    const m = await load()
    m.dlog('x')
    expect(setItem).not.toHaveBeenCalled()
  })

  it('clear empties the log, notifies, and a later life has no history', async () => {
    const m = await load()
    m.dlog('x')
    const l = vi.fn()
    m.subscribeLog(l)
    m.clearLog()
    expect(l).toHaveBeenCalled()
    expect(m.logSnapshot()).toEqual([])
    expect(store['sprawlforge-debug']).toBeUndefined()
    expect((await load()).dlogHistory()).toEqual([])
  })

  it.each([['?debug=0', false], ['?debug=1', true], ['?debug=true', true], ['?debug', true], ['', false]])('flag %s', async (search, on) => {
    vi.stubGlobal('location', { search })
    expect((await load()).debugEnabled).toBe(on)
  })
})
