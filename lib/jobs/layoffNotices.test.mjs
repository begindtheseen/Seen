import { test } from 'node:test'
import assert from 'node:assert/strict'
import { employerName, hiringNearHref, layoffKey, noticeFacts, noticeKeys, noticesFor, noticesNear, recentNotices } from './layoffNotices.js'

const N = { id: 'a', state: 'TX', company: 'Acme Freight', city: 'Dallas', area: 'Dallas County', jobs: 312, notice: '2026-12-01', start: '2027-02-20', industry: null, closing: false, temporary: false, lat: 32.79, lng: -96.77 }

test('recentNotices: 90 days, no future dates, each filing once, newest first', () => {
  const rows = [N, N, { ...N, id: 'old', notice: '2026-09-01' }, { ...N, id: 'typo', notice: '2027-12-01' }, { ...N, id: 'new', notice: '2026-12-20' }]
  assert.deepEqual(recentNotices(rows, '2026-12-22').map((n) => n.id), ['new', 'a'])
})

test('names: legal suffixes, punctuation, d/b/a and a site in parentheses (filings from 2026-12-23)', () => {
  assert.equal(layoffKey('The Container Store, Inc.'), layoffKey('container store'))
  assert.deepEqual(noticeKeys('Norvax, LLC - GoHealth, LLC'), ['norvax', 'gohealth'])
  assert.deepEqual(noticeKeys('Federal Highway Acquisition LLC, d/b/a The Big Easy Casino'), ['federal highway acquisition', 'big easy casino'])
  assert.deepEqual(noticeKeys('Summit BHC Egypt, LLC-Great Oaks Recovery Center'), ['summit bhc egypt', 'great oaks recovery center'])
  assert.deepEqual(noticeKeys('Grunt Style, LLC (San Antonio)'), ['grunt style'])
  assert.equal(employerName('The Container Store, Inc.'), 'The Container Store')
  assert.equal(employerName('Goetze’s Candy Co. Inc.'), 'Goetze’s Candy')
  assert.equal(employerName('Peraton'), 'Peraton')
})

test('an employer is matched on its whole name only: a shared first word is another company', () => {
  const list = [{ ...N, id: '1', company: 'Penske Logistics LLC (Laredo)' }, { ...N, id: '2', company: 'Apple Auto Mitsubishi' }, { ...N, id: '3', company: 'GEICO' }]
  assert.deepEqual(noticesFor('Geico', list).map((n) => n.id), ['3'])
  assert.deepEqual(noticesFor('Penske', list), [])
  assert.deepEqual(noticesFor('Apple', list), [])
  assert.deepEqual(noticesFor('', list), [])
})

test('noticesNear: a radius, a whole state, each employer once; a notice with no city is never "near" a point', () => {
  const list = [N, { ...N, id: 'b', notice: '2026-11-20' }, { ...N, id: 'c', company: 'Houston Co', lat: 29.76, lng: -95.37 }, { ...N, id: 'd', company: 'No City', city: null, lat: null, lng: null }]
  assert.deepEqual(noticesNear(list, { lat: 32.95, lng: -96.73, miles: 25 }).map((n) => n.id), ['a'])
  assert.deepEqual(noticesNear(list, { state: 'TX' }).map((n) => n.id), ['a', 'c', 'd'])
  assert.deepEqual(noticesNear(list, { state: 'AZ' }), [])
  assert.deepEqual(noticesNear(list, null), [])
})

test('noticeFacts says only what was filed; the next step is open listings nearby', () => {
  assert.equal(noticeFacts(N), 'layoffs covering 312 jobs in Dallas, TX, planned from Feb 20, 2027')
  assert.equal(noticeFacts({ ...N, jobs: null, start: null, city: null, closing: true }), 'a closing')
  assert.equal(hiringNearHref(N, 'Texas'), '/jobs?loc=Dallas%2C+TX&demand=1')
  assert.equal(hiringNearHref({ ...N, city: null }, 'Texas'), '/jobs?loc=Texas&demand=1')
})
