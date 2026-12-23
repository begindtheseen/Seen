// Layoff (WARN) notices: the pure rules shared by the /layoffs page, its client list and the tests.
// Sources and parsers live in lib/server/layoffSources.js; nothing here may import server code.
//
// What a notice supports, and what it does not:
//   - it says an employer TOLD THE STATE it plans layoffs. Plans change, so copy says "filed" and "planned";
//   - it says nothing about who is hiring. The page links to open listings nearby and never calls an employer a
//     likely hirer because another one is cutting jobs.
import { searchPath } from './searchUrl.js'

/** How far back the list reaches. */
export const WINDOW_DAYS = 90
/** A first-layoff date this far before the notice is a typing slip in the filing (a wrong year), not a date. */
const MAX_LATE_DAYS = 60
const MAX_AHEAD_DAYS = 730

/**
 * @typedef {{ id: string, state: string, company: string, city: string|null, area: string|null, jobs: number|null,
 *   notice: string, start: string|null, industry: string|null, closing: boolean, temporary: boolean }} Notice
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

/** How many of the dated notices gave at least 60 days. Null under 20 dated notices: too few to state a share. */
export function fullNoticeShare(rows) {
  const dated = rows.filter((n) => n.start)
  if (dated.length < 20) return null
  const full = dated.filter((n) => daysBetween(n.notice, n.start) >= 60).length
  return { full, dated: dated.length, pct: Math.round((full / dated.length) * 100) }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function dayLabel(day) {
  const [y, m, d] = day.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}, ${y}`
}

/** Where the notice is, in the one place format the job search reads; the whole state when no city was filed. */
export const placeOf = (n, stateName) => (n.city ? `${n.city}, ${n.state}` : stateName)

export const listingsHref = (n, stateName, title = '') => searchPath({ q: title, loc: placeOf(n, stateName) })

/** Does a notice match what was typed (company, city, county or industry)? */
export function matchesText(n, text) {
  const words = String(text || '').toLowerCase().split(/[\s,]+/).filter(Boolean)
  const hay = [n.company, n.city, n.area, n.industry].filter(Boolean).join(' ').toLowerCase()
  return words.every((w) => hay.includes(w))
}

/**
 * A first message the job seeker finishes and sends. It states only what the notice says; what the person
 * can do is left in brackets, so nothing about them is made up.
 * @param {Notice} n
 * @param {{ affected: boolean, title?: string, stateName: string }} who
 */
export function draftMessage(n, { affected, title = '', stateName }) {
  const job = title.trim() || '[your job title]'
  const place = placeOf(n, stateName)
  const proof = '[One line on work you have done that fits this employer.]'
  if (affected) {
    const when = n.start ? `, with layoffs planned from ${dayLabel(n.start)}` : ''
    return `Hi,\n\nI work at ${n.company} in ${place}. My job: ${job}. The company has filed a layoff notice with the state${when}, so I am looking for my next role.\n\n${proof}\n\nAre you hiring for this kind of work? I can start [date].\n\n[Your name]`
  }
  const count = n.jobs ? ` covering ${n.jobs.toLocaleString('en-US')} ${n.jobs === 1 ? 'job' : 'jobs'}` : ''
  return `Hi,\n\nI am looking for work ${n.city ? 'near' : 'in'} ${place}. My job: ${job}. I saw that ${n.company} filed a layoff notice${count}. If that brings more work your way, I would like to help.\n\n${proof}\n\nCould we talk this week?\n\n[Your name]`
}
