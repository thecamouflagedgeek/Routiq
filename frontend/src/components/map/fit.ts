import type { Map as MapLibreMap, PaddingOptions } from 'maplibre-gl'
import type { Insets } from './mapTypes'

/** Padding that keeps a route clear of the panels, shrunk when the map is too small for it. */
export function fitPadding(map: MapLibreMap, insets: Insets, extra: number): Required<PaddingOptions> {
  const { clientWidth, clientHeight } = map.getContainer()
  const wide = insets.left + insets.right + extra * 2
  const tall = insets.top + insets.bottom + extra * 2
  const x = Math.min(1, (clientWidth * 0.7) / wide)
  const y = Math.min(1, (clientHeight * 0.82) / tall)
  return {
    top: (insets.top + extra) * y,
    bottom: (insets.bottom + extra) * y,
    left: (insets.left + extra) * x,
    right: (insets.right + extra) * x,
  }
}
