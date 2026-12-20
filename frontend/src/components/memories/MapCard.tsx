import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { IconButton } from '../ui'

export function Tile({ children }: { children: ReactNode }) {
  return <span className="icon-disc">{children}</span>
}

/** The card that floats over the map for whatever was tapped. */
export function MapCard({ lead, title, subtitle, onClose, children }: {
  lead: ReactNode
  title: string
  subtitle?: ReactNode
  onClose: () => void
  children?: ReactNode
}) {
  return (
    <section aria-label={title} className="map-card sheet-up slim-scroll">
      <div className="flex items-start gap-3.5">
        {lead}
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 className="line-clamp-2 text-lg font-semibold leading-tight">{title}</h2>
          {subtitle && <div className="mt-1 line-clamp-2 text-sm leading-snug" style={{ color: 'var(--text-3)' }}>{subtitle}</div>}
        </div>
        <IconButton label="Close" onClick={onClose} className="-mr-2 -mt-1.5"><X size={20} /></IconButton>
      </div>
      {children}
    </section>
  )
}

export function Tags({ tags }: { tags: string[] }) {
  if (!tags.length) return null
  return (
    <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Tags">
      {tags.map(tag => <li key={tag} className="rounded-full px-2.5 py-1 text-xs font-medium" style={{ background: 'var(--bg-2)', color: 'var(--text-2)' }}>{tag}</li>)}
    </ul>
  )
}
