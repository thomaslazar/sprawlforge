import type { RoadClass, ZoneType } from '../gen/types'

export interface Theme {
  id: string
  label: string
  bg: string
  water: string
  /** river, canal and basin water; sea and estuary use `water` */
  waterRiver: string
  waterLake: string
  /** bank strokes by shore type (a basin edge takes the quay line) */
  bank: Record<'quay' | 'riprap' | 'beach' | 'marsh' | 'cliff' | 'rock', string>
  shoreGlow: string
  districtFill: Record<ZoneType, string>
  districtLabel: string
  road: Record<RoadClass, string>
  /** podium: hatch line tone; podiumBase: its base fill (tower-on-podium blocks) */
  building: { fill: string; stroke: string; podium: string; podiumBase: string }
  /** non-building lots: paving tints; parking is asphalt, a clear step darker than plaza and yard; stripe = kerb, stall ticks and bay centre line, a strong step off the asphalt */
  lot: { parking: string; plaza: string; yard: string; green: string; pool: string; stripe: string }
  /** furniture on green lots, by kind (lawn and trees fill, path and footbridge stroke, structure fill) */
  furniture: { lawn: string; trees: string; treeDot: string; path: string; structure: string; footbridge: string; plot: string }
  /** strip lots along the highway frontage */
  frontage: { fill: string; stroke: string }
  /** walled corporate compounds */
  compound: { fence: string; ground: string }
  poi: { marker: string; label: string }
  bridge: { deck: string; shadow: string }
  highway: { trench: string; hatch: string }
  arcology: { fill: string; stroke: string; ring: string }
  megablock: { fill: string; alley: string }
  scaleBar: string
  glow: boolean
}

// "Restrained Neon" palette (docs/specs research): desaturated base + a
// tight lightness ramp per district so all six zones separate at a glance,
// glow reserved for highway/arterial strokes only (see svg.ts) rather than
// blooming labels/markers into an indistinct mass.
const neon: Theme = {
  id: 'neon',
  label: 'Neon',
  bg: '#0a0c12',
  water: '#0d1c2b',
  waterRiver: '#0e2230',
  waterLake: '#132954',
  bank: { quay: '#d4c08a', riprap: '#9a8672', beach: '#8a7d4a', marsh: '#3f9fc4', cliff: '#b0804f', rock: '#7d8ea6' },
  shoreGlow: '#05080d',
  districtFill: {
    corp: '#2c2a28',
    residential: '#22201c',
    slum: '#2a2019',
    industrial: '#1a2117',
    entertainment: '#2c1a2c',
    docks: '#2a2c1c',
  },
  districtLabel: '#9fb8c8',
  road: { highway: '#e8577f', arterial: '#4fc9d9', street: '#3a4560', ramp: '#44879c' },
  building: { fill: '#202840', stroke: '#4a5a7a', podium: '#2e3856', podiumBase: '#252d48' },
  lot: { parking: '#070a10', plaza: '#161c2c', yard: '#0f131d', green: '#16301f', pool: '#12304a', stripe: '#4a5a7a' },
  furniture: { lawn: '#1b3a26', trees: '#0f2a19', treeDot: '#2c6b42', path: '#4a5a7a', structure: '#2c3a52', footbridge: '#9aa4b8', plot: '#3a3016' },
  frontage: { fill: '#3a2a12', stroke: '#d08a45' },
  compound: { fence: '#4fc9d9', ground: '#10202a' },
  poi: { marker: '#ffb454', label: '#ffdca8' },
  bridge: { deck: '#8a93a6', shadow: '#04060a' },
  highway: { trench: '#080a0f', hatch: '#8a93a6' },
  arcology: { fill: '#2c3d66', stroke: '#4fc9d9', ring: '#2f7f8c' },
  megablock: { fill: '#0f1424', alley: '#d08a45' },
  scaleBar: '#9fb8c8',
  glow: true,
}

const print: Theme = {
  id: 'print',
  label: 'Print',
  bg: '#ffffff',
  water: '#dce8f0',
  waterRiver: '#d6e7ee',
  waterLake: '#b6cce5',
  bank: { quay: '#1b4b78', riprap: '#7a6a58', beach: '#e3d08a', marsh: '#2f7fa8', cliff: '#8a5a3a', rock: '#6a6a6a' },
  shoreGlow: '#9fb4c0',
  districtFill: {
    corp: '#f1efe9',
    residential: '#f4f4f0',
    slum: '#f9ede6',
    industrial: '#ebf3e6',
    entertainment: '#f6edf4',
    docks: '#f2f0e0',
  },
  districtLabel: '#333333',
  road: { highway: '#222222', arterial: '#555555', street: '#bbbbbb', ramp: '#888888' },
  building: { fill: '#e2e2dc', stroke: '#88888a', podium: '#d8d8d4', podiumBase: '#f0f0ee' },
  lot: { parking: '#c4c4c0', plaza: '#f3f3f0', yard: '#f8f8f6', green: '#dfe8d8', pool: '#d6e6f2', stripe: '#7c7c78' },
  furniture: { lawn: '#e3ecd6', trees: '#c4d8b0', treeDot: '#8fb27a', path: '#c9c2b0', structure: '#d8d4c8', footbridge: '#ffffff', plot: '#e8dcb8' },
  frontage: { fill: '#c9c9c4', stroke: '#6a6a66' },
  compound: { fence: '#444444', ground: '#d4d8cf' },
  poi: { marker: '#b03030', label: '#222222' },
  bridge: { deck: '#e8e8e2', shadow: '#b5b5b0' },
  highway: { trench: '#d9d9d9', hatch: '#e8e8e2' },
  arcology: { fill: '#d5dbe8', stroke: '#555555', ring: '#9a9a9a' },
  megablock: { fill: '#8c8c88', alley: '#2a2a2a' },
  scaleBar: '#222222',
  glow: false,
}

// classic architectural-drafting look: deep blueprint-blue field, near-white
// linework for roads/buildings (buildings barely filled, read as outlines),
// white-cyan labels, no glow — district fills are barely-differentiated blue
// tints so zoning still reads without competing with the linework
const blueprint: Theme = {
  id: 'blueprint',
  label: 'Blueprint',
  bg: '#0b2e59',
  water: '#082444',
  waterRiver: '#082a47',
  waterLake: '#052573',
  bank: { quay: '#f2c94c', riprap: '#7fa6cf', beach: '#3f78b0', marsh: '#6fd0e8', cliff: '#a8d0f5', rock: '#8fbbe8' },
  shoreGlow: '#0b2e59',
  districtFill: {
    corp: '#0f3564',
    residential: '#0d3160',
    slum: '#0b2c58',
    industrial: '#0e3462',
    entertainment: '#11386a',
    docks: '#0c305d',
  },
  districtLabel: '#dff3ff',
  road: { highway: '#ffffff', arterial: '#f1fbff', street: '#9dc4e0', ramp: '#c7e0f0' },
  building: { fill: '#0e335f', stroke: '#e4f4ff', podium: '#1c4a7a', podiumBase: '#133a68' },
  lot: { parking: '#041a33', plaza: '#0d3056', yard: '#0b2d56', green: '#1f5236', pool: '#14507d', stripe: '#5c8fc4' },
  furniture: { lawn: '#0f3a66', trees: '#0a2c52', treeDot: '#3f7fb8', path: '#2a6aa0', structure: '#1c4a7a', footbridge: '#e4f4ff', plot: '#134470' },
  frontage: { fill: '#1a4f8c', stroke: '#e4f4ff' },
  compound: { fence: '#f1fbff', ground: '#0d3a6e' },
  poi: { marker: '#eaf7ff', label: '#dff3ff' },
  bridge: { deck: '#e4f4ff', shadow: '#071c38' },
  highway: { trench: '#09274c', hatch: '#e4f4ff' },
  arcology: { fill: '#2a6aa8', stroke: '#f1fbff', ring: '#7fb0d8' },
  megablock: { fill: '#061f3f', alley: '#bfe3ff' },
  scaleBar: '#dff3ff',
  glow: false,
}

const synthwave: Theme = {
  id: 'synthwave',
  label: 'Synthwave',
  bg: '#14091f',
  water: '#190f33',
  waterRiver: '#1a1536',
  waterLake: '#341d57',
  bank: { quay: '#e6b86a', riprap: '#b0789a', beach: '#8a6a9a', marsh: '#4aa8d8', cliff: '#c9a8ff', rock: '#8e72c8' },
  shoreGlow: '#0a0616',
  districtFill: {
    corp: '#34282c',
    residential: '#2a1a1a',
    slum: '#2e1220',
    industrial: '#1a2a1a',
    entertainment: '#3a1a38',
    docks: '#2c2c14',
  },
  districtLabel: '#d9b8ff',
  road: { highway: '#ff3fa4', arterial: '#33c2e6', street: '#4a3a66', ramp: '#3e7ea6' },
  building: { fill: '#251a3a', stroke: '#6b4f99', podium: '#38285a', podiumBase: '#2c2046' },
  lot: { parking: '#0a0514', plaza: '#1d1233', yard: '#170c27', green: '#1c3a2c', pool: '#1a2f5a', stripe: '#5e4690' },
  furniture: { lawn: '#1f2a3a', trees: '#16202e', treeDot: '#3f8f7a', path: '#5a4a88', structure: '#38285a', footbridge: '#b8a0e8', plot: '#3a2a4a' },
  frontage: { fill: '#3d2b5e', stroke: '#6b4f99' },
  compound: { fence: '#33c2e6', ground: '#1d1433' },
  poi: { marker: '#ffe14d', label: '#fff2cc' },
  bridge: { deck: '#a893c9', shadow: '#0c0616' },
  highway: { trench: '#11081a', hatch: '#a893c9' },
  arcology: { fill: '#3d2766', stroke: '#33c2e6', ring: '#2a7894' },
  megablock: { fill: '#150d24', alley: '#e8a070' },
  scaleBar: '#d9b8ff',
  glow: true,
}

const tokyoNight: Theme = {
  id: 'tokyo-night',
  label: 'Tokyo Night',
  bg: '#1a1b26',
  water: '#13141f',
  waterRiver: '#131b28',
  waterLake: '#1d2346',
  bank: { quay: '#e0af68', riprap: '#9a8478', beach: '#8a8668', marsh: '#4aa3c8', cliff: '#b08a64', rock: '#7a85b8' },
  shoreGlow: '#0f1019',
  districtFill: {
    corp: '#2a2824',
    residential: '#1e2220',
    slum: '#2c2018',
    industrial: '#202a22',
    entertainment: '#30202e',
    docks: '#2a2c1a',
  },
  districtLabel: '#c0caf5',
  road: { highway: '#f7768e', arterial: '#7dcfff', street: '#414868', ramp: '#5f8cb4' },
  building: { fill: '#24283b', stroke: '#565f89', podium: '#363b57', podiumBase: '#2b3047' },
  lot: { parking: '#0c0d14', plaza: '#202233', yard: '#1b1c29', green: '#1f3a2e', pool: '#1d3550', stripe: '#565f89' },
  furniture: { lawn: '#233a33', trees: '#1a2c27', treeDot: '#3f7a5f', path: '#3b4261', structure: '#363b57', footbridge: '#a9b1d6', plot: '#3a3a2a' },
  frontage: { fill: '#3a4160', stroke: '#565f89' },
  compound: { fence: '#7dcfff', ground: '#16202e' },
  poi: { marker: '#e0af68', label: '#f0c894' },
  bridge: { deck: '#a9b1d6', shadow: '#0d0e14' },
  highway: { trench: '#161720', hatch: '#a9b1d6' },
  arcology: { fill: '#34406a', stroke: '#7dcfff', ring: '#4f7f9f' },
  megablock: { fill: '#0a0b10', alley: '#e0af68' },
  scaleBar: '#c0caf5',
  glow: false,
}

export const themes: Record<string, Theme> = { neon, print, blueprint, synthwave, 'tokyo-night': tokyoNight }

export function getTheme(id: string): Theme {
  return Object.hasOwn(themes, id) ? themes[id] : print
}
