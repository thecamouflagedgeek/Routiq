import type { Avatar } from '../../lib/avatars'
import type { NavProgress, RouteLine } from '../../lib/navigation'

/** follow: the camera keeps the vehicle in view. free: the driver moved the map. overview: whole route. */
export type CameraMode = 'follow' | 'free' | 'overview'
export type Orientation = 'heading' | 'north'

export interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface MapNavigation {
  path: RouteLine
  progress: NavProgress
  camera: CameraMode
  orientation: Orientation
  avatar: Avatar
  zoom: number
  /** The driver moved the map by hand. */
  onExplore: () => void
  onVehicleClick: () => void
}
