// Which employers have many roles open in a state, held per instance. The table is small (about a thousand rows) and is
// rebuilt four times a day by api/cron-hiring-events.js, so a search never counts listings. Everything here fails
// quiet: with no table, or a failed read, listings carry no `demand` and the filter is not offered.
import { DEMAND_MIN, demandKey, stateOf } from '../jobs/highDemand.js'

const FRESH_MS = 30 * 60_000
const RETRY_MS = 10 * 60_000
const PAGE = 1000
const MAX_PAGES = 5

let map = null
let nextReadAt = 0
let reading = null

async function read(url, headers, fetchImpl) {
  const out = new Map()
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await fetchImpl(`${url}/rest/v1/employer_hiring?select=company,state,roles&roles=gte.${DEMAND_MIN}&order=company.asc,state.asc&limit=${PAGE}&offset=${page * PAGE}`, { headers, signal: AbortSignal.timeout(4000) })
    if (!r.ok) throw new Error(`employer_hiring ${r.status}`)
    const rows = await r.json()
    if (!Array.isArray(rows)) throw new Error('employer_hiring: not a list')
    for (const x of rows) out.set(demandKey(x.company, x.state), { roles: x.roles, state: x.state })
    if (rows.length < PAGE) break
  }
  return out.size ? out : null
}

/** Resolves once the counts are loaded (or known to be missing). An old copy is served while it is read again. */
export function loadDemand(url, headers, fetchImpl = fetch) {
  if (!url || Date.now() < nextReadAt) return Promise.resolve()
  reading ||= read(url, headers, fetchImpl)
    .then((m) => { map = m; nextReadAt = Date.now() + (m ? FRESH_MS : RETRY_MS) })
    .catch(() => { nextReadAt = Date.now() + RETRY_MS })
    .finally(() => { reading = null })
  return map ? Promise.resolve() : reading
}

export const demandReady = () => !!map

/** { roles, state } when the listing's employer is hiring a lot in its state, else null. `row` holds the stored name. */
export function demandOf(row) {
  if (!map) return null
  const state = stateOf(row?.location)
  return (state && map.get(demandKey(row.company, state))) || null
}

/** For the tests. */
export function resetDemand() { map = null; nextReadAt = 0; reading = null }
