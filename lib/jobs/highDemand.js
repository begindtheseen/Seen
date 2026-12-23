// "High demand": the employer has at least DEMAND_MIN different roles open on Seen in the listing's state. The counts
// come from public.employer_hiring (migration 20261223120000); lib/server/highDemand.js reads them and stamps each
// served listing with `demand: { roles, state }`. It says what is open, never that anyone is likelier to be hired.
import { STATE_NAMES } from '../geo/placeFormat.js'

export const DEMAND_MIN = 20

const CODE = new Map(Object.entries(STATE_NAMES).flatMap(([code, name]) => [[code, code], [name, code]]))
// The same expression as refresh_employer_hiring(): what follows the first comma that a state could be.
const PLACE_RE = /,\s*([A-Z][A-Z]|[A-Z][a-z]+(?: (?:of )?[A-Z][a-z]+)?)(?:\s+\d{5}(?:-\d{4})?)?\s*(?:[,;|/(]|$)/

/** The state a listing's location names after a comma ("Austin, TX", "Austin, Texas, United States"), or null. */
export function stateOf(location) {
  const m = String(location || '').match(PLACE_RE)
  return (m && CODE.get(m[1])) || null
}

export const demandKey = (company, state) => `${String(company || '').trim().toLowerCase()}|${state}`

/** "79 different roles open in Arizona" */
export const demandText = (d) => `${d.roles.toLocaleString('en-US')} different roles open in ${STATE_NAMES[d.state] || d.state}`
