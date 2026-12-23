// Layoff (WARN) notices: the pure rules behind the "Layoff notice" label on listings, company pages and tracked
// applications, and the line above a search's results. Sources and parsers live in lib/server/layoffSources.js; this
// file is also in the browser bundle, so nothing here may import server code.
//
// A notice says one thing: an employer TOLD THE STATE it plans layoffs at one site. Plans change, so copy says "filed"
// and "planned". It says nothing about who is hiring: that comes only from open listings (lib/jobs/highDemand.js), and
// no copy may say another employer is likelier to hire because of a notice.
import { searchPath } from './searchUrl.js'
import { distanceMiles } from '../geo/distance.js'

/** How far back the list reaches. */
export const WINDOW_DAYS = 90
/** A first-layoff date this far before the notice is a typing slip in the filing (a wrong year), not a date. */
const MAX_LATE_DAYS = 60
const MAX_AHEAD_DAYS = 730

/**
 * @typedef {{ id: string, state: string, company: string, city: string|null, area: string|null, jobs: number|null,
 *   notice: string, start: string|null, industry: string|null, closing: boolean, temporary: boolean,
 *   lat?: number|null, lng?: number|null }} Notice
 */

const dayNumber = (day) => Date.parse(`${day}T00:00:00Z`) / 86_400_000
export const daysBetween = (from, to) => Math.round(dayNumber(to) - dayNumber(from))

/** The filed first-layoff date, or null when it cannot be right next to the notice date. */
export function plausibleStart(notice, start) {
  if (!start) return null
  const lead = daysBetween(notice, start)
  return lead >= -MAX_LATE_DAYS && lead <= MAX_AHEAD_DAYS ? start : null
}

/** Notices filed in the window, newest first, each filing once. A notice dated in the future is dropped. */
export function recentNotices(rows, today) {
  const seen = new Set()
  return rows
    .filter((n) => {
      const age = daysBetween(n.notice, today)
      if (!(age >= 0 && age <= WINDOW_DAYS) || seen.has(n.id)) return false
      seen.add(n.id)
      return true
    })
    .sort((a, b) => b.notice.localeCompare(a.notice) || (b.jobs ?? 0) - (a.jobs ?? 0) || a.company.localeCompare(b.company))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function dayLabel(day) {
  const [y, m, d] = day.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}, ${y}`
}

const LEGAL = /(?:[\s,]+(?:inc|incorporated|llc|l l c|corp|corporation|ltd|limited|co|company|plc|lp|l p|llp|na|usa))+$/
/** A company name as it is compared: case, punctuation and legal suffixes do not count. */
export function layoffKey(name) {
  return String(name || '').toLowerCase().replace(/['’`“”"]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^the /, '').replace(LEGAL, '').trim()
}

/**
 * The names a filing gives its employer: "Norvax, LLC - GoHealth, LLC" is both, "X LLC d/b/a Y" is both, a site in
 * parentheses is neither. A name is only ever matched whole: "Penske Logistics" is not "Penske".
 */
const filedNames = (company) => String(company || '').replace(/\([^)]*\)/g, ' ')
  .split(/\bd\/?b\/?a\b\.?|\s[-–]\s|\b(?:LLC|Inc|Corp)\b\.?\s*-/i).map((x) => x.trim()).filter((x) => layoffKey(x).length > 2)
export const noticeKeys = (company) => [...new Set(filedNames(company).map(layoffKey))]

/** The employer as a person says it, for a link to its page: "The Container Store, Inc." → "The Container Store". */
export function employerName(company) {
  const first = filedNames(company)[0] || String(company || '')
  return first.replace(/(?:[\s,]+(?:inc|incorporated|llc|corp|corporation|ltd|limited|plc|l\.?p|llp|na|co)\.?)+[\s,.]*$/i, '').trim() || first
}

/** This employer's own notices, newest first. */
export function noticesFor(company, notices) {
  const key = layoffKey(company)
  return key ? notices.filter((n) => noticeKeys(n.company).includes(key)) : []
}

/** One employer once, by its latest notice.
 * @param {Notice[]} notices
 * @returns {Notice[]} */
function onePerEmployer(notices) {
  const seen = new Set()
  return notices.filter((n) => { const k = noticeKeys(n.company)[0] || n.id; if (seen.has(k)) return false; seen.add(k); return true })
}

/**
 * The employers that filed near a searched place (newest first): within `miles` of a point, or anywhere in a state.
 * @param {Notice[]} notices
 * @param {{ lat?: number|null, lng?: number|null, state?: string|null, miles?: number|null }|null} place
 * @returns {Notice[]}
 */
export function noticesNear(notices, place) {
  if (!place) return []
  const near = place.lat != null && place.lng != null && place.miles
    ? notices.filter((n) => n.lat != null && distanceMiles(place, n) <= place.miles)
    : place.state ? notices.filter((n) => n.state === place.state) : []
  return onePerEmployer(near)
}

/** "120 jobs in Hunt Valley, MD, planned from Jan 2, 2027" — what the notice states, in one phrase. */
export function noticeFacts(n) {
  const what = n.closing ? 'a closing' : n.temporary ? 'temporary layoffs' : 'layoffs'
  const jobs = n.jobs ? `${what} covering ${n.jobs.toLocaleString('en-US')} ${n.jobs === 1 ? 'job' : 'jobs'}` : what
  return `${jobs}${n.city ? ` in ${n.city}, ${n.state}` : ''}${n.start ? `, planned from ${dayLabel(n.start)}` : ''}`
}

/** Open listings around the notice's site, from employers with many roles open. */
export const hiringNearHref = (n, stateName) => searchPath({ loc: n.city ? `${n.city}, ${n.state}` : stateName, demand: true })
