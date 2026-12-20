import { useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Marker, Popup } from 'maplibre-gl'
import type { PositionAnchor } from 'maplibre-gl'
import { MapContext } from './mapContext'

/** React content pinned to a place on the map. */
export function MapMarker({ lat, lon, anchor = 'center', z = 1, children }: {
  lat: number
  lon: number
  anchor?: PositionAnchor
  /** Stacking order among markers. */
  z?: number
  children: ReactNode
}) {
  const map = useContext(MapContext)
  const [element] = useState(() => document.createElement('div'))
  const [marker] = useState(() => new Marker({ element, anchor }))

  useEffect(() => {
    if (!map) return
    marker.setLngLat([lon, lat]).addTo(map)
  }, [map, marker, lat, lon])
  useEffect(() => { element.style.zIndex = String(z) }, [element, z])
  useEffect(() => () => { marker.remove() }, [marker])

  return createPortal(children, element)
}

export function MapPopup({ lat, lon, offset = 18, onClose, children }: {
  lat: number
  lon: number
  offset?: number
  onClose: () => void
  children: ReactNode
}) {
  const map = useContext(MapContext)
  const [element] = useState(() => document.createElement('div'))
  useEffect(() => {
    if (!map) return
    const popup = new Popup({ offset, maxWidth: '260px', focusAfterOpen: false })
      .setLngLat([lon, lat])
      .setDOMContent(element)
      .addTo(map)
    popup.on('close', onClose)
    return () => {
      popup.off('close', onClose)
      popup.remove()
    }
  }, [map, element, lat, lon, offset, onClose])
  return createPortal(children, element)
}
