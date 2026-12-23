import { areaPhoto } from '../lib/areaPhotos'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import {
  ArrowDownUp,
  ArrowLeft,
  Building2,
  BriefcaseBusiness,
  Bookmark,
  Clock3,
  Crosshair,
  GraduationCap,
  House,
  Hospital,
  LoaderCircle,
  MapPin,
  Route,
  TrainFront,
  TrendingUp,
  X,
} from 'lucide-react'
import { usePlaceSearch } from '../hooks/usePlaceSearch'
import {
  loadPlaceHistory,
  loadSmartSavedPlaces,
  recordPlaceSelection,
  recordPlaceVisit,
  samePlace,
  type PlaceHistoryEntry,
} from '../services/places'
import { useMemories } from '../services/memoryStore'
import { Button, IconButton } from '../components/ui'
import type { Place } from '../types'

export type RouteField = 'start' | 'end'

interface Props {
  start: Place | null
  end: Place | null
  initialField: RouteField
  loading: boolean
  routeError: string | null
  gpsStatus: string
  gpsError?: string | null
  gpsPosition: [number, number] | null
  getCurrentLocation: () => Promise<Place | null>
  onStartChange: (place: Place | null) => void
  onEndChange: (place: Place | null) => void
  onBack: () => void
  onPickOnMap: (field: RouteField) => void
  onFindRoutes: () => Promise<boolean>
  onSavePlace: (place: Place) => void
}

function title(place: Place): string {
  return place.name || place.label
}

export function RoutePlanner({
  start,
  end,
  initialField,
  loading,
  routeError,
  gpsStatus,
  gpsError,
  gpsPosition,
  getCurrentLocation,
  onStartChange,
  onEndChange,
  onBack,
  onPickOnMap,
  onFindRoutes,
  onSavePlace,
}: Props) {
  const [activeField, setActiveField] = useState<RouteField>(initialField)
  const [query, setQuery] = useState('')
  const [gpsFailed, setGpsFailed] = useState(false)
  const { results, loading: searchLoading, failed: searchFailed } = usePlaceSearch(query, gpsPosition)
  const [gpsLoading, setGpsLoading] = useState(false)
  const [placeToSave, setPlaceToSave] = useState<Place | null>(null)
  const { places: kept } = useMemories()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read again when the saved places change
  const savedPlaces = useMemo(() => loadSmartSavedPlaces(), [kept])
  const [history, setHistory] = useState<PlaceHistoryEntry[]>(() => loadPlaceHistory())
  const startRef = useRef<HTMLInputElement>(null)
  const endRef = useRef<HTMLInputElement>(null)
  const startValue = activeField === 'start' ? query || (start ? title(start) : '') : start ? title(start) : ''
  const endValue = activeField === 'end' ? query || (end ? title(end) : '') : end ? title(end) : ''

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = activeField === 'start' ? startRef.current : endRef.current
      input?.focus()
      input?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [activeField])

  const frequentPlaces = useMemo(
    () => [...history].filter(entry => entry.visits > 1).sort((a, b) => b.visits - a.visits).slice(0, 4),
    [history],
  )
  const recentPlaces = useMemo(
    () => history.filter(entry => !savedPlaces.some(place => samePlace(place, entry.place))).slice(0, 5),
    [history, savedPlaces],
  )
  const searchText = query.trim().toLocaleLowerCase()
  const searchSuggestions = useMemo(() => {
    if (!searchText) return []
    const candidates = [
      ...savedPlaces.filter(place => matchesPlace(place, searchText)),
      ...history.filter(entry => matchesPlace(entry.place, searchText)).map(entry => entry.place),
      ...results,
    ]
    const unique: Place[] = []
    for (const place of candidates) {
      if (!unique.some(existing => samePlace(existing, place))) unique.push(place)
    }
    return unique
  }, [searchText, savedPlaces, history, results])
  const isCurrentLocationQuery = /^(my\s+)?(current|here|gps|location)/i.test(query.trim())
  const hasBoth = Boolean(start && end)
  const sameEndpoint = Boolean(start && end && samePlace(start, end))
  const savedSelected = Boolean(placeToSave && savedPlaces.some(place => samePlace(place, placeToSave)))

  const choosePlace = (place: Place) => {
    if (activeField === 'start') onStartChange(place)
    else onEndChange(place)
    recordPlaceSelection(place)
    setPlaceToSave(savedPlaces.some(saved => samePlace(saved, place)) ? null : place)
    setHistory(loadPlaceHistory())
    setQuery('')
    const otherField = activeField === 'start' ? 'end' : 'start'
    const otherEmpty = otherField === 'start' ? !start : !end
    if (otherEmpty) setActiveField(otherField)
  }

  const clearField = (field: RouteField) => {
    if (field === 'start') onStartChange(null)
    else onEndChange(null)
    if (activeField === field) setQuery('')
    setPlaceToSave(null)
    setActiveField(field)
    requestAnimationFrame(() => (field === 'start' ? startRef.current : endRef.current)?.focus())
  }

  const swap = () => {
    onStartChange(end)
    onEndChange(start)
    setQuery('')
    setPlaceToSave(null)
  }

  const fillCurrentLocation = async () => {
    setGpsLoading(true)
    setGpsFailed(false)
    const place = await getCurrentLocation()
    setGpsLoading(false)
    if (place) choosePlace(place)
    else setGpsFailed(true)
  }

  const findRoutes = async () => {
    if (!start || !end || sameEndpoint || loading) return
    const ok = await onFindRoutes()
    if (ok) {
      recordPlaceVisit(start)
      recordPlaceVisit(end)
      onBack()
    }
  }

  const searching = searchText.length > 0

  return (
    <div className="route-planner-content flex h-full min-h-0 w-full flex-col overflow-hidden text-[var(--text)]" style={{ background: 'var(--surface)' }}>
      <div className="mx-auto flex h-full w-full min-h-0 flex-col">
        <header className="shrink-0 px-4 pb-3 sm:px-6 md:px-0">
          <div className="flex items-center gap-2">
            <IconButton label="Back to map" onClick={onBack} className="-ml-2"><ArrowLeft size={20} /></IconButton>
            <h1 className="text-2xl font-semibold leading-tight">Plan your route</h1>
          </div>

          <div className="mt-2 flex items-center rounded-2xl border" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            <div className="min-w-0 flex-1 p-1">
              <RouteInput
                id="route-start"
                label="From"
                placeholder="Starting point"
                inputRef={startRef}
                value={startValue}
                active={activeField === 'start'}
                clearable={Boolean(start || (activeField === 'start' && query))}
                onFocus={() => {
                  if (activeField !== 'start') {
                    setActiveField('start')
                    setQuery('')
                  }
                }}
                onChange={text => {
                  setActiveField('start')
                  setQuery(text)
                  setPlaceToSave(null)
                  if (start) onStartChange(null)
                }}
                onEnter={() => { if (searchSuggestions[0]) choosePlace(searchSuggestions[0]) }}
                onClear={() => clearField('start')}
              />
              <div className="ml-14 border-t" style={{ borderColor: 'var(--border)' }} />
              <RouteInput
                id="route-end"
                label="To"
                placeholder="Destination"
                inputRef={endRef}
                value={endValue}
                active={activeField === 'end'}
                clearable={Boolean(end || (activeField === 'end' && query))}
                onFocus={() => {
                  if (activeField !== 'end') {
                    setActiveField('end')
                    setQuery('')
                  }
                }}
                onChange={text => {
                  setActiveField('end')
                  setQuery(text)
                  setPlaceToSave(null)
                  if (end) onEndChange(null)
                }}
                onEnter={() => { if (searchSuggestions[0]) choosePlace(searchSuggestions[0]) }}
                onClear={() => clearField('end')}
              />
            </div>
            <IconButton label="Swap start and destination" onClick={swap} className="mr-1"><ArrowDownUp size={19} /></IconButton>
          </div>
        </header>

        <div className="slim-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6 md:px-0">
          {placeToSave && !savedSelected && (
            <button type="button" onClick={() => onSavePlace(placeToSave)} className="mb-2 flex min-h-[56px] w-full cursor-pointer items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold" style={{ background: 'var(--accent-soft)' }}>
              <Bookmark size={18} className="shrink-0" style={{ color: 'var(--accent-ink)' }} />
              <span className="min-w-0 truncate">Save {title(placeToSave)} to your places</span>
            </button>
          )}
          <div aria-label="Location suggestions" aria-live="polite">
            {searching ? (
              <>
                {isCurrentLocationQuery && <CurrentLocationSuggestion loading={gpsLoading} status={gpsStatus} onClick={() => void fillCurrentLocation()} />}
                {searchLoading && <div className="flex items-center gap-2 px-4 py-4 text-sm" style={{ color: 'var(--text-3)' }}><LoaderCircle size={17} className="animate-spin" />Searching places…</div>}
                {searchFailed && <p role="alert" className="px-4 py-3 text-sm" style={{ color: 'var(--ink-critical)' }}>Search is unavailable. Check your connection and try again.</p>}
                {searchSuggestions.map((place, index) => {
                  const saved = savedPlaces.some(item => samePlace(item, place))
                  const visited = history.find(item => samePlace(item.place, place))
                  const meta = saved ? 'Saved' : visited?.visits ? 'Visited' : categoryLabel(place.category)
                  return <PlaceRow key={`match-${place.lat}-${place.lon}-${index}`} place={place} icon={locationIcon(place)} meta={meta} highlight={query.trim()} onClick={() => choosePlace(place)} />
                })}
                {searchText.length > 1 && !searchLoading && !searchFailed && searchSuggestions.length === 0 && !isCurrentLocationQuery && <p className="px-4 py-5 text-sm" style={{ color: 'var(--text-3)' }}>No places found. Try a landmark, business, station or full address.</p>}
              </>
            ) : (
              <>
                <CurrentLocationSuggestion loading={gpsLoading} status={gpsStatus} onClick={() => void fillCurrentLocation()} />
                <button type="button" onClick={() => onPickOnMap(activeField)} className="route-planner-row flex min-h-[56px] w-full cursor-pointer items-center gap-3 rounded-xl px-1 text-left hover:bg-[var(--bg-2)]">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full" style={{ background: 'var(--accent-soft)', color: 'var(--accent-ink)' }}><MapPin size={18} /></span>
                  <span className="text-sm font-semibold">Choose on the map</span>
                </button>
                {gpsFailed && <p role="alert" className="px-4 pb-3 text-sm" style={{ color: 'var(--ink-critical)' }}>{gpsError || 'Could not get your location. Allow location access in your browser, or search instead.'}</p>}

                {savedPlaces.length > 0 && <SuggestionGroup title="Saved places">
                  {savedPlaces.map((place, index) => <PlaceRow key={`saved-${place.lat}-${place.lon}-${index}`} place={place} primary={place.label} icon={savedIcon(place)} meta="Saved" onClick={() => choosePlace(place)} />)}
                </SuggestionGroup>}

                {recentPlaces.length > 0 && <SuggestionGroup title="Recent locations">
                  {recentPlaces.map(entry => <PlaceRow key={`recent-${entry.place.lat}-${entry.place.lon}`} place={entry.place} icon={<Clock3 size={18} />} meta={entry.visits > 0 ? 'Visited' : 'Searched'} onClick={() => choosePlace(entry.place)} />)}
                </SuggestionGroup>}

                {frequentPlaces.length > 0 && <SuggestionGroup title="Frequently visited">
                  {frequentPlaces.map(entry => <PlaceRow key={`frequent-${entry.place.lat}-${entry.place.lon}`} place={entry.place} icon={<TrendingUp size={18} />} meta={`Visited ${entry.visits} times`} onClick={() => choosePlace(entry.place)} />)}
                </SuggestionGroup>}
              </>
            )}
          </div>
        </div>

        <footer className="shrink-0 border-t px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-3 sm:px-6 md:px-0" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          {routeError && <p role="alert" className="mb-2 text-sm font-medium" style={{ color: 'var(--ink-critical)' }}>{routeError}</p>}
          {sameEndpoint && <p role="alert" className="mb-2 text-sm font-medium" style={{ color: 'var(--ink-critical)' }}>Choose two different places.</p>}
          {!hasBoth && <p className="mb-2 text-sm" style={{ color: 'var(--text-3)' }}>{start ? 'Add a destination to continue.' : 'Add a starting point to continue.'}</p>}
          <Button className="min-h-[56px] w-full text-base" onClick={() => void findRoutes()} disabled={!hasBoth || sameEndpoint || loading}>
            {loading ? <><LoaderCircle size={19} className="animate-spin" /> Checking the route…</> : <><Route size={20} /> Check this route</>}
          </Button>
        </footer>
      </div>
    </div>
  )
}

function SuggestionGroup({ title, children }: { title: string; children: ReactNode }) {
  return <section className="mt-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
    <h2 className="px-1 pb-1 text-sm font-semibold" style={{ color: 'var(--text-3)' }}>{title}</h2>
    <div>{children}</div>
  </section>
}

function CurrentLocationSuggestion({ loading, status, onClick }: { loading: boolean; status: string; onClick: () => void }) {
  const statusText = loading
    ? 'Getting your current location...'
    : status === 'available'
      ? 'GPS is ready'
      : status === 'denied'
        ? 'Location access is blocked in this browser'
        : status === 'timeout'
          ? 'GPS timed out. Tap to try again'
          : status === 'unavailable'
            ? 'GPS is unavailable right now'
            : status === 'unsupported'
              ? 'GPS unavailable on this device'
              : 'Uses your phone’s GPS'
  return <button type="button" onClick={onClick} disabled={loading} className="route-planner-row flex w-full cursor-pointer items-center gap-3 min-h-[56px] rounded-xl px-1 text-left hover:bg-[var(--bg-2)] disabled:opacity-70">
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full" style={{ background: 'var(--accent-soft)', color: 'var(--accent-ink)' }}>{loading ? <LoaderCircle size={18} className="animate-spin" /> : <Crosshair size={18} />}</span>
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-semibold">Use current location</span>
      <span className="block truncate text-xs" style={{ color: 'var(--text-3)' }}>{statusText}</span>
    </span>
  </button>
}

function PlaceRow({ place, primary, icon, meta, highlight, onClick }: { place: Place; primary?: string; icon: ReactNode; meta?: string; highlight?: string; onClick: () => void }) {
  // Home and Work keep their own icon even when they sit in a pictured area.
  const photo = primary && primary !== place.name ? null : areaPhoto(place.name)
  return (
    <button type="button" onClick={onClick} className="route-planner-row flex w-full cursor-pointer items-center gap-3 min-h-[56px] rounded-xl px-1 text-left hover:bg-[var(--bg-2)]">
      {photo
        ? <img src={photo} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
        : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full" style={{ background: 'var(--bg-2)', color: 'var(--text-3)' }}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold"><HighlightedText text={primary || title(place)} query={highlight ?? ''} /></span>
        <span className="block truncate text-xs" style={{ color: 'var(--text-3)' }}>{place.formattedAddress || place.sublabel || place.label}</span>
      </span>
      {meta && <span className="max-w-[7rem] shrink-0 truncate text-xs" style={{ color: 'var(--text-4)' }}>{meta}</span>}
    </button>
  )
}

function matchesPlace(place: Place, query: string): boolean {
  return [place.name, place.label, place.formattedAddress, place.sublabel, place.category]
    .some(value => value?.toLocaleLowerCase().includes(query))
}

function categoryLabel(category?: string): string {
  if (!category) return ''
  const words = category.replace(/[_/]/g, ' ').split(/\s+/).filter(word => !['amenity', 'shop', 'tourism', 'building', 'office', 'railway', 'place', 'highway', 'house', 'yes'].includes(word.toLowerCase()))
  const label = words.slice(-2).join(' ')
  return label ? label.replace(/\b\w/g, char => char.toUpperCase()) : ''
}

function locationIcon(place: Place): ReactNode {
  const value = `${place.category ?? ''} ${place.name} ${place.label}`.toLowerCase()
  if (/hospital|clinic|health/.test(value)) return <Hospital size={18} />
  if (/college|university|school|campus/.test(value)) return <GraduationCap size={18} />
  if (/station|railway|metro/.test(value)) return <TrainFront size={18} />
  if (/business|office|building|mall|market/.test(value)) return <Building2 size={18} />
  if (/home/.test(value)) return <House size={18} />
  if (/work|office/.test(value)) return <BriefcaseBusiness size={18} />
  if (/saved/.test(value)) return <Bookmark size={18} />
  return <MapPin size={18} />
}

function savedIcon(place: Place): ReactNode {
  const value = `${place.label} ${place.name ?? ''}`.toLowerCase()
  if (/\bhome\b/.test(value)) return <House size={18} />
  if (/\bwork\b|office/.test(value)) return <BriefcaseBusiness size={18} />
  return <Bookmark size={18} />
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const index = query ? text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1
  if (index < 0) return <>{text}</>
  const end = index + query.length
  return <>{text.slice(0, index)}<mark className="rounded bg-[var(--accent-soft)] text-inherit">{text.slice(index, end)}</mark>{text.slice(end)}</>
}

function RouteInput({ id, label, placeholder, inputRef, value, active, clearable, onFocus, onChange, onEnter, onClear }: {
  id: string
  label: string
  placeholder: string
  inputRef: RefObject<HTMLInputElement | null>
  value: string
  active: boolean
  clearable: boolean
  onFocus: () => void
  onChange: (text: string) => void
  onEnter: () => void
  onClear: () => void
}) {
  return (
    <div className="flex items-center rounded-xl" style={{ background: active ? 'var(--accent-soft)' : 'transparent' }}>
      <label htmlFor={id} className="w-14 shrink-0 cursor-text pl-3 text-sm" style={{ color: 'var(--text-3)' }}>{label}</label>
      <input
        id={id}
        ref={inputRef}
        value={value}
        onFocus={onFocus}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') onEnter() }}
        placeholder={placeholder}
        autoComplete="off"
        className="min-h-[48px] min-w-0 flex-1 rounded-lg bg-transparent text-base font-semibold placeholder:font-normal placeholder:text-[var(--text-4)]"
        style={{ outline: 'none' }}
      />
      {clearable && <IconButton label={`Clear ${label === 'From' ? 'starting point' : 'destination'}`} onClick={onClear}><X size={18} /></IconButton>}
    </div>
  )
}
