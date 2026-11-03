import { useSyncExternalStore } from 'react'
import { clearLog, logSnapshot, subscribeLog } from './debugLog'
import { t } from './strings'

export function DebugOverlay() {
  const lines = useSyncExternalStore(subscribeLog, logSnapshot)
  const copy = () => {
    try {
      void navigator.clipboard.writeText(lines.join('\n')).catch(() => {})
    } catch {
      /* clipboard unavailable */
    }
  }
  return (
    <pre className="debug-log">
      <button type="button" onClick={copy}>{t.debug.copy}</button>
      <button type="button" onClick={clearLog}>{t.debug.clear}</button>
      {'\n' + lines.join('\n')}
    </pre>
  )
}
