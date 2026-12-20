import type { Hazard } from '../../types'

/** Whatever is selected on the map. Saved things are named by id, so edits show at once. */
export type MapItem =
  | { kind: 'warning'; hazards: Hazard[] }
  | { kind: 'place' | 'visit' | 'journey' | 'photo'; id: string }
  | { kind: 'pin'; lat: number; lon: number; name: string; address: string }

export const isSelected = (item: MapItem | null, kind: MapItem['kind'], id: string) =>
  item !== null && item.kind === kind && 'id' in item && item.id === id
