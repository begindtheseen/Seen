// GET /api/jobs?action=layoffs — every recent layoff notice from the state lists, the same answer for every visitor.
// The CDN holds it for six hours and serves the old copy while it is read again, so the states see a few requests a
// day and no visitor waits on them (Florida's list alone takes about 15 s). No database.
import { LAYOFF_SOURCES, readState } from './layoffSources.js'
import { recentNotices } from '../jobs/layoffNotices.js'
import { geocodePlace } from '../geo/usPlaces.js'
import { pacificDate } from '../time/pacific.js'

const HOUR = 3600
const FULL = `public, s-maxage=${6 * HOUR}, stale-while-revalidate=${24 * HOUR}`
const PARTIAL = `public, s-maxage=600, stale-while-revalidate=${HOUR}`

const lastGood = new Map() // state → rows, so one state failing does not empty its part on this instance

/** { status, cache, body }: a state that could not be read is named in `unread`, never passed off as "no notices". */
export async function layoffAnswer({ fetchImpl = fetch, today = pacificDate() } = {}) {
  const unread = []
  const reads = await Promise.all(LAYOFF_SOURCES.map(async (s) => {
    try {
      const rows = recentNotices(await readState(s.state, today, fetchImpl), today).map((n) => {
        const at = n.city ? geocodePlace(`${n.city}, ${n.state}`) : null
        const placed = at && !at.stateOnly && at.state === n.state
        return { ...n, lat: placed ? at.lat : null, lng: placed ? at.lng : null }
      })
      lastGood.set(s.state, rows)
      return rows
    } catch (e) {
      console.error(`[layoffs] ${s.name} not read:`, e instanceof Error ? e.message : e)
      unread.push(s.state)
      return lastGood.get(s.state) || []
    }
  }))
  unread.sort()
  const states = LAYOFF_SOURCES.map((s) => ({ state: s.state, name: s.name, agency: s.agency, page: s.page }))
  if (unread.length === LAYOFF_SOURCES.length) return { status: 503, cache: 'no-store', body: { ok: false, notices: [], states, unread } }
  return { status: 200, cache: unread.length ? PARTIAL : FULL, body: { ok: true, notices: recentNotices(reads.flat(), today), states, unread } }
}
