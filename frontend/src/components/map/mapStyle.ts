import type { LayerSpecification, StyleSpecification } from 'maplibre-gl'

const BASE = 'https://basemaps.cartocdn.com/gl'

export function styleUrl(dark: boolean): string {
  return `${BASE}/${dark ? 'dark-matter' : 'positron'}-gl-style/style.json`
}

const NIGHT = {
  land: '#1b2b43',
  park: '#173d42',
  water: '#0b1a36',
  building: '#22344f',
  runway: '#2c4a75',
  casing: '#15233a',
  service: '#283a56',
  minor: '#33476a',
  secondary: '#435a82',
  primary: '#526b98',
  highway: '#667fae',
  rail: '#2c3e5c',
  border: '#4d6288',
  placeText: '#b4c2da',
  roadText: '#d3dcec',
  waterText: '#6f8bb8',
  halo: '#14213a',
}

function roadColor(id: string): string {
  if (/mot|trunk/.test(id)) return NIGHT.highway
  if (/pri/.test(id)) return NIGHT.primary
  if (/sec/.test(id)) return NIGHT.secondary
  if (/minor/.test(id)) return NIGHT.minor
  return NIGHT.service
}

function nightPaint(layer: LayerSpecification): Record<string, unknown> | null {
  const { id, type } = layer
  if (type === 'background') return { 'background-color': NIGHT.land }
  if (type === 'fill') {
    if (id === 'water') return { 'fill-color': NIGHT.water }
    if (id.startsWith('park')) return { 'fill-color': NIGHT.park, 'fill-opacity': 0.7 }
    if (id === 'building-top') return { 'fill-color': NIGHT.building, 'fill-outline-color': NIGHT.casing }
    if (id === 'building') return null
    if (id === 'water_shadow') return null
    return { 'fill-color': NIGHT.land }
  }
  if (type === 'line') {
    if (id === 'waterway') return { 'line-color': NIGHT.water }
    if (id.startsWith('boundary')) return { 'line-color': NIGHT.border }
    if (id.startsWith('aeroway')) return { 'line-color': NIGHT.runway }
    if (/rail/.test(id)) return { 'line-color': NIGHT.rail }
    return { 'line-color': /case/.test(id) ? NIGHT.casing : roadColor(id) }
  }
  if (type === 'symbol' && id !== 'housenumber') {
    const color = id.startsWith('water') ? NIGHT.waterText : id.startsWith('roadname') ? NIGHT.roadText : NIGHT.placeText
    return { 'text-color': color, 'text-halo-color': NIGHT.halo, 'text-halo-width': 1.2 }
  }
  return null
}

/** Recolour the provider's grey night map in navy, so roads stand out from land. */
export function nightStyle(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    layers: style.layers.map(layer => {
      const paint = nightPaint(layer)
      return paint ? ({ ...layer, paint: { ...('paint' in layer ? layer.paint : {}), ...paint } } as LayerSpecification) : layer
    }),
  }
}
