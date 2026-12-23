import { test } from 'node:test'
import assert from 'node:assert/strict'
import { draftMessage, fullNoticeShare, listingsHref, matchesText, recentNotices } from './layoffNotices.js'

const N = { id: 'a', state: 'TX', company: 'Acme Freight', city: 'Dallas', area: 'Dallas County', jobs: 312, notice: '2026-12-01', start: '2027-02-20', industry: null, closing: false, temporary: false }

test('recentNotices: 90 days, no future dates, each filing once, newest first', () => {
  const rows = [N, N, { ...N, id: 'old', notice: '2026-09-01' }, { ...N, id: 'typo', notice: '2027-12-01' }, { ...N, id: 'new', notice: '2026-12-20' }]
  assert.deepEqual(recentNotices(rows, '2026-12-22').map((n) => n.id), ['new', 'a'])
})

test('fullNoticeShare: 60 days counts as full, undated rows do not count, small samples say nothing', () => {
  const rows = [...Array(15).fill({ ...N, notice: '2026-12-01', start: '2027-01-30' }), ...Array(5).fill({ ...N, start: '2026-12-02' }), { ...N, start: null }]
  assert.deepEqual(fullNoticeShare(rows), { full: 15, dated: 20, pct: 75 })
  assert.equal(fullNoticeShare(rows.slice(0, 19)), null)
})

test('listingsHref: city, or the whole state without one', () => {
  assert.equal(listingsHref(N, 'Texas', 'Warehouse lead'), '/jobs?q=Warehouse+lead&loc=Dallas%2C+TX')
  assert.equal(listingsHref({ ...N, city: null }, 'Texas'), '/jobs?loc=Texas')
})

test('matchesText: every word, across company, city and county', () => {
  assert.ok(matchesText(N, 'acme dallas'))
  assert.ok(matchesText(N, ''))
  assert.ok(!matchesText(N, 'acme houston'))
})

test('draftMessage states only the filing and leaves the person’s own facts in brackets', () => {
  const out = draftMessage(N, { affected: false, title: '', stateName: 'Texas' })
  assert.match(out, /near Dallas, TX\. My job: \[your job title\]\./)
  assert.match(out, /Acme Freight filed a layoff notice covering 312 jobs/)
  assert.doesNotMatch(out, /your rival|losing customers|Monday/i)
  const inside = draftMessage({ ...N, start: null, jobs: null }, { affected: true, title: 'Dispatcher', stateName: 'Texas' })
  assert.match(inside, /I work at Acme Freight in Dallas, TX\. My job: Dispatcher\./)
  assert.doesNotMatch(inside, /planned from|null/)
})
