import type { RouteHazard } from './geo.ts'
import { spokenDistance } from './navigation.ts'
import { warningAdvice, warningKind, warningLabel, type WarningKind } from './warnings.ts'

/** Danger spots this close together are mentioned in one go. */
const CLUSTER_M = 500

const HINDI: Record<WarningKind, [what: string, advice: string]> = {
  accident_prone: ['दुर्घटना वाला इलाका', 'धीरे चलाइए और सड़क पार करते लोगों का ध्यान रखिए।'],
  accident: ['दुर्घटना की रिपोर्ट', 'धीरे चलाइए, आगे गाड़ियाँ रुकी हो सकती हैं।'],
  pothole: ['गड्ढा', 'पहले से धीरे हो जाइए, अचानक मत मोड़िए।'],
  poor_road: ['खराब सड़क', 'धीरे चलाइए और स्टीयरिंग दोनों हाथों से पकड़िए।'],
  construction: ['सड़क का काम', 'रास्ता संकरा हो सकता है, धीरे चलाइए।'],
  congestion: ['भारी ट्रैफ़िक', 'आगे वाली गाड़ी से दूरी रखिए।'],
  road_blockage: ['बंद रास्ता', 'रुकने के लिए तैयार रहिए।'],
  sharp_turn: ['तीखा मोड़', 'मोड़ से पहले ही ब्रेक लगाइए।'],
  signal_failure: ['बंद ट्रैफ़िक सिग्नल', 'चौराहे पर संभलकर जाइए।'],
  dangerous_intersection: ['खतरनाक चौराहा', 'धीरे चलाइए और दोनों तरफ़ देखिए।'],
  low_visibility: ['कम दिखाई देने वाला इलाका', 'लो बीम जलाइए और दूरी रखिए।'],
  poor_lighting: ['कम रोशनी वाला इलाका', 'धीरे चलाइए और लोगों का ध्यान रखिए।'],
  flooding: ['पानी भरा रास्ता', 'गहरे पानी में गाड़ी मत ले जाइए।'],
  other: ['खतरा', 'धीरे चलाइए और सावधान रहिए।'],
}

/** Minor records stay a sign on the map; warning about everything would teach drivers to ignore it. */
export const worthSaying = (hazard: RouteHazard) => hazard.severity !== 'low'

/** Whether other drivers agree with a report. Never presented as official. */
function standing(hazard: RouteHazard, hindi: boolean): string {
  if (hazard.source !== 'user') return ''
  const n = hazard.confirmations ?? 0
  if (hazard.status === 'corroborated') {
    return hindi ? ` ${n} और ड्राइवर ने इसकी पुष्टि की है।` : ` ${n} other ${n === 1 ? 'driver' : 'drivers'} confirmed it.`
  }
  if (hazard.status === 'disputed') return hindi ? ' कुछ ड्राइवर इससे सहमत नहीं हैं।' : ' Some drivers disagree.'
  return hindi ? ' इसकी पुष्टि अभी नहीं हुई है।' : ' It is not confirmed yet.'
}

/** What to say on the way to a danger spot, and up to where on the route it covers. */
export function dangerWarning(next: RouteHazard, hazards: RouteHazard[], drivenM: number, hindi: boolean): { text: string; until: number } {
  const cluster = hazards.filter(h => worthSaying(h) && h.along_m >= next.along_m && h.along_m - next.along_m <= CLUSTER_M)
  const until = Math.max(next.along_m, ...cluster.map(h => h.along_m))
  const more = cluster.length - 1
  const left = Math.max(50, Math.round((next.along_m - drivenM) / 50) * 50)
  const reported = next.source === 'user'
  if (hindi) {
    const [what, advice] = HINDI[warningKind(next)] ?? HINDI.other
    const far = left >= 1000 ? `${Math.round(left / 100) / 10} किलोमीटर` : `${left} मीटर`
    return { until, text: `सावधान। ${far} आगे ${what} है${reported ? ', यह ड्राइवरों की रिपोर्ट है' : ''}।${standing(next, true)} ${advice}${more ? ' उसके तुरंत बाद भी ऐसी जगह है।' : ''}` }
  }
  const what = warningLabel(next).toLowerCase()
  return {
    until,
    text: `Careful, ${reported ? 'drivers reported ' : ''}${what} in ${spokenDistance(left)}.${standing(next, false)} ${warningAdvice(next)}` +
      (more ? ` There ${more === 1 ? 'is another one' : `are ${more} more`} right after it.` : ''),
  }
}

/** Said on entering a stretch of the route that scores badly. */
export function riskyRoad(name: string | null, hindi: boolean): string {
  if (hindi) return 'सावधान। अब आप ज़्यादा जोखिम वाली सड़क पर हैं। धीरे चलाइए और ध्यान रखिए।'
  return `Careful, ${name ? `this part of ${name}` : 'this stretch'} is high risk. Take it slow and keep your distance.`
}
