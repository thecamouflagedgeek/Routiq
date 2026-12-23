import { memories } from '../services/memoryStore'
import type { Target } from '../services/audio/assistSession'
import { closest, sound } from './soundsLike'

/** A place the driver saved, by name; "unset" for a home or work they never set. */
export function savedPlace(name: string): Target | 'unset' | null {
  const wanted = name.toLowerCase().replace(/[.,!?]/g, '').replace(/^(the|my) /, '').replace(/ (please|now)$/, '').trim()
  const { places } = memories()
  const isHome = wanted === 'home' || wanted === 'work'
  let found = places.find(p => isHome ? p.category === wanted : p.name.toLowerCase() === wanted)
  if (!found && !isHome) {
    // A name can be misheard. The driver is asked before the route changes, so a near match is safe.
    const near = closest(wanted, places.map(p => p.name.toLowerCase()))
    const alike = places.filter(p => sound(wanted).length >= 3 && sound(p.name) === sound(wanted))
    found = near ? places.find(p => p.name.toLowerCase() === near) : alike.length === 1 ? alike[0] : undefined
  }
  if (found) return { name: found.name, lat: found.lat, lon: found.lon }
  return wanted === 'home' || wanted === 'work' ? 'unset' : null
}
