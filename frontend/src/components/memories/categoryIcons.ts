import { Bookmark, Briefcase, Coffee, Home, MapPin, Plane, Star, User, UtensilsCrossed, type LucideIcon } from 'lucide-react'

const ICONS: Record<string, LucideIcon> = {
  home: Home, work: Briefcase, favourite: Star, restaurant: UtensilsCrossed, cafe: Coffee, travel: Plane, personal: User, other: MapPin,
}

export const categoryIcon = (id: string): LucideIcon => ICONS[id] ?? Bookmark
