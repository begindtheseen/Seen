// Fixtures are rows copied from the live state lists on 2026-12-23, trimmed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createZip } from './zip.js'
import {
  LAYOFF_SOURCES, excelDate, illinoisBooks, parseFlorida, parseIllinois, parseIndiana, parseMaryland, parseTexas, readState, usDate,
} from './layoffSources.js'

test('dates: US text and Excel serials; a date that is not a day is null', () => {
  assert.equal(usDate('12/20/2026 - 01/04/2027'), '2026-12-20')
  assert.equal(usDate('12-21-26'), '2026-12-21')
  assert.equal(usDate('02/31/2026'), null)
  assert.equal(usDate('TBD'), null)
  assert.equal(excelDate('46203'), '2026-06-30')
  assert.equal(excelDate(undefined), null)
})

test('Texas: JSON rows', () => {
  const [n] = parseTexas([{ notice_date: '2026-12-04T00:00:00.000', job_site_name: 'ExpressPoint\nTechnology Services, Inc.', county_name: 'El Paso', total_layoff_number: '27', layoff_date: '2027-02-08T00:00:00.000', city_name: 'El Paso' }])
  assert.deepEqual([n.company, n.city, n.area, n.jobs, n.notice, n.start], ['ExpressPoint Technology Services, Inc.', 'El Paso', 'El Paso County', 27, '2026-12-04', '2027-02-08'])
  assert.throws(() => parseTexas({ error: true }))
})

test('a start date with the wrong year is dropped, the notice kept', () => {
  const [n] = parseTexas([{ notice_date: '2026-12-07T00:00:00.000', job_site_name: 'Miro', total_layoff_number: '41', layoff_date: '2026-02-15T00:00:00.000', city_name: 'Austin' }])
  assert.equal(n.start, null)
})

const flRow = (co, city) => `<tr><td><b>${co}</b> </br>1 Main St, Suite 2</br></br>${city}, FL, 33394</td><td>11-20-26</td><td>01-25-27</br><i> thru </i> </br>07-31-27</td><td>1,080</td><td>Manufacturing</td><td></td></tr>`
test('Florida: city from the address, first date of a range, no city for several places', () => {
  const [a, b] = parseFlorida(`<table><tr><th>Company</th></tr>${flRow('Pella’s &amp; Co', 'FORT MEADE')}${flRow('Convey', 'MULTIPLE LOCATIONS')}</table>`)
  assert.deepEqual([a.company, a.city, a.jobs, a.start], ['Pella’s & Co', 'Fort Meade', 1080, '2027-01-25'])
  assert.equal(b.city, null)
})

test('Maryland: local area, and Baltimore City is Baltimore; no street address is kept', () => {
  const row = (area) => `<tr><td>12/03/2026</td><td>813319</td><td>Enterprise</td><td>20 Hollins Street Baltimore, MD 21201</td><td>${area}</td><td>1 (Remote worker in MD)</td><td>02/01/2027 - 06/01/2027</td><td>Temporary Mass Layoff</td></tr>`
  const [a, b] = parseMaryland(row('Baltimore City') + row('Howard County'))
  assert.deepEqual([a.city, a.jobs, a.start, a.temporary, a.closing], ['Baltimore', 1, '2027-02-01', true, false])
  assert.deepEqual([b.city, b.area], [null, 'Howard County'])
  assert.ok(!JSON.stringify([a, b]).includes('Hollins'))
})

test('Indiana: closing flag, several cities are not one city', () => {
  const row = (city) => `<tr><td>Matthew Warren, LLC</td><td>${city}</td><td>99</td><td>11/12/2026</td><td>1/15/2027</td><td>31-33</td><td> Manufacturing </td><td>CL</td><td></td></tr>`
  const [a, b] = parseIndiana(row('Logansport') + row('Gary and Hammond'))
  assert.deepEqual([a.city, a.closing, a.industry, a.start], ['Logansport', true, 'Manufacturing', '2027-01-15'])
  assert.deepEqual([b.city, b.area], [null, 'Gary and Hammond'])
})

const HEADS = ['COMPANY NAME:', 'CITY, STATE, ZIP:', 'TYPE OF COMPANY:', 'TYPE OF EVENT:', 'WARN RECEIVED DATE:', 'FIRST LAYOFF DATE:', 'WORKERS AFFECTED:', 'TYPE OF LAYOFF:', 'COUNTY:']
function workbook(heads, row) {
  const strings = []
  const cell = (v, i, r) => {
    const ref = `${String.fromCharCode(65 + i)}${r}`
    return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : v == null ? `<c r="${ref}" s="1"/>` : `<c r="${ref}" t="s"><v>${strings.push(v) - 1}</v></c>`
  }
  const sheet = `<worksheet><sheetData>${[heads, row].map((cells, r) => `<row r="${r + 1}">${cells.map((v, i) => cell(v, i, r + 1)).join('')}</row>`).join('')}</sheetData></worksheet>`
  return createZip([
    { name: 'xl/sharedStrings.xml', data: Buffer.from(`<sst>${strings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`) },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet) },
  ])
}
test('Illinois: columns are found by heading, an empty cell shifts nothing', () => {
  const [n] = parseIllinois(workbook(HEADS, ['Ferrara &amp; Co', 'Chicago, IL 60623', null, 'Closing', 46331, 46482, 154, 'Permanent', 'Cook']))
  assert.deepEqual([n.company, n.city, n.area, n.jobs, n.notice, n.start, n.closing, n.industry], ['Ferrara & Co', 'Chicago', 'Cook County', 154, '2026-11-05', '2027-04-05', true, null])
  assert.throws(() => parseIllinois(workbook(['Something', 'Else'], ['a', 'b'])), /headings not found/)
})

test('Illinois: workbook links resolve on the state site only', () => {
  const html = '<a href="/_layouts/download.aspx?SourceUrl=/DownloadPrint/Aug%202026.xlsx">x</a><a href="/_layouts/download.aspx?SourceUrl=https://elsewhere.example/a.xlsx">y</a>'
  assert.deepEqual(illinoisBooks(html), ['https://www.illinoisworknet.com/DownloadPrint/Aug%202026.xlsx'])
})

test('readState: a changed page, an error status and an unknown state all throw, so none is cached as "no layoffs"', async () => {
  await assert.rejects(readState('MD', '2026-12-22', async () => new Response('<p>We moved</p>')), /no rows read/)
  await assert.rejects(readState('MD', '2026-12-22', async () => new Response('', { status: 403 })), /answered 403/)
  await assert.rejects(readState('ZZ', '2026-12-22'), /no layoff source/)
})

test('Florida reads last year too while the window reaches into it', async () => {
  const asked = async (today) => {
    const urls = []
    await readState('FL', today, async (u) => { urls.push(u); return new Response(flRow('A', 'TAMPA')) })
    return urls.map((u) => u.split('?')[1])
  }
  assert.deepEqual(await asked('2027-01-10'), ['year=2027', 'year=2026'])
  assert.deepEqual(await asked('2026-12-22'), ['year=2026', 'year=2026&page=2'])
})

test('every source has an official https page a reader can check', () => {
  for (const s of LAYOFF_SOURCES) assert.match(s.page, /^https:\/\//, s.state)
})
