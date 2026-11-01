import { useEffect, useState } from 'react'
import { packs } from '../gen/names/packs'
import { themes } from '../render/theme'
import type { AppState } from './params'
import { t } from './strings'
import { TAG_GROUPS, type Tag, type TagGroup } from './tags'

// river/lakes/islands/piers: free toggles, no exclusion — presented together
// as a water-themed chip row (piers is water-themed too: harbor decor).
const WATER_TAGS: Tag[] = ['river', 'lakes', 'islands', 'piers']

const LANDMARK_TAGS: Tag[] = ['arcology', 'megablock', 'parkground']

interface Props {
  applied: AppState
  pendingTags: Tag[]
  busy: boolean
  showPois: boolean
  pngScale: number
  onChange: (s: AppState) => void
  onPendingTagsChange: (tags: Tag[]) => void
  onReroll: () => void
  onUpdate: () => void
  onDice: () => void
  onShowPoisChange: (show: boolean) => void
  onPngScaleChange: (scale: number) => void
  onExport: (kind: 'svg' | 'png' | 'pdf') => void
  sheetOpen: boolean
  onSheetToggle: () => void
}

// two independent visual channels: `pending` (staged chip selection, darker
// fill) and `applied` (what the visible map was actually built with, a
// lighter ring) — they can disagree until the next Reroll.
function Chip({
  label,
  pending,
  applied,
  onClick,
  disabled,
  title,
}: {
  label: string
  pending: boolean
  applied: boolean
  onClick: () => void
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      className="chip"
      aria-pressed={pending}
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        padding: '4px 10px',
        marginRight: 6,
        marginBottom: 6,
        borderRadius: 999,
        border: '1px solid #888',
        boxShadow: applied ? '0 0 0 2px #9fd8ff' : 'none',
        background: pending ? '#2323a0' : 'transparent',
        color: pending ? '#fff' : 'inherit',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {label}
    </button>
  )
}

export function KnobPanel({
  applied,
  pendingTags,
  busy,
  showPois,
  pngScale,
  onChange,
  onPendingTagsChange,
  onReroll,
  onUpdate,
  onDice,
  onShowPoisChange,
  onPngScaleChange,
  onExport,
  sheetOpen,
  onSheetToggle,
}: Props) {
  const setPack = (pack: string) => onChange({ ...applied, pack })
  const setTheme = (theme: string) => onChange({ ...applied, theme })

  // seed regenerates the map (expensive) — apply on commit only, not per keystroke
  const [seedInput, setSeedInput] = useState(String(applied.seed))
  useEffect(() => setSeedInput(String(applied.seed)), [applied.seed])
  const commitSeed = () => {
    const seed = Number(seedInput) >>> 0
    if (seed !== applied.seed) onChange({ ...applied, seed })
  }

  const isDry = (tags: Tag[]): boolean =>
    tags.includes('inland') && !tags.includes('river') && !tags.includes('lakes')
  // piers need water — auto-unstage a staged piers chip the moment the
  // staged combo goes explicitly dry (inland, no river, no lakes)
  const dryGate = (tags: Tag[]): Tag[] => (isDry(tags) ? tags.filter((tg) => tg !== 'piers') : tags)

  const toggleTag = (group: TagGroup, tag: Tag) => {
    const active = pendingTags.includes(tag)
    const withoutGroup = pendingTags.filter((tg) => !(TAG_GROUPS[group] as readonly string[]).includes(tg))
    const next = active ? withoutGroup : [...withoutGroup, tag]
    onPendingTagsChange(dryGate(next))
  }

  const toggleWaterTag = (tag: Tag) => {
    const active = pendingTags.includes(tag)
    const next = active ? pendingTags.filter((tg) => tg !== tag) : [...pendingTags, tag]
    onPendingTagsChange(dryGate(next))
  }

  const piersDisabled = isDry(pendingTags)

  return (
    <div className={'panel' + (sheetOpen ? ' panel-open' : '')}>
      <div className="sheet-handle" />
      <div className="panel-title">
        <h1 style={{ fontSize: 18 }}>{t.appTitle}</h1>
        <h2 style={{ fontSize: 14, opacity: 0.7 }}>{t.toolTitle}</h2>
      </div>
      <div className="sheet-bar">
        <button onClick={onReroll} disabled={busy} style={{ flex: 1, padding: 8 }}>
          {t.knobs.reroll}
        </button>
        <button onClick={onUpdate} disabled={busy} style={{ flex: 1, padding: 8 }}>
          {t.knobs.update}
        </button>
        <button className="sheet-toggle" aria-expanded={sheetOpen} onClick={onSheetToggle} style={{ padding: 8 }}>
          {sheetOpen ? t.knobs.close : t.knobs.settings}
        </button>
        <span className="sheet-seed">{applied.seed}</span>
      </div>
      <div className="panel-body">
        <label style={{ display: 'block', marginBottom: 12 }}>
          {t.knobs.seed}
          <div className="seed-row" style={{ display: 'flex', gap: 6 }}>
            <input
              type="number"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              onBlur={commitSeed}
              onKeyDown={(e) => e.key === 'Enter' && commitSeed()}
              style={{ flex: 1, minWidth: 0 }}
            />
            <button
              type="button"
              onClick={onDice}
              disabled={busy}
              aria-label={t.knobs.diceLabel}
              title={t.knobs.diceLabel}
              style={{ padding: '4px 8px' }}
            >
              {t.knobs.dice}
            </button>
          </div>
        </label>
        {(Object.keys(TAG_GROUPS) as TagGroup[]).map((group) => (
          <div key={group} style={{ marginBottom: 12 }}>
            <div style={{ marginBottom: 4 }}>{t.tagGroups[group]}</div>
            <div className="chips">
              {TAG_GROUPS[group].map((tag) => (
                <Chip
                  key={tag}
                  label={t.tags[tag]}
                  pending={pendingTags.includes(tag)}
                  applied={applied.tags.includes(tag)}
                  onClick={() => toggleTag(group, tag)}
                />
              ))}
            </div>
          </div>
        ))}
        <div style={{ marginBottom: 12 }}>
          <div style={{ marginBottom: 4 }}>{t.tagGroups.water}</div>
          <div className="chips">
            {WATER_TAGS.map((tag) => (
              <Chip
                key={tag}
                label={t.tags[tag]}
                pending={pendingTags.includes(tag)}
                applied={applied.tags.includes(tag)}
                onClick={() => toggleWaterTag(tag)}
                disabled={tag === 'piers' ? piersDisabled : undefined}
                title={tag === 'piers' && piersDisabled ? t.tags.piersNeedsWater : undefined}
              />
            ))}
          </div>
          {piersDisabled && <div className="piers-note">{t.tags.piersNeedsWater}</div>}
        </div>
        <div style={{ marginBottom: 12 }}>
          <div style={{ marginBottom: 4 }}>{t.tagGroups.landmarks}</div>
          <div className="chips">
            {LANDMARK_TAGS.map((tag) => (
              <Chip
                key={tag}
                label={t.tags[tag]}
                pending={pendingTags.includes(tag)}
                applied={applied.tags.includes(tag)}
                onClick={() => toggleWaterTag(tag)}
              />
            ))}
          </div>
        </div>
        <label style={{ display: 'block', marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={showPois}
            onChange={(e) => onShowPoisChange(e.target.checked)}
            style={{ marginRight: 6 }}
          />
          {t.knobs.showPois}
        </label>
        <label style={{ display: 'block', marginBottom: 12 }}>
          {t.knobs.pack}
          <select value={applied.pack} onChange={(e) => setPack(e.target.value)} style={{ width: '100%' }}>
            {Object.values(packs).map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label style={{ display: 'block', marginBottom: 12 }}>
          {t.knobs.theme}
          <select value={applied.theme} onChange={(e) => setTheme(e.target.value)} style={{ width: '100%' }}>
            {Object.values(themes).map((th) => (
              <option key={th.id} value={th.id}>{th.label}</option>
            ))}
          </select>
        </label>
        <label style={{ display: 'block', marginBottom: 8 }}>
          {t.exports.pngScale}
          <select
            value={pngScale}
            onChange={(e) => onPngScaleChange(Number(e.target.value))}
            style={{ width: '100%' }}
          >
            {[1, 2, 4].map((s) => (
              <option key={s} value={s}>{s}×</option>
            ))}
          </select>
        </label>
        <div className="export-row" style={{ display: 'grid', gap: 8, marginTop: 8 }}>
          <button onClick={() => onExport('svg')}>{t.exports.svg}</button>
          <button onClick={() => onExport('png')}>{t.exports.png}</button>
          <button onClick={() => onExport('pdf')}>{t.exports.pdf}</button>
        </div>
      </div>
    </div>
  )
}
