import {
  ArrowDownLeft, ArrowDownRight, ArrowUp, ArrowUpLeft, ArrowUpRight, CornerUpLeft, CornerUpRight,
  Flag, MapPin, Merge, RotateCcw, Ship, Undo2, type LucideIcon,
} from 'lucide-react'

const ICONS: Record<string, LucideIcon> = {
  left: CornerUpLeft,
  right: CornerUpRight,
  'slight-left': ArrowUpLeft,
  'slight-right': ArrowUpRight,
  'sharp-left': ArrowDownLeft,
  'sharp-right': ArrowDownRight,
  'uturn-left': Undo2,
  'uturn-right': Undo2,
  roundabout: RotateCcw,
  'roundabout-exit': ArrowUpRight,
  merge: Merge,
  ferry: Ship,
  arrive: Flag,
  waypoint: MapPin,
}

/** Lucide's U-turn lies on its side; stand it up and mirror it for right-hand turns. */
const TRANSFORM: Record<string, string> = {
  'uturn-left': 'rotate(-90deg)',
  'uturn-right': 'scaleX(-1) rotate(-90deg)',
}

export function ManeuverIcon({ maneuver, size, strokeWidth = 2.4 }: { maneuver: string; size: number; strokeWidth?: number }) {
  const Icon = ICONS[maneuver] ?? ArrowUp
  return <Icon size={size} strokeWidth={strokeWidth} aria-hidden className="shrink-0" style={{ transform: TRANSFORM[maneuver] }} />
}
