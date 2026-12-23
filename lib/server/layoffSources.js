// Layoff (WARN) notices, server side: the state lists Seen reads (lib/server/layoffRead.js), and one parser per list.
//
// Each source was checked on 2026-12-23 with Seen's own User-Agent: it answers a plain request, robots.txt allows the
// path (or there is no robots.txt), and it held notices from that month. There is no national list: a notice goes to
// the state and the local government (29 U.S.C. 2102(a)), and each state decides what to publish. A state is added
// here only once its list passes the same three checks. California is not here: its site refuses Seen's server requests
// (403 to Node with Seen's User-Agent), so California has no labels. Do not work around that block.
//
// Only the employer, place, dates, job count and industry are kept. Street addresses and contact people are not.
import { openZip } from './archiveGuard.js'
import { decodeEntities, plainText, USER_AGENT } from '../jobs/externalEvents.js'
import { plausibleStart } from '../jobs/layoffNotices.js'

const TIMEOUT_MS = 25_000

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const pad = (n) => String(n).padStart(2, '0')

/** "12/01/2026", "12-21-26" (the first date in the text) → "2026-12-01"; null when there is none or it is not a day. */
export function usDate(text) {
  const m = String(text ?? '').match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/)
  if (!m) return null
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])
  const [mo, d] = [Number(m[1]), Number(m[2])]
  const at = new Date(Date.UTC(y, mo - 1, d))
  return at.getUTCMonth() === mo - 1 && at.getUTCDate() === d ? `${y}-${pad(mo)}-${pad(d)}` : null
}

/** An Excel day serial → ISO day. */
export function excelDate(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 20_000 && n < 80_000 ? new Date(Math.round((n - 25_569) * 86_400_000)).toISOString().slice(0, 10) : null
}

const count = (v) => {
  const m = String(v ?? '').replace(/,/g, '').match(/\d+/)
  return m && Number(m[0]) > 0 ? Number(m[0]) : null
}
const titleCase = (s) => squash(s).toLowerCase().replace(/(^|[\s.'-])([a-z])/g, (_, a, b) => a + b.toUpperCase())

/** One notice, or null when the two facts every row needs (who, when) are missing. */
function notice(state, r) {
  const company = squash(r.company)
  if (!company || !r.notice) return null
  const city = squash(r.city) || null
  const jobs = count(r.jobs)
  return {
    id: [state, company.toLowerCase(), (city || '').toLowerCase(), r.notice, r.start || '', jobs ?? ''].join('|'),
    state, company, city, area: squash(r.area) || null, jobs, notice: r.notice,
    start: plausibleStart(r.notice, r.start), industry: squash(r.industry) || null,
    closing: !!r.closing, temporary: !!r.temporary,
  }
}
const kept = (rows) => rows.filter(Boolean)

/** Texas Workforce Commission, data.texas.gov JSON. */
export function parseTexas(json) {
  if (!Array.isArray(json)) throw new Error('Texas: not a list')
  const day = (s) => (/^\d{4}-\d{2}-\d{2}/.test(s || '') ? s.slice(0, 10) : null)
  return kept(json.map((r) => notice('TX', {
    company: r.job_site_name, city: r.city_name, area: r.county_name && `${squash(r.county_name)} County`,
    jobs: r.total_layoff_number, notice: day(r.notice_date), start: day(r.layoff_date),
  })))
}

/** The cells of one worksheet as rows of { A: value, B: value … }. */
function sheetRows(sheetXml, strings) {
  return [...sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => {
    const out = {}
    for (const [, attrs, body] of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const col = (attrs.match(/\br="([A-Z]+)\d+"/) || [])[1]
      if (!col || !body) continue
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1]
      if (/\bt="s"/.test(attrs)) out[col] = strings[Number(v)]
      else if (/\bt="inlineStr"/.test(attrs)) out[col] = richText(body)
      else out[col] = decodeEntities(v ?? '')
    }
    return out
  })
}
const richText = (xml) => decodeEntities([...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''))

/** The rows of a workbook's first sheet that has every heading in `columns` ({ key: RegExp }), keyed by `columns`. */
export function readSheet(xlsx, columns) {
  const zip = openZip(xlsx)
  const part = (name) => zip.read(name)?.toString('utf8') ?? ''
  const strings = [...part('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => richText(m[1]))
  for (const name of zip.names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))) {
    const rows = sheetRows(part(name), strings)
    for (const [i, head] of rows.entries()) {
      const cols = Object.entries(columns).map(([key, re]) => [key, Object.keys(head).find((c) => re.test(squash(head[c])))])
      if (cols.every(([, c]) => c)) return rows.slice(i + 1).map((r) => Object.fromEntries(cols.map(([key, c]) => [key, r[c]])))
    }
  }
  throw new Error('workbook: headings not found')
}

/** Illinois DCEO, one monthly workbook. */
export function parseIllinois(xlsx) {
  const rows = readSheet(xlsx, {
    company: /^company name/i, place: /^city, state/i, event: /^type of event/i, notice: /^warn received date/i,
    start: /^first layoff date/i, jobs: /^workers affected/i, type: /^type of layoff/i, county: /^county/i, industry: /^type of company/i,
  })
  return kept(rows.map((r) => notice('IL', {
    company: r.company, city: (squash(r.place).match(/^(.+?),?\s+IL\b/i) || [])[1], area: r.county && `${squash(r.county)} County`,
    jobs: r.jobs, notice: excelDate(r.notice), start: excelDate(r.start), industry: r.industry,
    closing: /clos/i.test(r.event), temporary: /temporary/i.test(r.type),
  })))
}

/** The workbooks linked from the Illinois archive page, newest first. */
export function illinoisBooks(html, page = IL_LIST) {
  return [...String(html).matchAll(/href="[^"]*?SourceUrl=([^"]+?\.xlsx)"/gi)]
    .map((m) => new URL(decodeEntities(m[1]), page))
    .filter((u) => u.hostname === new URL(page).hostname)
    .map((u) => u.href)
}

const tableRows = (html) => [...String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
  .map(([, tr]) => [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]))

/** FloridaCommerce REACT list: company, "CITY, FL, ZIP", notified, layoff dates, jobs, industry. */
export function parseFlorida(html) {
  return kept(tableRows(html).filter((t) => t.length >= 5).map((t) => {
    const city = (plainText(t[0].split(/<\/?br\s*\/?>/i).pop()).match(/^(.+?),\s*FL\b/i) || [])[1] || ''
    return notice('FL', {
      company: plainText((t[0].match(/<b>([\s\S]*?)<\/b>/i) || [])[1] || ''),
      city: /multiple|various|statewide|remote|\d/i.test(city) ? '' : titleCase(city),
      notice: usDate(plainText(t[1])), start: usDate(plainText(t[2])), jobs: plainText(t[3]), industry: plainText(t[4]),
    })
  }))
}

/** "20 Hollins Street, Suite 202 Baltimore, MD 21201": no mark separates street and city, so only the local area is
 *  read. It is a county, except Baltimore City. */
export function parseMaryland(html) {
  return kept(tableRows(html).filter((t) => t.length >= 8).map((t) => {
    const c = t.map(plainText)
    return notice('MD', {
      company: c[2], city: /^baltimore city$/i.test(c[4]) ? 'Baltimore' : '', area: c[4], notice: usDate(c[0]), start: usDate(c[6]), jobs: c[5],
      closing: /clos/i.test(c[7]), temporary: /temporary/i.test(c[7]),
    })
  }))
}

/** Indiana DWD: company, city, workers, notice date, first date, NAICS, industry, LO (layoff) or CL (closing). */
export function parseIndiana(html) {
  return kept(tableRows(html).filter((t) => t.length >= 8).map((t) => {
    const c = t.map(plainText)
    return notice('IN', {
      company: c[0], city: /[,;/&]|\band\b|multiple|various|statewide|remote|\d/i.test(c[1]) ? '' : c[1], area: c[1],
      jobs: c[2], notice: usDate(c[3]), start: usDate(c[4]), industry: c[6], closing: /\bCL\b/.test(c[7]),
    })
  }))
}

async function get(fetchImpl, url, read) {
  const r = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT }, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`)
  return r[read]()
}

const FL_LIST = 'https://reactwarn.floridajobs.org/WarnList/Records'
const MD_LIST = 'https://labor.maryland.gov/employment/warn.shtml'
const IL_LIST = 'https://www.illinoisworknet.com/LayoffRecovery/Pages/ArchivedWARNReports.aspx'
const IN_LIST = 'https://www.in.gov/dwd/warn-notices/current-warn-notices/'

/** `page`: the official page a reader can check. `read(fetch, today)` answers every row the list holds. */
export const LAYOFF_SOURCES = Object.freeze([
  {
    state: 'FL', name: 'Florida', agency: 'FloridaCommerce', page: FL_LIST,
    // 100 rows a page, newest first; early in the year the window reaches into last year's list.
    read: async (f, today) => {
      const year = Number(today.slice(0, 4))
      const urls = [`${FL_LIST}?year=${year}`, today.slice(5) < '04-15' ? `${FL_LIST}?year=${year - 1}` : `${FL_LIST}?year=${year}&page=2`]
      return (await Promise.all(urls.map((u) => get(f, u, 'text')))).flatMap(parseFlorida)
    },
  },
  {
    state: 'IL', name: 'Illinois', agency: 'Illinois DCEO', page: IL_LIST,
    // One workbook a month, posted after the month ends: four cover the window.
    read: async (f) => {
      const books = illinoisBooks(await get(f, IL_LIST, 'text')).slice(0, 4)
      return (await Promise.all(books.map((u) => get(f, u, 'arrayBuffer')))).flatMap((b) => parseIllinois(Buffer.from(b)))
    },
  },
  {
    state: 'IN', name: 'Indiana', agency: 'Indiana DWD', page: IN_LIST,
    read: async (f) => parseIndiana(await get(f, IN_LIST, 'text')),
  },
  {
    state: 'MD', name: 'Maryland', agency: 'Maryland Department of Labor', page: MD_LIST,
    read: async (f) => parseMaryland(await get(f, MD_LIST, 'text')),
  },
  {
    state: 'TX', name: 'Texas', agency: 'Texas Workforce Commission', page: 'https://www.twc.texas.gov/data-reports/warn-notice',
    read: async (f) => parseTexas(await get(f, 'https://data.texas.gov/resource/8w53-c4f6.json?$limit=500&$order=notice_date%20DESC', 'json')),
  },
])

/**
 * Every row of one state's list. Throws when the list cannot be read or no longer holds any row a parser
 * understands, so the caller never caches a changed page as "no layoffs".
 */
export async function readState(state, today, fetchImpl = fetch) {
  const source = LAYOFF_SOURCES.find((s) => s.state === state)
  if (!source) throw new Error(`no layoff source for ${state}`)
  const rows = await source.read(fetchImpl, today)
  if (!rows.length) throw new Error(`${source.name}: no rows read`)
  return rows
}
