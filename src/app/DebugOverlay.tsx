import { useSyncExternalStore } from 'react'
import { clearLog, logSnapshot, subscribeLog } from './debugLog'
import { copyText } from './inspect'
import { t } from './strings'

export function DebugOverlay() {
  const lines = useSyncExternalStore(subscribeLog, logSnapshot)
  const copy = () => { void copyText(lines.join('\n')) }
  return (
    <pre className="debug-log">
      <button type="button" onClick={copy}>{t.debug.copy}</button>
      <button type="button" onClick={clearLog}>{t.debug.clear}</button>
      {'\n' + lines.join('\n')}
    </pre>
  )
}
