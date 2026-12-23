import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layoffAnswer } from './layoffRead.js'

const tx = [{ notice_date: '2026-12-04T00:00:00.000', job_site_name: 'Acme', county_name: 'El Paso', total_layoff_number: '27', layoff_date: '2027-02-08T00:00:00.000', city_name: 'El Paso' }]

test('every state failing is an error, never "no layoffs"; one failing is named and cached briefly', async () => {
  const down = await layoffAnswer({ today: '2026-12-22', fetchImpl: async () => new Response('', { status: 503 }) })
  assert.equal(down.status, 503)
  assert.equal(down.cache, 'no-store')
  const some = await layoffAnswer({ today: '2026-12-22', fetchImpl: async (u) => (new URL(u).hostname === 'data.texas.gov' ? new Response(JSON.stringify(tx)) : new Response('', { status: 503 })) })
  assert.equal(some.status, 200)
  assert.match(some.cache, /s-maxage=600,/)
  assert.deepEqual(some.body.unread, ['FL', 'IL', 'IN', 'MD'])
  const [n] = some.body.notices
  assert.equal(n.company, 'Acme')
  assert.ok(Math.abs(n.lat - 31.8) < 0.3 && Math.abs(n.lng + 106.4) < 0.3)
})
