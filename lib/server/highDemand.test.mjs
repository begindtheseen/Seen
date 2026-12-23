import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { stateOf } from '../jobs/highDemand.js'
import { demandOf, demandReady, loadDemand, resetDemand } from './highDemand.js'

beforeEach(resetDemand)
const answer = (body, status = 200) => async () => new Response(JSON.stringify(body), { status })

test('stateOf: the forms listings use (2026-12-23); no state is guessed', () => {
  assert.equal(stateOf('Austin, TX'), 'TX')
  assert.equal(stateOf('Austin, TX 78701'), 'TX')
  assert.equal(stateOf('Los Angeles, California, United States'), 'CA')
  assert.equal(stateOf('Washington, District of Columbia, United States'), 'DC')
  assert.equal(stateOf('Charleston, West Virginia'), 'WV')
  for (const x of ['San Francisco', 'Remote', 'Sweeny, Brazoria County', 'Toronto, ON', '', null]) assert.equal(stateOf(x), null)
})

test('a listing is stamped by its employer and state, whatever the case of the name', async () => {
  await loadDemand('https://db.test', {}, answer([{ company: 'axon', state: 'AZ', roles: 101 }]))
  assert.ok(demandReady())
  assert.deepEqual(demandOf({ company: ' Axon ', location: 'Scottsdale, Arizona, United States' }), { roles: 101, state: 'AZ' })
  assert.equal(demandOf({ company: 'Axon', location: 'Seattle, WA' }), null)
  assert.equal(demandOf({ company: 'Axon', location: 'Remote' }), null)
})

test('before the table exists, or while it is empty, nothing is ready and it is not asked again on every search', async () => {
  let asked = 0
  const missing = async () => { asked++; return new Response('{}', { status: 404 }) }
  await loadDemand('https://db.test', {}, missing)
  await loadDemand('https://db.test', {}, missing)
  assert.equal(asked, 1)
  assert.equal(demandReady(), false)
  assert.equal(demandOf({ company: 'Axon', location: 'Mesa, AZ' }), null)
  resetDemand()
  await loadDemand('https://db.test', {}, answer([]))
  assert.equal(demandReady(), false)
})
